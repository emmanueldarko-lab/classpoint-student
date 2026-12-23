import { timingSafeEqual } from "node:crypto";
import { prisma } from "../db.js";
import {
  clearSessionCookie,
  createSession,
  getSessionToken,
  getSessionUser,
  hashPassword,
  hashToken,
  needsPasswordRehash,
  newToken,
  revokeUserSessions,
  setSessionCookie,
  toSessionUser,
  verifyPassword,
} from "../auth.js";
import { env } from "../env.js";
import { audit } from "../audit.js";
import { enforceRateLimit } from "../rate-limit.js";
import { ApiError, ok } from "../responses.js";
import { readJson, schemas, parse } from "../validation.js";
import { getClientIp } from "../request.js";
import { PASSWORD_RESET_TTL_MINUTES, RATE_LIMITS, SESSION_TTL_HOURS } from "../../shared/constants.js";
import { validatePasswordPolicy } from "../security/password.js";
import { logAuthEvent } from "../security/auth-log.js";
import { generateEmailCode, hashEmailCode, sendEmail, sendVerificationCodeEmail } from "../security/email.js";
import { normalizeStudentId, verifyStudentRegistry } from "../security/registry.js";
import { emailDomain, emailDomainAcceptsMail } from "../security/email-validation.js";
import { getSettingBool, getSettingNumber, SETTING_DEFAULTS } from "../security/settings.js";
import { generateTotpSecret, otpauthUrl, verifyTotp } from "../security/totp.js";
import { sha256Hex } from "../security/crypto.js";

const GENERIC_LOGIN_ERROR = "Invalid credentials. Check your student ID or email and password, then try again.";
const STUDENT_ID_UNVERIFIED = "We could not verify your Student ID. Please check your details or contact the university administrator.";
const STUDENT_ID_TAKEN = "Registration failed. This Student ID has already been registered by another user.";

function safeEqualHex(a: string, b: string) {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

async function fullUser(userId: string) {
  return prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: { biometricProfile: { select: { enrolmentStatus: true } } },
  });
}

async function issueEmailCode(user: { id: string; email: string; fullName: string }) {
  const ttlMinutes = await getSettingNumber("email_code_ttl_minutes", SETTING_DEFAULTS.email_code_ttl_minutes);
  await prisma.emailVerificationCode.updateMany({
    where: { userId: user.id, purpose: "REGISTRATION", usedAt: null },
    data: { usedAt: new Date() },
  });
  const code = generateEmailCode();
  await prisma.emailVerificationCode.create({
    data: {
      userId: user.id,
      codeHash: hashEmailCode(user.id, code),
      purpose: "REGISTRATION",
      expiresAt: new Date(Date.now() + ttlMinutes * 60 * 1000),
    },
  });
  let delivery: string;
  try {
    delivery = await sendVerificationCodeEmail(user.email, user.fullName, code, ttlMinutes);
  } catch (error) {
    console.warn("[classpoint] verification email delivery failed", error);
    if (env.isProduction) {
      const failureCode = (error as { code?: string }).code;
      if (failureCode === "EMAIL_NOT_CONFIGURED") {
        throw new ApiError(503, "Email delivery is not configured on this deployment. Please contact your university administrator.", "EMAIL_NOT_CONFIGURED");
      }
      throw new ApiError(502, "We could not send the verification email right now. Please check the address and try again in a moment.", "EMAIL_DELIVERY_FAILED");
    }
    delivery = "FAILED";
  }
  return { code, delivery, ttlMinutes };
}

function devCodeField(delivery: string, code: string) {
  return env.emailDevEcho && (delivery === "DEV_ECHO" || delivery === "FAILED") ? { devCode: code } : {};
}

function resetDeliveryMethod() {
  if (env.resetWebhookUrl) return "WEBHOOK";
  if (env.resendApiKey || env.emailWebhookUrl) return "EMAIL";
  return env.emailDevEcho ? "DEV_ECHO" : "NONE";
}

async function findUserByIdentifier(identifier: string) {
  const value = identifier.trim();
  if (!value) return null;
  if (value.includes("@")) {
    return prisma.user.findUnique({ where: { email: value.toLowerCase() } });
  }
  return prisma.user.findUnique({ where: { studentId: normalizeStudentId(value) } });
}

