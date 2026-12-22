import { prisma } from "../db.js";
import { createSession, getSessionUser, hashToken, requireRole, requireUser, setSessionCookie, toSessionUser } from "../auth.js";
import { audit } from "../audit.js";
import { enforceRateLimit } from "../rate-limit.js";
import { ApiError, ok } from "../responses.js";
import { parse, readJson, schemas } from "../validation.js";
import { getClientIp } from "../request.js";
import { MESSAGES, RATE_LIMITS } from "../../shared/constants.js";
import { createBiometricChallenge, enrolFace, verifyFace } from "../security/biometric-service.js";
import { logAuthEvent } from "../security/auth-log.js";
import type { EnrolmentMode } from "../security/biometric-service.js";

async function fullSessionUser(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: { biometricProfile: { select: { enrolmentStatus: true } } },
  });
  return toSessionUser(user);
}

export async function handleBiometricRoutes(request: Request, path: string, method: string) {
  // Issues a single-use, server-generated liveness challenge. The client must
  // capture exactly these actions, in this order, before the evidence is valid.
  if (path === "/api/biometric/challenge" && method === "POST") {
    await enforceRateLimit("bio-challenge", getClientIp(request), RATE_LIMITS.biometricChallenge.limit, RATE_LIMITS.biometricChallenge.windowMs);
    const body = parse(schemas.biometricChallenge, await readJson(request));

    if (body.purpose === "ENROLMENT") {
      if (body.registrationToken) {
        const user = await prisma.user.findUnique({ where: { registrationTokenHash: hashToken(body.registrationToken) } });
        if (!user || user.accountStatus !== "PENDING_VERIFICATION" || (user.registrationExpiresAt && user.registrationExpiresAt < new Date())) {
          throw new ApiError(400, "This registration session is invalid or has expired. Please start again.", "REGISTRATION_INVALID");
        }
        if (!user.emailVerifiedAt) {
          throw new ApiError(403, "Verify your email address before starting face enrolment.", "EMAIL_NOT_VERIFIED");
        }
        return ok(await createBiometricChallenge({ userId: user.id, purpose: "ENROLMENT", request }));
      }
      const sessionUser = await getSessionUser(request);
      if (!sessionUser) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
      if (sessionUser.role !== "STUDENT") {
        throw new ApiError(403, "Face enrolment is only available for student accounts.", "FORBIDDEN");
      }
      return ok(await createBiometricChallenge({ userId: sessionUser.id, purpose: "ENROLMENT", request }));
    }

    const user = await requireRole(request, "STUDENT");
    if (!body.sessionId) throw new ApiError(400, "sessionId is required for attendance face verification.", "VALIDATION_ERROR");
    const session = await prisma.attendanceSession.findUnique({ where: { id: body.sessionId } });
    if (!session) throw new ApiError(404, "Attendance session not found.", "NOT_FOUND");
    if (session.status !== "ACTIVE" || session.closedAt || session.expiryTime <= new Date()) {
      throw new ApiError(409, MESSAGES.expired, "SESSION_CLOSED");
    }
    return ok(await createBiometricChallenge({ userId: user.id, purpose: "ATTENDANCE", request }));
  }

  // Facial enrolment: first-time (registrationToken) or re-enrolment (session).
  if (path === "/api/biometric/enrol" && method === "POST") {
    await enforceRateLimit("bio-enrol", getClientIp(request), RATE_LIMITS.biometricEnrol.limit, RATE_LIMITS.biometricEnrol.windowMs);
    const body = parse(schemas.biometricEnrol, await readJson(request));
    const evidence = { samples: body.samples, blinkSeries: body.blinkSeries, yawSeries: body.yawSeries, durationMs: body.durationMs };

    let user: { id: string; fullName: string; studentId: string | null; email: string; accountStatus: string; emailVerifiedAt: Date | null; registrationExpiresAt: Date | null };
    let mode: EnrolmentMode;

    if (body.registrationToken) {
      const found = await prisma.user.findUnique({ where: { registrationTokenHash: hashToken(body.registrationToken) } });
      if (!found) throw new ApiError(400, "This registration session is invalid or has expired. Please start again.", "REGISTRATION_INVALID");
      if (found.accountStatus === "ACTIVE") {
        return ok({ status: "ACTIVE", next: "DASHBOARD", user: await fullSessionUser(found.id) });
      }
      if (found.accountStatus !== "PENDING_VERIFICATION") {
        throw new ApiError(403, "This account is not active. Contact your university administrator.", "ACCOUNT_INACTIVE");
      }
      if (found.registrationExpiresAt && found.registrationExpiresAt < new Date()) {
        throw new ApiError(400, "This registration session has expired. Please start again.", "REGISTRATION_EXPIRED");
      }
      if (!found.emailVerifiedAt) {
        throw new ApiError(403, "Verify your email address before starting face enrolment.", "EMAIL_NOT_VERIFIED");
      }
      if (body.consent !== true) {
        throw new ApiError(400, "You must give consent to facial enrolment before continuing.", "CONSENT_REQUIRED");
      }
      user = found;
      mode = "REGISTRATION";
    } else {
      const sessionUser = await requireRole(request, "STUDENT");
      const found = await prisma.user.findUniqueOrThrow({ where: { id: sessionUser.id } });
      if (body.consent === false) {
        throw new ApiError(400, "You must give consent to facial enrolment before continuing.", "CONSENT_REQUIRED");
      }
      // A student who has never enrolled (legacy account) completes a first
      // enrolment; replacing an existing active template is a re-enrolment
      // that always needs administrator approval.
      const existing = await prisma.biometricProfile.findUnique({ where: { userId: found.id }, select: { enrolmentStatus: true } });
      user = found;
      mode = existing?.enrolmentStatus === "ACTIVE" ? "RE_ENROLMENT" : "REGISTRATION";
    }

    const isRegistrationFlow = Boolean(body.registrationToken);
    const result = await enrolFace({ user, challengeId: body.challengeId, evidence, mode, request });

    if (result.status === "ACTIVE") {
      if (isRegistrationFlow) {
        const token = await createSession(user.id, { request });
        await audit(user.id, "USER_REGISTERED", "user", user.id, { studentId: user.studentId, role: "STUDENT" });
        await logAuthEvent({ userId: user.id, identifier: user.email, eventType: "REGISTRATION_COMPLETED", status: "SUCCESS", request });
        const response = ok({ status: "ACTIVE", next: "DASHBOARD", user: await fullSessionUser(user.id) }, 201);
        setSessionCookie(response.headers, token);
        return response;
      }
      return ok({ status: "ACTIVE", message: "Face enrolment completed successfully." });
    }

    return ok({
      status: "PENDING_REVIEW",
      message: mode === "REGISTRATION"
        ? "Your face capture needs a quick review by the university administrator. You will be notified once your account is activated."
        : "Your face re-enrolment was submitted for administrator approval. Your current face reference stays active until it is approved.",
    }, 202);
  }

  // Attendance face verification: one-to-one match against the enrolled face.
  if (path === "/api/biometric/verify" && method === "POST") {
    const user = await requireRole(request, "STUDENT");
    await enforceRateLimit("bio-verify", user.id, RATE_LIMITS.biometricVerify.limit, RATE_LIMITS.biometricVerify.windowMs);
    const body = parse(schemas.biometricVerify, await readJson(request));
    const session = await prisma.attendanceSession.findUnique({ where: { id: body.sessionId } });
    if (!session) throw new ApiError(404, "Attendance session not found.", "NOT_FOUND");
    if (session.status !== "ACTIVE" || session.closedAt || session.expiryTime <= new Date()) {
      throw new ApiError(409, MESSAGES.expired, "SESSION_CLOSED");
    }
    const evidence = { samples: body.samples, blinkSeries: body.blinkSeries, yawSeries: body.yawSeries, durationMs: body.durationMs };
    const result = await verifyFace({ user, sessionId: body.sessionId, challengeId: body.challengeId, evidence, request });
    return ok(result);
  }

  if (path === "/api/biometric/status" && method === "GET") {
    const user = await requireUser(request);
    const [profile, pending, record] = await Promise.all([
      prisma.biometricProfile.findUnique({ where: { userId: user.id } }),
      prisma.biometricEnrolmentRequest.findFirst({ where: { userId: user.id, status: "PENDING" }, orderBy: { createdAt: "desc" } }),
      prisma.user.findUnique({ where: { id: user.id }, select: { biometricConsentAt: true, emailVerifiedAt: true } }),
    ]);
    return ok({
      enrolled: profile?.enrolmentStatus === "ACTIVE",
      enrolmentStatus: profile?.enrolmentStatus || "NOT_ENROLLED",
      provider: profile?.provider || null,
      enrolledAt: profile?.enrolledAt || null,
      lastVerifiedAt: profile?.lastVerifiedAt || null,
      consentAt: record?.biometricConsentAt || null,
      emailVerified: Boolean(record?.emailVerifiedAt),
      pendingReview: Boolean(pending),
      pendingReason: pending?.reason || null,
    });
  }

  if (path === "/api/biometric/recovery-request" && method === "POST") {
    const user = await requireRole(request, "STUDENT");
    await enforceRateLimit("bio-recovery", user.id, RATE_LIMITS.recovery.limit, RATE_LIMITS.recovery.windowMs);
    const body = parse(schemas.recoveryRequest, await readJson(request));
    // Keep the request in the administrator review queue until it is decided
    // (or until the student successfully enrols again).
    let recovery = await prisma.biometricEnrolmentRequest.findFirst({
      where: { userId: user.id, reason: "RECOVERY", status: "PENDING" },
      orderBy: { createdAt: "desc" },
    });
    if (recovery) {
      recovery = await prisma.biometricEnrolmentRequest.update({
        where: { id: recovery.id },
        data: { studentNote: body.reason },
      });
    } else {
      recovery = await prisma.biometricEnrolmentRequest.create({
        data: { userId: user.id, reason: "RECOVERY", encryptedTemplate: null, studentNote: body.reason },
      });
    }
    await audit(user.id, "BIOMETRIC_RECOVERY_REQUESTED", "biometric_enrolment_request", recovery.id, { reason: body.reason });
    await logAuthEvent({ userId: user.id, eventType: "BIOMETRIC_RECOVERY_REQUESTED", status: "INFO", request });
    const admins = await prisma.user.findMany({
      where: { role: { in: ["UNIVERSITY_ADMIN", "SUPER_ADMIN"] }, accountStatus: "ACTIVE" },
      select: { id: true },
    });
    if (admins.length) {
      await prisma.notification.createMany({
        data: admins.map((admin) => ({
          userId: admin.id,
          title: "Face verification recovery request",
          message: `${user.fullName} (${user.studentId || user.email}) asked for help with face verification: ${body.reason}`,
          type: "WARNING",
          relatedId: recovery.id,
        })),
      });
    }
    return ok({
      message: "Your request was sent to the university administrator. If you cannot verify your face, your course representative can record an assisted attendance for you.",
    });
  }

  return null;
}
