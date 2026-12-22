import { createHash, randomBytes } from "node:crypto";
import { prisma } from "./db.js";
import { env, isHttpsApp } from "./env.js";
import { ApiError } from "./responses.js";
import { SESSION_COOKIE_NAME, SESSION_TTL_HOURS } from "../shared/constants.js";
import type { Role, SessionUser } from "../shared/types.js";
import { hashPassword as argonHashPassword, needsPasswordRehash, verifyPassword as argonVerifyPassword } from "./security/password.js";
import { deviceSummary } from "./security/auth-log.js";
import { getClientIp } from "./request.js";

// Password hashing lives in security/password.ts (Argon2id). These wrappers are
// re-exported here because older modules import them from auth.js.
export function hashPassword(password: string) {
  return argonHashPassword(password);
}

export function verifyPassword(password: string, hash: string) {
  return argonVerifyPassword(password, hash);
}

export { needsPasswordRehash };

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

export function toSessionUser(user: {
  id: string;
  fullName: string;
  studentId: string | null;
  email: string;
  role: string;
  departmentId: string | null;
  programme: string | null;
  level: string | null;
  academicYear: string | null;
  accountStatus: string;
  emailVerifiedAt?: Date | null;
  mfaEnabled?: boolean;
  biometricProfile?: { enrolmentStatus: string } | null;
}): SessionUser {
  return {
    id: user.id,
    fullName: user.fullName,
    studentId: user.studentId,
    email: user.email,
    role: user.role as Role,
    departmentId: user.departmentId,
    programme: user.programme,
    level: user.level,
    academicYear: user.academicYear,
    accountStatus: user.accountStatus,
    emailVerified: Boolean(user.emailVerifiedAt),
    faceEnrolled: user.biometricProfile?.enrolmentStatus === "ACTIVE",
    mfaEnabled: Boolean(user.mfaEnabled),
  };
}

const sessionInclude = {
  user: {
    include: { biometricProfile: { select: { enrolmentStatus: true } } },
  },
} as const;

export interface SessionMeta {
  request?: Request;
}

export async function createSession(userId: string, meta: SessionMeta = {}) {
  const token = newToken();
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_TTL_HOURS * 60 * 60 * 1000);
  const request = meta.request;
  await prisma.authSession.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      sessionIdentifier: randomBytes(8).toString("hex"),
      deviceInfo: request ? deviceSummary(request) : null,
      ipAddress: request ? getClientIp(request) : null,
      expiresAt,
      lastUsedAt: new Date(now),
    },
  });
  return token;
}

/** Revokes every active session for a user (optionally keeping one token). */
export async function revokeUserSessions(userId: string, reason: string, exceptTokenHash?: string) {
  await prisma.authSession.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(exceptTokenHash ? { tokenHash: { not: exceptTokenHash } } : {}),
    },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
}

export function sessionCookie(token: string, maxAgeSeconds: number) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "SameSite=Lax",
    `Path=/`,
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (env.isProduction || isHttpsApp()) parts.push("Secure");
  return parts.join("; ");
}

export function setSessionCookie(headers: Headers, token: string) {
  headers.append(
    "set-cookie",
    sessionCookie(token, SESSION_TTL_HOURS * 60 * 60),
  );
}

export function clearSessionCookie(headers: Headers) {
  headers.append(
    "set-cookie",
    `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${env.isProduction || isHttpsApp() ? "; Secure" : ""}`,
  );
}

function parseCookies(header: string | null) {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(value);
  }
  return result;
}

export function getSessionToken(request: Request) {
  return parseCookies(request.headers.get("cookie"))[SESSION_COOKIE_NAME] || null;
}

const HALF_TTL_MS = (SESSION_TTL_HOURS * 60 * 60 * 1000) / 2;
const TOUCH_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Resolves the signed-in user from the session cookie. Sessions slide forward
 * when less than half their lifetime remains (session renewal) and are
 * rejected once revoked, expired or when the account is no longer ACTIVE.
 */
export async function getSessionUser(request: Request): Promise<SessionUser | null> {
  const token = getSessionToken(request);
  if (!token) return null;
  const session = await prisma.authSession.findUnique({
    where: { tokenHash: hashToken(token) },
    include: sessionInclude,
  });
  const now = new Date();
  if (!session || session.revokedAt || session.expiresAt <= now) return null;
  if (session.user.accountStatus !== "ACTIVE") return null;

  const remaining = session.expiresAt.getTime() - now.getTime();
  const lastUsed = session.lastUsedAt?.getTime() ?? 0;
  if (remaining < HALF_TTL_MS) {
    await prisma.authSession.update({
      where: { id: session.id },
      data: {
        expiresAt: new Date(now.getTime() + SESSION_TTL_HOURS * 60 * 60 * 1000),
        renewedAt: now,
        lastUsedAt: now,
      },
    });
  } else if (now.getTime() - lastUsed > TOUCH_INTERVAL_MS) {
    await prisma.authSession.update({ where: { id: session.id }, data: { lastUsedAt: now } });
  }
  return toSessionUser(session.user);
}

export async function requireUser(request: Request): Promise<SessionUser> {
  const user = await getSessionUser(request);
  if (!user) throw new ApiError(401, "You must sign in to continue.", "UNAUTHENTICATED");
  return user;
}

export async function requireRole(request: Request, ...roles: Role[]): Promise<SessionUser> {
  const user = await requireUser(request);
  if (!roles.includes(user.role)) {
    throw new ApiError(403, "You do not have permission to perform this action.", "FORBIDDEN");
  }
  return user;
}

export function isAdminRole(role: Role) {
  return role === "UNIVERSITY_ADMIN" || role === "SUPER_ADMIN";
}

export function canManageAllCourses(role: Role) {
  return isAdminRole(role);
}