export async function handleAuthRoutes(request: Request, path: string, method: string) {
  if (path === "/api/auth/me" && method === "GET") {
    const user = await getSessionUser(request);
    if (!user) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
    return ok(user);
  }

  // -------------------------------------------------------------------------
  // Stage 1 + 2: student information, password policy, registry verification
  // -------------------------------------------------------------------------
  if ((path === "/api/auth/register/start" || path === "/api/auth/register") && method === "POST") {
    await enforceRateLimit("register", getClientIp(request), RATE_LIMITS.register.limit, RATE_LIMITS.register.windowMs);
    const body = parse(schemas.registerStart, await readJson(request));
    const studentId = normalizeStudentId(body.studentId);
    const email = body.email.toLowerCase();

    const policyError = await validatePasswordPolicy(body.password, { fullName: body.fullName, studentId, email });
    if (policyError) {
      throw new ApiError(400, policyError, "WEAK_PASSWORD");
    }

    // The domain must be able to receive mail (MX/A record). Transient DNS
    // failures do not block sign-up; only a definitive missing-domain result does.
    const mxCheckEnabled =
      process.env.NODE_ENV !== "test" &&
      (await getSettingBool("email_mx_validation", SETTING_DEFAULTS.email_mx_validation));
    if (mxCheckEnabled && !(await emailDomainAcceptsMail(emailDomain(email)))) {
      await logAuthEvent({ identifier: email, eventType: "REGISTRATION_STARTED", status: "FAILURE", failureCategory: "EMAIL_DOMAIN_INVALID", request });
      throw new ApiError(400, "That email address cannot receive mail. Check the address and try again.", "EMAIL_DOMAIN_INVALID");
    }

    // Registry lookup is disabled by default so students can register with
    // their own valid-format Student ID. Flip the `student_id_verification`
    // setting to "1" to require the ID and name to match the university register.
    const registryVerificationEnabled = await getSettingBool(
      "student_id_verification",
      SETTING_DEFAULTS.student_id_verification,
    );
    let registryEntry: { departmentId: string | null; programme: string | null; level: string | null } | null = null;
    if (registryVerificationEnabled) {
      const registry = await verifyStudentRegistry(studentId, body.fullName);
      if (!registry.ok || !registry.entry) {
        await logAuthEvent({ identifier: studentId, eventType: "REGISTRATION_STARTED", status: "FAILURE", failureCategory: `STUDENT_ID_${registry.reason || "NOT_VERIFIED"}`, request });
        throw new ApiError(400, STUDENT_ID_UNVERIFIED, "STUDENT_ID_NOT_VERIFIED");
      }
      registryEntry = registry.entry;
    }

    const now = new Date();
    // Release a stale, abandoned registration so a student is not locked out of
    // their own student ID forever by an unfinished sign-up.
    const stalePending = await prisma.user.findFirst({
      where: {
        OR: [{ studentId }, { email }],
        accountStatus: "PENDING_VERIFICATION",
        registrationExpiresAt: { lt: now },
      },
      select: { id: true },
    });
    if (stalePending) {
      await prisma.user.delete({ where: { id: stalePending.id } });
    }

    const existingById = await prisma.user.findUnique({ where: { studentId } });
    const existingByEmail = await prisma.user.findUnique({ where: { email } });

    // The same person re-submitting an unfinished sign-up (for example after
    // clicking "Start over" following a failed face capture) should resume
    // where they left off instead of being blocked as a duplicate. Both the
    // student ID and email must belong to the same pending account and the
    // password must match, so this cannot be used to take over an account.
    if (
      existingById &&
      existingByEmail &&
      existingById.id === existingByEmail.id &&
      existingById.accountStatus === "PENDING_VERIFICATION"
    ) {
      const passwordMatches = await verifyPassword(body.password, existingById.passwordHash);
      if (passwordMatches) {
        const registrationToken = newToken(32);
        const ttlHours = await getSettingNumber("registration_ttl_hours", SETTING_DEFAULTS.registration_ttl_hours);
        const resumed = await prisma.user.update({
          where: { id: existingById.id },
          data: {
            registrationTokenHash: hashToken(registrationToken),
            registrationExpiresAt: new Date(now.getTime() + ttlHours * 60 * 60 * 1000),
          },
        });
        let emailDelivery = "NONE";
        let code = "";
        if (!resumed.emailVerifiedAt) {
          const issued = await issueEmailCode(resumed);
          emailDelivery = issued.delivery;
          code = issued.code;
        }
        await audit(resumed.id, "USER_REGISTRATION_RESUMED", "user", resumed.id, { studentId, email });
        await logAuthEvent({ userId: resumed.id, identifier: email, eventType: "REGISTRATION_RESUMED", status: "SUCCESS", request });
        return ok({
          registrationToken,
          email: resumed.email,
          studentId: resumed.studentId,
          next: resumed.emailVerifiedAt ? "FACE_ENROLMENT" : "VERIFY_EMAIL",
          emailDelivery: emailDelivery === "RESEND" || emailDelivery === "WEBHOOK" ? "EMAIL" : emailDelivery,
          ...devCodeField(emailDelivery, code),
        });
      }
    }

    if (existingById) {
      await logAuthEvent({ userId: existingById.id, identifier: studentId, eventType: "REGISTRATION_STARTED", status: "FAILURE", failureCategory: "STUDENT_ID_TAKEN", request });
      throw new ApiError(409, STUDENT_ID_TAKEN, "STUDENT_ID_TAKEN");
    }
    if (existingByEmail) {
      await logAuthEvent({ userId: existingByEmail.id, identifier: email, eventType: "REGISTRATION_STARTED", status: "FAILURE", failureCategory: "EMAIL_TAKEN", request });
      throw new ApiError(409, "Registration failed. This email address has already been registered.", "EMAIL_TAKEN");
    }

    const registrationToken = newToken(32);
    const ttlHours = await getSettingNumber("registration_ttl_hours", SETTING_DEFAULTS.registration_ttl_hours);
    const passwordHash = await hashPassword(body.password);

    let user;
    try {
      user = await prisma.user.create({
        data: {
          fullName: body.fullName.trim(),
          studentId,
          email,
          phone: body.phone.trim(),
          passwordHash,
          role: "STUDENT",
          departmentId: body.departmentId || registryEntry?.departmentId || null,
          programme: body.programme || registryEntry?.programme || null,
          level: body.level || registryEntry?.level || null,
          academicYear: body.academicYear || null,
          accountStatus: "PENDING_VERIFICATION",
          consentAcceptedAt: now,
          passwordChangedAt: now,
          registrationExpiresAt: new Date(now.getTime() + ttlHours * 60 * 60 * 1000),
          registrationTokenHash: hashToken(registrationToken),
        },
      });
    } catch (error) {
      // Race-safe uniqueness: the database UNIQUE constraints decide the winner
      // when two registrations try to claim the same student ID or email.
      if (error && typeof error === "object" && (error as { code?: string }).code === "P2002") {
        const target = String((error as { meta?: { target?: unknown } }).meta?.target || "");
        const isEmail = target.toLowerCase().includes("email");
        await logAuthEvent({ identifier: isEmail ? email : studentId, eventType: "REGISTRATION_STARTED", status: "FAILURE", failureCategory: isEmail ? "EMAIL_TAKEN" : "STUDENT_ID_TAKEN", request });
        throw new ApiError(409, isEmail ? "Registration failed. This email address has already been registered." : STUDENT_ID_TAKEN, isEmail ? "EMAIL_TAKEN" : "STUDENT_ID_TAKEN");
      }
      throw error;
    }

    const { code, delivery } = await issueEmailCode(user);
    await audit(user.id, "USER_REGISTRATION_STARTED", "user", user.id, { studentId, email, emailDelivery: delivery, semesterId: body.semesterId || null, phone: body.phone.trim() });
    await logAuthEvent({ userId: user.id, identifier: email, eventType: "REGISTRATION_STARTED", status: "SUCCESS", request });

    return ok({
      registrationToken,
      email: user.email,
      studentId: user.studentId,
      next: "VERIFY_EMAIL",
      emailDelivery: delivery === "RESEND" || delivery === "WEBHOOK" ? "EMAIL" : delivery,
      ...devCodeField(delivery, code),
    }, 201);
  }

  // -------------------------------------------------------------------------
  // Stage 3: email verification code
  // -------------------------------------------------------------------------
  if (path === "/api/auth/register/verify-email" && method === "POST") {
    await enforceRateLimit("email-verify", getClientIp(request), RATE_LIMITS.emailVerify.limit, RATE_LIMITS.emailVerify.windowMs);
    const body = parse(schemas.verifyEmail, await readJson(request));
    const user = await prisma.user.findUnique({ where: { registrationTokenHash: hashToken(body.registrationToken) } });
    if (!user) throw new ApiError(400, "This registration session is invalid or has expired. Please start again.", "REGISTRATION_INVALID");
    if (user.accountStatus === "ACTIVE") return ok({ next: "DONE" });
    if (user.accountStatus !== "PENDING_VERIFICATION") {
      throw new ApiError(403, "This account is not active. Contact your university administrator.", "ACCOUNT_INACTIVE");
    }
    if (user.registrationExpiresAt && user.registrationExpiresAt < new Date()) {
      throw new ApiError(400, "This registration session has expired. Please start again.", "REGISTRATION_EXPIRED");
    }
    if (user.emailVerifiedAt) return ok({ next: "FACE_ENROLMENT" });

    const code = (body.code || "").replace(/\D/g, "");
    if (code.length !== 6) {
      throw new ApiError(400, "Enter the 6-digit code from your verification email.", "EMAIL_CODE_REQUIRED");
    }
    const record = await prisma.emailVerificationCode.findFirst({
      where: { userId: user.id, purpose: "REGISTRATION", usedAt: null },
      orderBy: { createdAt: "desc" },
    });
    if (!record || record.expiresAt <= new Date()) {
      throw new ApiError(400, "That verification code has expired. Request a new code and try again.", "EMAIL_CODE_EXPIRED");
    }
    if (record.attempts >= 5) {
      throw new ApiError(429, "Too many incorrect attempts. Request a new code and try again.", "EMAIL_CODE_LOCKED");
    }
    const matches = safeEqualHex(record.codeHash, hashEmailCode(user.id, code));
    if (!matches) {
      await prisma.emailVerificationCode.update({ where: { id: record.id }, data: { attempts: { increment: 1 } } });
      await logAuthEvent({ userId: user.id, identifier: user.email, eventType: "EMAIL_VERIFICATION", status: "FAILURE", failureCategory: "EMAIL_CODE_INVALID", request });
      throw new ApiError(400, "That code is not correct. Check the email and try again.", "EMAIL_CODE_INVALID");
    }

    const now = new Date();
    await prisma.$transaction([
      prisma.emailVerificationCode.update({ where: { id: record.id }, data: { usedAt: now } }),
      prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: now } }),
    ]);
    await audit(user.id, "EMAIL_VERIFIED", "user", user.id);
    await logAuthEvent({ userId: user.id, identifier: user.email, eventType: "EMAIL_VERIFICATION", status: "SUCCESS", request });
    return ok({ next: "FACE_ENROLMENT" });
  }

  if (path === "/api/auth/register/resend-email" && method === "POST") {
    await enforceRateLimit("email-verify", getClientIp(request), RATE_LIMITS.emailVerify.limit, RATE_LIMITS.emailVerify.windowMs);
    const body = parse(schemas.resendEmail, await readJson(request));
    const user = await prisma.user.findUnique({ where: { registrationTokenHash: hashToken(body.registrationToken) } });
    if (!user) throw new ApiError(400, "This registration session is invalid or has expired. Please start again.", "REGISTRATION_INVALID");
    if (user.accountStatus === "ACTIVE" || user.emailVerifiedAt) return ok({ next: "FACE_ENROLMENT", message: "Your email is already verified." });
    if (user.accountStatus !== "PENDING_VERIFICATION") {
      throw new ApiError(403, "This account is not active. Contact your university administrator.", "ACCOUNT_INACTIVE");
    }
    const { code, delivery } = await issueEmailCode(user);
    await logAuthEvent({ userId: user.id, identifier: user.email, eventType: "EMAIL_VERIFICATION_RESENT", status: "INFO", request });
    return ok({
      message: delivery === "ADMIN_VERIFICATION" ? "A new code was prepared. Email delivery is not configured, so an administrator will verify your email." : "A new verification code has been sent.",
      emailDelivery: delivery === "RESEND" || delivery === "WEBHOOK" ? "EMAIL" : delivery,
      ...devCodeField(delivery, code),
    });
  }

  // -------------------------------------------------------------------------
  // Normal login: student ID or email + password, status checks, lockout, MFA
  // -------------------------------------------------------------------------
  if (path === "/api/auth/login" && method === "POST") {
    const body = parse(schemas.login, await readJson(request));
    const identifier = (body.identifier || body.email || body.studentId || "").trim();
    await enforceRateLimit("login", `${getClientIp(request)}:${identifier.toLowerCase()}`, RATE_LIMITS.login.limit, RATE_LIMITS.login.windowMs);
    const user = await findUserByIdentifier(identifier);
    if (!user) {
      await logAuthEvent({ identifier, eventType: "LOGIN", status: "FAILURE", failureCategory: "UNKNOWN_ACCOUNT", request });
      throw new ApiError(401, GENERIC_LOGIN_ERROR, "INVALID_CREDENTIALS");
    }

    const now = new Date();
    if (user.lockedUntil && user.lockedUntil > now) {
      const minutes = Math.max(1, Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 60000));
      await logAuthEvent({ userId: user.id, identifier, eventType: "LOGIN", status: "FAILURE", failureCategory: "ACCOUNT_LOCKED", request });
      throw new ApiError(423, `Your account is temporarily locked after several failed sign-in attempts. Try again in about ${minutes} minute${minutes === 1 ? "" : "s"} or contact your administrator.`, "ACCOUNT_LOCKED");
    }
    if (user.accountStatus === "LOCKED" && (!user.lockedUntil || user.lockedUntil <= now)) {
      await prisma.user.update({ where: { id: user.id }, data: { accountStatus: "ACTIVE", lockedUntil: null, failedLoginAttempts: 0 } });
      user.accountStatus = "ACTIVE";
    }

    const passwordOk = await verifyPassword(body.password, user.passwordHash);
    if (!passwordOk) {
      const maxAttempts = await getSettingNumber("max_login_attempts", SETTING_DEFAULTS.max_login_attempts);
      const lockoutMinutes = await getSettingNumber("lockout_minutes", SETTING_DEFAULTS.lockout_minutes);
      const attempts = user.failedLoginAttempts + 1;
      const shouldLock = attempts >= maxAttempts;
      await prisma.user.update({
        where: { id: user.id },
        data: shouldLock
          ? { failedLoginAttempts: attempts, accountStatus: "LOCKED", lockedUntil: new Date(now.getTime() + lockoutMinutes * 60 * 1000) }
          : { failedLoginAttempts: attempts },
      });
      await logAuthEvent({ userId: user.id, identifier, eventType: "LOGIN", status: "FAILURE", failureCategory: shouldLock ? "ACCOUNT_LOCKED" : "INVALID_PASSWORD", request });
      await audit(user.id, shouldLock ? "ACCOUNT_LOCKED" : "LOGIN_FAILED", "user", user.id, { attempts });
      throw new ApiError(401, GENERIC_LOGIN_ERROR, "INVALID_CREDENTIALS");
    }

    if (user.accountStatus === "PENDING_VERIFICATION") {
      await logAuthEvent({ userId: user.id, identifier, eventType: "LOGIN", status: "FAILURE", failureCategory: "ACCOUNT_PENDING_VERIFICATION", request });
      throw new ApiError(403, "Your account is not activated yet. Finish email verification and face enrolment to continue.", "ACCOUNT_PENDING_VERIFICATION");
    }
    if (user.accountStatus === "SUSPENDED") {
      await logAuthEvent({ userId: user.id, identifier, eventType: "LOGIN", status: "FAILURE", failureCategory: "ACCOUNT_SUSPENDED", request });
      throw new ApiError(403, "This account has been suspended. Contact your university administrator.", "ACCOUNT_SUSPENDED");
    }
    if (user.accountStatus === "DISABLED") {
      await logAuthEvent({ userId: user.id, identifier, eventType: "LOGIN", status: "FAILURE", failureCategory: "ACCOUNT_DISABLED", request });
      throw new ApiError(403, "This account has been disabled. Contact your university administrator.", "ACCOUNT_DISABLED");
    }
    if (user.accountStatus === "LOCKED") {
      await logAuthEvent({ userId: user.id, identifier, eventType: "LOGIN", status: "FAILURE", failureCategory: "ACCOUNT_LOCKED", request });
      throw new ApiError(423, "Your account is locked. Contact your university administrator.", "ACCOUNT_LOCKED");
    }
    if (user.accountStatus !== "ACTIVE") {
      throw new ApiError(403, "This account is not active. Contact your university administrator.", "ACCOUNT_INACTIVE");
    }

    // Upgrade legacy bcrypt hashes to Argon2id transparently on sign-in.
    const passwordUpdate = needsPasswordRehash(user.passwordHash) ? { passwordHash: await hashPassword(body.password), passwordChangedAt: now } : {};
    await prisma.user.update({
      where: { id: user.id },
      data: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: now, ...passwordUpdate },
    });

    if (user.mfaEnabled && user.mfaSecret) {
      const challengeToken = newToken(32);
      await prisma.mfaChallenge.create({
        data: { userId: user.id, tokenHash: hashToken(challengeToken), expiresAt: new Date(now.getTime() + 5 * 60 * 1000) },
      });
      await logAuthEvent({ userId: user.id, identifier, eventType: "LOGIN_MFA_CHALLENGE", status: "INFO", request });
      await audit(user.id, "MFA_CHALLENGE_ISSUED", "user", user.id);
      return ok({ mfaRequired: true, challengeToken });
    }

    const token = await createSession(user.id, { request });
    await audit(user.id, "USER_LOGGED_IN", "user", user.id);
    await logAuthEvent({ userId: user.id, identifier, eventType: "LOGIN", status: "SUCCESS", request });
    const response = ok(toSessionUser(await fullUser(user.id)));
    setSessionCookie(response.headers, token);
    return response;
  }

  if (path === "/api/auth/login/mfa" && method === "POST") {
    const body = parse(schemas.loginMfa, await readJson(request));
    await enforceRateLimit("login-mfa", getClientIp(request), RATE_LIMITS.login.limit, RATE_LIMITS.login.windowMs);
    const challenge = await prisma.mfaChallenge.findUnique({ where: { tokenHash: hashToken(body.challengeToken) }, include: { user: true } });
    const now = new Date();
    if (!challenge || challenge.usedAt || challenge.expiresAt <= now) {
      throw new ApiError(401, "Your sign-in session expired. Please sign in again.", "MFA_CHALLENGE_INVALID");
    }
    if (challenge.attempts >= 5) {
      throw new ApiError(429, "Too many incorrect codes. Please sign in again.", "MFA_LOCKED");
    }
    const user = challenge.user;
    if (!user.mfaEnabled || !user.mfaSecret || !verifyTotp(user.mfaSecret, body.code)) {
      await prisma.mfaChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } });
      await logAuthEvent({ userId: user.id, identifier: user.email, eventType: "LOGIN_MFA", status: "FAILURE", failureCategory: "MFA_CODE_INVALID", request });
      throw new ApiError(401, "That authentication code is not valid. Check your authenticator app and try again.", "MFA_CODE_INVALID");
    }
    if (user.accountStatus !== "ACTIVE") {
      throw new ApiError(403, "This account is not active. Contact your university administrator.", "ACCOUNT_INACTIVE");
    }
    await prisma.$transaction([
      prisma.mfaChallenge.update({ where: { id: challenge.id }, data: { usedAt: now } }),
      prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: now } }),
    ]);
    const token = await createSession(user.id, { request });
    await audit(user.id, "USER_LOGGED_IN", "user", user.id, { mfa: true });
    await logAuthEvent({ userId: user.id, identifier: user.email, eventType: "LOGIN_MFA", status: "SUCCESS", request });
    const response = ok(toSessionUser(await fullUser(user.id)));
    setSessionCookie(response.headers, token);
    return response;
  }

  // -------------------------------------------------------------------------
  // Sessions: logout, list, revoke
  // -------------------------------------------------------------------------
  if (path === "/api/auth/logout" && method === "POST") {
    const token = getSessionToken(request);
    const user = await getSessionUser(request);
    if (token) {
      await prisma.authSession.updateMany({
        where: { tokenHash: hashToken(token), revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: "LOGOUT" },
      });
    }
    if (user) {
      await audit(user.id, "USER_LOGGED_OUT", "user", user.id);
      await logAuthEvent({ userId: user.id, eventType: "LOGOUT", status: "SUCCESS", request });
    }
    const response = ok({ loggedOut: true });
    clearSessionCookie(response.headers);
    return response;
  }

  if (path === "/api/auth/sessions" && method === "GET") {
    const user = await getSessionUser(request);
    if (!user) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
    const currentHash = tokenHashOf(request);
    const sessions = await prisma.authSession.findMany({
      where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
    });
    return ok(sessions.map((s) => ({
      id: s.id,
      sessionIdentifier: s.sessionIdentifier,
      deviceInfo: s.deviceInfo,
      ipAddress: s.ipAddress,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      expiresAt: s.expiresAt,
      current: s.tokenHash === currentHash,
    })));
  }

  if (path === "/api/auth/sessions/revoke-others" && method === "POST") {
    const user = await getSessionUser(request);
    if (!user) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
    const currentHash = tokenHashOf(request);
    await revokeUserSessions(user.id, "REVOKED_BY_USER", currentHash || undefined);
    await audit(user.id, "OTHER_SESSIONS_REVOKED", "user", user.id);
    await logAuthEvent({ userId: user.id, eventType: "SESSIONS_REVOKED", status: "SUCCESS", request });
    return ok({ revoked: true });
  }

  if (/^\/api\/auth\/sessions\/[^/]+$/.test(path) && method === "DELETE") {
    const user = await getSessionUser(request);
    if (!user) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
    const id = path.split("/").filter(Boolean)[3] || "";
    const session = await prisma.authSession.findFirst({ where: { id, userId: user.id } });
    if (!session) throw new ApiError(404, "Session not found.", "NOT_FOUND");
    await prisma.authSession.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: "REVOKED_BY_USER" } });
    await audit(user.id, "SESSION_REVOKED", "auth_session", session.id);
    const response = ok({ revoked: true });
    if (session.tokenHash === tokenHashOf(request)) clearSessionCookie(response.headers);
    return response;
  }

  // -------------------------------------------------------------------------
  // Multi-factor authentication (TOTP) for staff accounts
  // -------------------------------------------------------------------------
  if (path === "/api/auth/mfa/setup" && method === "POST") {
    const user = await getSessionUser(request);
    if (!user) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
    const record = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (record.mfaEnabled) throw new ApiError(409, "Multi-factor authentication is already enabled.", "MFA_ALREADY_ENABLED");
    const secret = generateTotpSecret();
    await prisma.user.update({ where: { id: user.id }, data: { mfaSecret: secret } });
    return ok({ secret, otpauthUrl: otpauthUrl(secret, record.email), issuer: "CLASSPOINT", account: record.email });
  }

  if (path === "/api/auth/mfa/enable" && method === "POST") {
    const user = await getSessionUser(request);
    if (!user) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
    const body = parse(schemas.mfaEnable, await readJson(request));
    const record = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!record.mfaSecret) throw new ApiError(400, "Start multi-factor setup first.", "MFA_NOT_STARTED");
    if (!verifyTotp(record.mfaSecret, body.code)) {
      await logAuthEvent({ userId: user.id, eventType: "MFA_ENABLE", status: "FAILURE", failureCategory: "MFA_CODE_INVALID", request });
      throw new ApiError(400, "That code is not valid. Check your authenticator app and try again.", "MFA_CODE_INVALID");
    }
    await prisma.user.update({ where: { id: user.id }, data: { mfaEnabled: true } });
    await audit(user.id, "MFA_ENABLED", "user", user.id);
    await logAuthEvent({ userId: user.id, eventType: "MFA_ENABLE", status: "SUCCESS", request });
    return ok({ mfaEnabled: true });
  }

  if (path === "/api/auth/mfa/disable" && method === "POST") {
    const user = await getSessionUser(request);
    if (!user) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
    const body = parse(schemas.mfaDisable, await readJson(request));
    const record = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!(await verifyPassword(body.password, record.passwordHash))) {
      throw new ApiError(400, "Your password is incorrect.", "INVALID_PASSWORD");
    }
    await prisma.user.update({ where: { id: user.id }, data: { mfaEnabled: false, mfaSecret: null } });
    await audit(user.id, "MFA_DISABLED", "user", user.id);
    await logAuthEvent({ userId: user.id, eventType: "MFA_DISABLE", status: "SUCCESS", request });
    return ok({ mfaEnabled: false });
  }

  // -------------------------------------------------------------------------
  // Password recovery
  // -------------------------------------------------------------------------
  if (path === "/api/auth/forgot-password" && method === "POST") {
    await enforceRateLimit("reset", getClientIp(request), RATE_LIMITS.resetRequest.limit, RATE_LIMITS.resetRequest.windowMs);
    const body = parse(schemas.forgotPassword, await readJson(request));
    const identifier = (body.email || body.identifier || "").trim();
    const user = await findUserByIdentifier(identifier);
    let devToken: string | null = null;
    const genericMessage = "If an account matches those details, a password reset link has been prepared. Check your email or contact your administrator.";
    if (user && user.accountStatus !== "DISABLED") {
      const token = newToken(32);
      devToken = token;
      await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000),
        },
      });
      const resetUrl = `${env.appUrl.replace(/\/+$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
      await audit(user.id, "PASSWORD_RESET_REQUESTED", "user", user.id);
      await logAuthEvent({ userId: user.id, identifier, eventType: "PASSWORD_RESET_REQUESTED", status: "INFO", request });
      const delivery = resetDeliveryMethod();
      try {
        if (delivery === "WEBHOOK" && env.resetWebhookUrl) {
          const response = await fetch(env.resetWebhookUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(env.resetWebhookSecret ? { authorization: `Bearer ${env.resetWebhookSecret}` } : {}),
            },
            body: JSON.stringify({ email: user.email, resetUrl, token }),
            signal: AbortSignal.timeout(8000),
          });
          if (!response.ok) console.warn("[classpoint] reset webhook rejected the request", response.status);
        } else if (delivery === "EMAIL") {
          await sendEmail({
            to: user.email,
            subject: "Reset your CLASSPOINT password",
            text: `Hello ${user.fullName},\n\nUse this link to reset your password (valid for ${PASSWORD_RESET_TTL_MINUTES} minutes):\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
            html: `<p>Hello ${user.fullName},</p><p>Use the link below to reset your CLASSPOINT password. It is valid for ${PASSWORD_RESET_TTL_MINUTES} minutes.</p><p><a href="${resetUrl}">Reset password</a></p><p>If you did not request this, you can ignore this email.</p>`,
            purpose: "PASSWORD_RESET",
          });
        }
      } catch (error) {
        console.warn("[classpoint] password reset delivery failed", error);
      }
    } else {
      await logAuthEvent({ identifier, eventType: "PASSWORD_RESET_REQUESTED", status: "FAILURE", failureCategory: "UNKNOWN_ACCOUNT", request });
    }
    return ok({
      message: genericMessage,
      ...(env.isProduction ? {} : { devToken }),
    });
  }

  if (path === "/api/auth/reset-password" && method === "POST") {
    const body = parse(schemas.resetPassword, await readJson(request));
    const record = await prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashToken(body.token) },
      include: { user: true },
    });
    if (!record || record.usedAt || record.expiresAt <= new Date()) {
      throw new ApiError(400, "This reset link is invalid or has expired.", "INVALID_RESET_TOKEN");
    }
    const policyError = await validatePasswordPolicy(body.password, { fullName: record.user.fullName, studentId: record.user.studentId, email: record.user.email });
    if (policyError) throw new ApiError(400, policyError, "WEAK_PASSWORD");
    const now = new Date();
    await prisma.$transaction([
      prisma.user.update({
        where: { id: record.userId },
        data: {
          passwordHash: await hashPassword(body.password),
          passwordChangedAt: now,
          failedLoginAttempts: 0,
          ...(record.user.accountStatus === "LOCKED" ? { accountStatus: "ACTIVE", lockedUntil: null } : {}),
        },
      }),
      prisma.passwordResetToken.update({ where: { id: record.id }, data: { usedAt: now } }),
      prisma.authSession.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: "PASSWORD_RESET" },
      }),
    ]);
    await audit(record.userId, "PASSWORD_RESET_COMPLETED", "user", record.userId);
    await logAuthEvent({ userId: record.userId, eventType: "PASSWORD_RESET_COMPLETED", status: "SUCCESS", request });
    return ok({ message: "Password updated. Please sign in again." });
  }

  if (path === "/api/auth/change-password" && method === "POST") {
    const user = await getSessionUser(request);
    if (!user) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
    const body = parse(schemas.passwordChange, await readJson(request));
    const record = await prisma.user.findUnique({ where: { id: user.id } });
    if (!record || !(await verifyPassword(body.currentPassword, record.passwordHash))) {
      throw new ApiError(400, "Your current password is incorrect.", "INVALID_PASSWORD");
    }
    const policyError = await validatePasswordPolicy(body.newPassword, { fullName: record.fullName, studentId: record.studentId, email: record.email });
    if (policyError) throw new ApiError(400, policyError, "WEAK_PASSWORD");
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(body.newPassword), passwordChangedAt: new Date() },
    });
    await revokeUserSessions(user.id, "PASSWORD_CHANGED", tokenHashOf(request) || undefined);
    await audit(user.id, "PASSWORD_CHANGED", "user", user.id);
    await logAuthEvent({ userId: user.id, eventType: "PASSWORD_CHANGED", status: "SUCCESS", request });
    return ok({ message: "Password updated successfully. Other devices have been signed out." });
  }

  return null;
}

function tokenHashOf(request: Request) {
  const token = getSessionToken(request);
  return token ? sha256Hex(token) : null;
}
