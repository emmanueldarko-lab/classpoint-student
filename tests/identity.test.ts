import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../server/db.js";
import { hashToken, newToken } from "../server/auth.js";
import {
  PASSWORD,
  STRONG_PASSWORD,
  addRegistryEntry,
  blendDescriptor,
  buildEvidence,
  call,
  createAttendanceSession,
  createEnrolledStudent,
  createUser,
  issueFaceToken,
  login,
  makeDescriptor,
  registrationPayload,
  registerStudentViaApi,
  resetDb,
  seedBase,
  verifyFaceViaApi,
  type EvidenceVariant,
} from "./helpers.js";
import type { FaceAction } from "../shared/biometric.js";

describe("identity verification acceptance scenarios", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("accepts only one of two concurrent registrations for the same Student ID (and blocks a second email)", async () => {
    await addRegistryEntry("CONC-1", "Concurrent Student");
    const [first, second] = await Promise.all([
      call("/api/auth/register/start", { method: "POST", body: registrationPayload("CONC-1", "Concurrent Student", "conc-a@test.dev") }),
      call("/api/auth/register/start", { method: "POST", body: registrationPayload("CONC-1", "Concurrent Student", "conc-b@test.dev") }),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const conflict = first.status === 409 ? first : second;
    expect(conflict.body.error.code).toBe("STUDENT_ID_TAKEN");
    expect(conflict.body.error.message).toBe("Registration failed. This Student ID has already been registered by another user.");
    expect(await prisma.user.count({ where: { studentId: "CONC-1" } })).toBe(1);

    const third = await call("/api/auth/register/start", {
      method: "POST",
      body: registrationPayload("CONC-1", "Concurrent Student", "conc-c@test.dev"),
    });
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe("STUDENT_ID_TAKEN");
    expect(await prisma.user.count({ where: { studentId: "CONC-1" } })).toBe(1);
  });

  it("rejects a duplicate facial identity without revealing the existing account", async () => {
    const first = await registerStudentViaApi({ studentId: "FACE-1", fullName: "First Student", email: "face1@test.dev", seed: 5 });
    expect(first.enrol.status).toBe(201);

    const second = await registerStudentViaApi({ studentId: "FACE-2", fullName: "Second Student", email: "face2@test.dev", descriptor: makeDescriptor(5) });
    expect(second.enrol.status).toBe(409);
    expect(second.enrol.body.error.code).toBe("FACE_ALREADY_REGISTERED");
    expect(second.enrol.body.error.message).toBe("Registration failed. This facial identity has already been registered by another user.");
    const serialized = JSON.stringify(second.enrol.body);
    expect(serialized).not.toContain("face1@test.dev");
    expect(serialized).not.toContain("First Student");

    const secondUser = await prisma.user.findUniqueOrThrow({ where: { studentId: "FACE-2" } });
    expect(secondUser.accountStatus).toBe("PENDING_VERIFICATION");
    expect(await prisma.biometricProfile.findUnique({ where: { userId: secondUser.id } })).toBeNull();
    const duplicateLog = await prisma.biometricVerificationLog.findFirst({ where: { userId: secondUser.id, failureCategory: "DUPLICATE_FACE" } });
    expect(duplicateLog?.verificationStatus).toBe("FAILED");

    // A slightly different capture of the same face is still a confident duplicate.
    const third = await registerStudentViaApi({
      studentId: "FACE-3",
      fullName: "Third Student",
      email: "face3@test.dev",
      descriptor: blendDescriptor(makeDescriptor(5), makeDescriptor(6), 0.3),
    });
    expect(third.enrol.status).toBe(409);
    expect(third.enrol.body.error.code).toBe("FACE_ALREADY_REGISTERED");
  });

  it("sends an uncertain facial match to manual review instead of treating it as fraud", async () => {
    const first = await registerStudentViaApi({ studentId: "REV-1", fullName: "Review One", email: "rev1@test.dev", seed: 41 });
    expect(first.enrol.status).toBe(201);
    const descA = makeDescriptor(41);

    // ~0.53 from the first student: above the duplicate threshold (0.48) but inside the review band (0.60).
    const uncertain = blendDescriptor(descA, makeDescriptor(42), 0.58);
    const second = await registerStudentViaApi({ studentId: "REV-2", fullName: "Review Two", email: "rev2@test.dev", descriptor: uncertain });
    expect(second.enrol.status).toBe(202);
    expect(second.enrol.body.data.status).toBe("PENDING_REVIEW");

    const secondUser = await prisma.user.findUniqueOrThrow({ where: { studentId: "REV-2" } });
    expect(secondUser.accountStatus).toBe("PENDING_VERIFICATION");
    expect(secondUser.role).toBe("STUDENT");
    const request = await prisma.biometricEnrolmentRequest.findFirstOrThrow({ where: { userId: secondUser.id, status: "PENDING" } });
    expect(request.reason).toBe("DUPLICATE_UNCERTAIN");

    const pendingLogin = await call("/api/auth/login", { method: "POST", body: { identifier: "rev2@test.dev", password: STRONG_PASSWORD } });
    expect(pendingLogin.status).toBe(403);
    expect(pendingLogin.body.error.code).toBe("ACCOUNT_PENDING_VERIFICATION");

    const admin = await createUser("UNIVERSITY_ADMIN", "RVW");
    const adminCookie = await login(admin.email);
    const queue = await call("/api/admin/biometric/reviews?status=PENDING", { cookie: adminCookie });
    expect(queue.status).toBe(200);
    expect(queue.body.data.some((item: { id: string }) => item.id === request.id)).toBe(true);
    expect(JSON.stringify(queue.body)).not.toContain("encryptedBiometricTemplate");

    const approve = await call(`/api/admin/biometric/reviews/${request.id}/decision`, { method: "POST", cookie: adminCookie, body: { decision: "APPROVE" } });
    expect(approve.status).toBe(200);
    expect(approve.body.data.status).toBe("APPROVED");
    const approvedUser = await prisma.user.findUniqueOrThrow({ where: { id: secondUser.id } });
    expect(approvedUser.accountStatus).toBe("ACTIVE");
    expect((await prisma.biometricProfile.findUniqueOrThrow({ where: { userId: secondUser.id } })).enrolmentStatus).toBe("ACTIVE");
    const loginAfterApproval = await call("/api/auth/login", { method: "POST", body: { identifier: "rev2@test.dev", password: STRONG_PASSWORD } });
    expect(loginAfterApproval.status).toBe(200);
    expect(loginAfterApproval.body.data.faceEnrolled).toBe(true);

    // A rejected review leaves the account pending and notifies the student.
    const third = await registerStudentViaApi({ studentId: "REV-3", fullName: "Review Three", email: "rev3@test.dev", descriptor: blendDescriptor(descA, makeDescriptor(43), 0.56) });
    expect(third.enrol.status).toBe(202);
    const thirdUser = await prisma.user.findUniqueOrThrow({ where: { studentId: "REV-3" } });
    const thirdRequest = await prisma.biometricEnrolmentRequest.findFirstOrThrow({ where: { userId: thirdUser.id, status: "PENDING" } });
    const reject = await call(`/api/admin/biometric/reviews/${thirdRequest.id}/decision`, { method: "POST", cookie: adminCookie, body: { decision: "REJECT" } });
    expect(reject.status).toBe(200);
    expect(reject.body.data.status).toBe("REJECTED");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: thirdUser.id } })).accountStatus).toBe("PENDING_VERIFICATION");
    const notice = await prisma.notification.findFirst({ where: { userId: thirdUser.id, title: "Face enrolment not approved" } });
    expect(notice).not.toBeNull();
  });

  it("rejects printed-photo, static and incomplete captures, and lets the student retry", async () => {
    await addRegistryEntry("LIVE-1", "Liveness Student");
    const start = await call("/api/auth/register/start", { method: "POST", body: registrationPayload("LIVE-1", "Liveness Student", "live1@test.dev") });
    expect(start.status).toBe(201);
    const registrationToken = start.body.data.registrationToken as string;
    await call("/api/auth/register/verify-email", { method: "POST", body: { registrationToken, code: start.body.data.devCode } });
    const descriptor = makeDescriptor(51);

    const attempt = async (variant: EvidenceVariant) => {
      const challenge = await call("/api/biometric/challenge", { method: "POST", body: { purpose: "ENROLMENT", registrationToken } });
      expect(challenge.status).toBe(200);
      const actions = challenge.body.data.actions as FaceAction[];
      return call("/api/biometric/enrol", {
        method: "POST",
        body: { registrationToken, challengeId: challenge.body.data.challengeId, consent: true, ...buildEvidence({ actions, descriptor, variant }) },
      });
    };

    const staticAttempt = await attempt("NO_MOTION");
    expect(staticAttempt.status).toBe(422);
    expect(staticAttempt.body.error.code).toBe("LIVENESS_FAILED");

    const noBlink = await attempt("NO_BLINK");
    expect(noBlink.status).toBe(422);
    expect(noBlink.body.error.code).toBe("LIVENESS_FAILED");
    expect(noBlink.body.error.message.toLowerCase()).toContain("blink");

    const noTurn = await attempt("NO_TURN");
    expect(noTurn.status).toBe(422);
    expect(noTurn.body.error.code).toBe("LIVENESS_FAILED");

    const outOfOrder = await attempt("OUT_OF_ORDER");
    expect(outOfOrder.status).toBe(422);
    expect(outOfOrder.body.error.code).toBe("INVALID_EVIDENCE");

    const badFraming = await attempt("BAD_FRAMING");
    expect(badFraming.status).toBe(422);
    expect(badFraming.body.error.code).toBe("FACE_NOT_VISIBLE");

    const inconsistent = await attempt("INCONSISTENT");
    expect(inconsistent.status).toBe(422);
    expect(inconsistent.body.error.code).toBe("LIVENESS_FAILED");

    // Still pending after every failed attempt, and a clean retry succeeds.
    expect((await prisma.user.findUniqueOrThrow({ where: { studentId: "LIVE-1" } })).accountStatus).toBe("PENDING_VERIFICATION");
    expect(await prisma.biometricProfile.count()).toBe(0);
    const retry = await attempt("VALID");
    expect(retry.status).toBe(201);
    expect(retry.body.data.status).toBe("ACTIVE");
  });

  it("rejects another student's face during attendance even with the correct password, without suspending the account", async () => {
    const base = await seedBase();
    const { student: other, descriptor: otherDescriptor } = await createEnrolledStudent("OTH", 12);
    await prisma.courseEnrolment.create({ data: { studentId: other.id, courseId: base.course.id, semesterId: base.semester.id } });
    const session = await createAttendanceSession(base);

    // Someone signs in with the student's correct password...
    const victimCookie = await login("stu@test.dev");
    // ...but presents their own face.
    const { verify } = await verifyFaceViaApi({ cookie: victimCookie, sessionId: session.id, descriptor: otherDescriptor });
    expect(verify.status).toBe(403);
    expect(verify.body.error.code).toBe("FACE_MISMATCH");
    expect(verify.body.error.message).toContain("does not match");

    expect(await prisma.faceVerificationToken.count()).toBe(0);
    expect(await prisma.attendanceRecord.count()).toBe(0);
    const victim = await prisma.user.findUniqueOrThrow({ where: { id: base.student.id } });
    expect(victim.accountStatus).toBe("ACTIVE");
    expect((await prisma.biometricProfile.findUniqueOrThrow({ where: { userId: base.student.id } })).lastVerifiedAt).toBeNull();
    const log = await prisma.biometricVerificationLog.findFirst({ where: { userId: base.student.id, purpose: "ATTENDANCE" } });
    expect(log?.verificationStatus).toBe("FAILED");
    expect(log?.matchResult).toBe("NO_MATCH");

    // The legitimate student verifies with their own face and marks attendance.
    const own = await verifyFaceViaApi({ cookie: victimCookie, sessionId: session.id, descriptor: base.descriptor });
    expect(own.verify.status).toBe(200);
    expect(own.verify.body.data.verificationToken).toBeTruthy();
    const mark = await call("/api/attendance/mark", {
      method: "POST",
      cookie: victimCookie,
      body: { sessionId: session.id, latitude: 5.6037, longitude: -0.187, accuracy: 10, faceVerificationToken: own.verify.body.data.verificationToken },
    });
    expect(mark.status).toBe(201);
    const record = await prisma.attendanceRecord.findUniqueOrThrow({ where: { sessionId_studentId: { sessionId: session.id, studentId: base.student.id } } });
    expect(record.verificationResult).toBe("FACE_AND_GEOFENCE");
    expect(record.faceMatchDistance).not.toBeNull();
    expect(record.faceMatchDistance as number).toBeLessThanOrEqual(0.55);
  });

  it("requires a valid single-use face verification token for attendance", async () => {
    const base = await seedBase();
    const session = await createAttendanceSession(base);
    const secondSession = await createAttendanceSession(base);
    const cookie = await login("stu@test.dev");
    const coords = { latitude: 5.6037, longitude: -0.187, accuracy: 10 };
    const markWith = (faceVerificationToken?: string, sessionId = session.id) =>
      call("/api/attendance/mark", {
        method: "POST",
        cookie,
        body: { sessionId, ...coords, ...(faceVerificationToken ? { faceVerificationToken } : {}) },
      });

    const missing = await markWith();
    expect(missing.status).toBe(403);
    expect(missing.body.error.code).toBe("FACE_VERIFICATION_REQUIRED");

    const bogus = await markWith("this-is-not-a-real-face-verification-token-1234567890");
    expect(bogus.status).toBe(403);
    expect(bogus.body.error.code).toBe("FACE_VERIFICATION_REQUIRED");

    const { student: other } = await createEnrolledStudent("TKN", 14);
    const wrongUser = await markWith(await issueFaceToken(other.id, session.id));
    expect(wrongUser.status).toBe(403);
    expect(wrongUser.body.error.code).toBe("FACE_TOKEN_INVALID");

    const wrongSession = await markWith(await issueFaceToken(base.student.id, secondSession.id));
    expect(wrongSession.status).toBe(403);
    expect(wrongSession.body.error.code).toBe("FACE_TOKEN_INVALID");

    const usedToken = await issueFaceToken(base.student.id, session.id);
    await prisma.faceVerificationToken.updateMany({ where: { tokenHash: hashToken(usedToken) }, data: { usedAt: new Date() } });
    const used = await markWith(usedToken);
    expect(used.status).toBe(409);
    expect(used.body.error.code).toBe("FACE_TOKEN_USED");

    const expiredToken = newToken(32);
    await prisma.faceVerificationToken.create({
      data: { tokenHash: hashToken(expiredToken), userId: base.student.id, sessionId: session.id, similarity: 0.9, livenessStatus: "PASSED", expiresAt: new Date(Date.now() - 1000) },
    });
    const expired = await markWith(expiredToken);
    expect(expired.status).toBe(403);
    expect(expired.body.error.code).toBe("FACE_TOKEN_EXPIRED");

    expect(await prisma.attendanceRecord.count()).toBe(0);

    // A live face check that fails liveness does not issue a token either.
    const { student: attacker } = await createEnrolledStudent("ATK", 15);
    const attackerCookie = await login("atk@test.dev");
    await prisma.courseEnrolment.create({ data: { studentId: attacker.id, courseId: base.course.id, semesterId: base.semester.id } });
    const tokensBefore = await prisma.faceVerificationToken.count();
    const liveness = await verifyFaceViaApi({ cookie: attackerCookie, sessionId: session.id, descriptor: makeDescriptor(15), variant: "NO_BLINK" });
    expect(liveness.verify.status).toBe(422);
    expect(liveness.verify.body.error.code).toBe("LIVENESS_FAILED");
    expect(await prisma.faceVerificationToken.count()).toBe(tokensBefore);
    expect(await prisma.attendanceRecord.count()).toBe(0);
  });

  it("enforces the geofence even after a successful face verification", async () => {
    const base = await seedBase();
    const session = await createAttendanceSession(base);
    const cookie = await login("stu@test.dev");
    const { verify } = await verifyFaceViaApi({ cookie, sessionId: session.id, descriptor: base.descriptor });
    expect(verify.status).toBe(200);
    const token = verify.body.data.verificationToken as string;

    const outside = await call("/api/attendance/mark", {
      method: "POST",
      cookie,
      body: { sessionId: session.id, latitude: 5.61, longitude: -0.187, accuracy: 10, faceVerificationToken: token },
    });
    expect(outside.status).toBe(403);
    expect(outside.body.error.code).toBe("OUTSIDE_GEOFENCE");
    expect(await prisma.attendanceRecord.count()).toBe(0);

    // The unused token can still be redeemed for an attempt inside the zone.
    const inside = await call("/api/attendance/mark", {
      method: "POST",
      cookie,
      body: { sessionId: session.id, latitude: 5.6037, longitude: -0.187, accuracy: 10, faceVerificationToken: token },
    });
    expect(inside.status).toBe(201);
    expect(inside.body.data.status).toBe("PRESENT");
    const record = await prisma.attendanceRecord.findUniqueOrThrow({ where: { sessionId_studentId: { sessionId: session.id, studentId: base.student.id } } });
    expect(record.verificationResult).toBe("FACE_AND_GEOFENCE");
  });

  it("blocks suspended and disabled accounts, revokes their sessions, and rejects revoked session cookies", async () => {
    const base = await seedBase();
    const admin = await createUser("UNIVERSITY_ADMIN", "SUS");
    const adminCookie = await login(admin.email);
    const studentCookie = await login("stu@test.dev");
    expect((await call("/api/auth/me", { cookie: studentCookie })).status).toBe(200);

    const suspend = await call(`/api/admin/users/${base.student.id}/status`, {
      method: "PUT",
      cookie: adminCookie,
      body: { status: "SUSPENDED", reason: "Disciplinary review" },
    });
    expect(suspend.status).toBe(200);
    expect(suspend.body.data.accountStatus).toBe("SUSPENDED");
    expect((await call("/api/auth/me", { cookie: studentCookie })).status).toBe(401);
    const suspendedLogin = await call("/api/auth/login", { method: "POST", body: { identifier: "stu@test.dev", password: PASSWORD } });
    expect(suspendedLogin.status).toBe(403);
    expect(suspendedLogin.body.error.code).toBe("ACCOUNT_SUSPENDED");

    const reactivate = await call(`/api/admin/users/${base.student.id}/status`, { method: "PUT", cookie: adminCookie, body: { status: "ACTIVE" } });
    expect(reactivate.status).toBe(200);
    const freshCookie = await login("stu@test.dev");

    const secondCookie = await login("stu@test.dev");
    expect((await call("/api/auth/me", { cookie: secondCookie })).status).toBe(200);
    const revokeOthers = await call("/api/auth/sessions/revoke-others", { method: "POST", cookie: freshCookie });
    expect(revokeOthers.status).toBe(200);
    expect((await call("/api/auth/me", { cookie: secondCookie })).status).toBe(401);
    expect((await call("/api/auth/me", { cookie: freshCookie })).status).toBe(200);

    const sessions = await call("/api/auth/sessions", { cookie: freshCookie });
    expect(sessions.status).toBe(200);
    const current = sessions.body.data.find((item: { current: boolean }) => item.current);
    expect(current).toBeTruthy();
    expect(JSON.stringify(sessions.body.data)).not.toContain("tokenHash");
    const revokeCurrent = await call(`/api/auth/sessions/${current.id}`, { method: "DELETE", cookie: freshCookie });
    expect(revokeCurrent.status).toBe(200);
    expect((await call("/api/auth/me", { cookie: freshCookie })).status).toBe(401);

    const disabledCookie = await login("stu@test.dev");
    const disable = await call(`/api/admin/users/${base.student.id}/status`, {
      method: "PUT",
      cookie: adminCookie,
      body: { status: "DISABLED", reason: "Left the university" },
    });
    expect(disable.status).toBe(200);
    expect((await call("/api/auth/me", { cookie: disabledCookie })).status).toBe(401);
    const disabledLogin = await call("/api/auth/login", { method: "POST", body: { identifier: "stu@test.dev", password: PASSWORD } });
    expect(disabledLogin.status).toBe(403);
    expect(disabledLogin.body.error.code).toBe("ACCOUNT_DISABLED");
  });

  it("blocks students and course representatives from administrative identity endpoints", async () => {
    const base = await seedBase();
    const studentCookie = await login("stu@test.dev");
    const repCookie = await login("rep@test.dev");
    const endpoints: Array<[string, string, unknown?]> = [
      ["GET", "/api/admin/registry"],
      ["POST", "/api/admin/registry", { studentId: "HACK-1", fullName: "Hacker" }],
      ["POST", "/api/admin/registry/import", { text: "HACK-2, Hacker Two" }],
      ["GET", "/api/admin/biometric/reviews?status=PENDING"],
      ["POST", "/api/admin/biometric/reviews/anything/decision", { decision: "APPROVE" }],
      ["GET", "/api/admin/security/logs?type=auth"],
      ["PUT", `/api/admin/users/${base.student.id}/status`, { status: "ACTIVE" }],
      ["POST", `/api/admin/users/${base.student.id}/verify-email`],
    ];
    for (const cookie of [studentCookie, repCookie]) {
      for (const [method, path, body] of endpoints) {
        const response = await call(path, { method, cookie, ...(body !== undefined ? { body } : {}) });
        expect(response.status, `${method} ${path}`).toBe(403);
      }
    }
    expect(await prisma.studentRegistryEntry.count()).toBe(0);
  });

  it("never exposes biometric templates or descriptors through APIs", async () => {
    const base = await seedBase();
    const admin = await createUser("UNIVERSITY_ADMIN", "PRI");
    const adminCookie = await login(admin.email);
    const studentCookie = await login("stu@test.dev");
    const profile = await prisma.biometricProfile.findUniqueOrThrow({ where: { userId: base.student.id } });

    const me = await call("/api/auth/me", { cookie: studentCookie });
    const status = await call("/api/biometric/status", { cookie: studentCookie });
    const users = await call("/api/users", { cookie: adminCookie });
    const logs = await call("/api/admin/security/logs?type=biometric", { cookie: adminCookie });
    const registry = await call("/api/admin/registry", { cookie: adminCookie });
    const reviews = await call("/api/admin/biometric/reviews?status=ALL", { cookie: adminCookie });

    for (const response of [me, status, users, logs, registry, reviews]) {
      const text = JSON.stringify(response.body);
      expect(text).not.toContain(profile.encryptedBiometricTemplate);
      expect(text).not.toContain("encryptedBiometricTemplate");
      expect(text).not.toContain("descriptor");
    }
    expect(status.status).toBe(200);
    expect(Object.keys(status.body.data).sort()).toEqual([
      "consentAt", "emailVerified", "enrolled", "enrolledAt", "enrolmentStatus", "lastVerifiedAt", "pendingReason", "pendingReview", "provider",
    ]);
    expect(status.body.data.enrolled).toBe(true);
    expect((await call("/api/biometric/status")).status).toBe(401);
    expect(profile.encryptedBiometricTemplate.startsWith("v1.")).toBe(true);
    expect(profile.encryptedBiometricTemplate).not.toContain("descriptors");
  });

  it("records every authentication and biometric event in the audit trails", async () => {
    const base = await seedBase();
    const superAdmin = await createUser("SUPER_ADMIN", "AUD");
    const superCookie = await login(superAdmin.email);
    const studentCookie = await login("stu@test.dev");
    await call("/api/auth/login", { method: "POST", body: { identifier: "stu@test.dev", password: "WrongPass#1" } });

    const session = await createAttendanceSession(base);
    const mismatch = await verifyFaceViaApi({ cookie: studentCookie, sessionId: session.id, descriptor: makeDescriptor(99) });
    expect(mismatch.verify.status).toBe(403);
    const own = await verifyFaceViaApi({ cookie: studentCookie, sessionId: session.id, descriptor: base.descriptor });
    expect(own.verify.status).toBe(200);

    const authLogs = await prisma.authenticationLog.findMany({ where: { userId: base.student.id } });
    expect(authLogs.some((log) => log.eventType === "LOGIN" && log.eventStatus === "SUCCESS")).toBe(true);
    expect(authLogs.some((log) => log.eventType === "LOGIN" && log.eventStatus === "FAILURE")).toBe(true);
    expect(authLogs.some((log) => log.eventType === "FACE_VERIFICATION" && log.eventStatus === "FAILURE" && log.failureCategory === "FACE_MISMATCH")).toBe(true);
    expect(authLogs.some((log) => log.eventType === "FACE_VERIFICATION" && log.eventStatus === "SUCCESS")).toBe(true);

    const bioLogs = await prisma.biometricVerificationLog.findMany({ where: { userId: base.student.id } });
    expect(bioLogs.some((log) => log.purpose === "ATTENDANCE" && log.verificationStatus === "FAILED" && log.failureCategory === "FACE_MISMATCH")).toBe(true);
    expect(bioLogs.some((log) => log.purpose === "ATTENDANCE" && log.verificationStatus === "VERIFIED" && log.matchResult === "MATCH")).toBe(true);

    const audits = await prisma.auditLog.findMany({ where: { actorId: base.student.id } });
    expect(audits.some((entry) => entry.action === "BIOMETRIC_VERIFICATION_FAILED")).toBe(true);
    expect(audits.some((entry) => entry.action === "BIOMETRIC_VERIFIED")).toBe(true);
    expect(audits.some((entry) => entry.action === "LOGIN_FAILED")).toBe(true);

    for (const type of ["auth", "biometric", "audit"]) {
      const response = await call(`/api/admin/security/logs?type=${type}&limit=200`, { cookie: superCookie });
      expect(response.status).toBe(200);
      expect(Array.isArray(response.body.data)).toBe(true);
      expect(response.body.data.length).toBeGreaterThan(0);
    }
    const admin = await createUser("UNIVERSITY_ADMIN", "AUD2");
    const adminCookie = await login(admin.email);
    expect((await call("/api/admin/security/logs?type=audit", { cookie: adminCookie })).status).toBe(403);
    expect((await call("/api/admin/security/logs?type=auth", { cookie: adminCookie })).status).toBe(200);
  });

  it("provides an authorised alternative verification route", async () => {
    const base = await seedBase();
    const admin = await createUser("UNIVERSITY_ADMIN", "ALT");
    const adminCookie = await login(admin.email);
    const studentCookie = await login("stu@test.dev");
    const recovery = await call("/api/biometric/recovery-request", {
      method: "POST",
      cookie: studentCookie,
      body: { reason: "Camera is broken and my face is bruised" },
    });
    expect(recovery.status).toBe(200);
    expect(recovery.body.data.message).toContain("assisted attendance");
    expect(await prisma.auditLog.findFirst({ where: { action: "BIOMETRIC_RECOVERY_REQUESTED", actorId: base.student.id } })).not.toBeNull();

    // The request is durable: it sits in the administrator review queue with
    // the student's explanation and notifies active administrators.
    const request = await prisma.biometricEnrolmentRequest.findFirstOrThrow({ where: { userId: base.student.id, reason: "RECOVERY", status: "PENDING" } });
    expect(request.studentNote).toContain("Camera is broken");
    const reviews = await call("/api/admin/biometric/reviews?status=PENDING", { cookie: adminCookie });
    expect(reviews.status).toBe(200);
    expect(reviews.body.data.some((item: { id: string; reason: string }) => item.id === request.id && item.reason === "RECOVERY")).toBe(true);
    const notifications = await call("/api/notifications", { cookie: adminCookie });
    expect(notifications.body.data.some((item: { title: string }) => item.title.toLowerCase().includes("recovery"))).toBe(true);

    // While the recovery request is pending the enrolled face still works.
    const statusBefore = await call("/api/biometric/status", { cookie: studentCookie });
    expect(statusBefore.body.data.enrolled).toBe(true);
    expect(statusBefore.body.data.pendingReason).toBe("RECOVERY");

    // Approving the recovery resets the stored reference so the student can
    // enrol again (a fresh enrolment still runs duplicate-face checks).
    const approve = await call(`/api/admin/biometric/reviews/${request.id}/decision`, {
      method: "POST",
      cookie: adminCookie,
      body: { decision: "APPROVE", note: "Verified the student in person" },
    });
    expect(approve.status).toBe(200);
    expect(approve.body.data.status).toBe("APPROVED");
    const profileAfter = await prisma.biometricProfile.findUniqueOrThrow({ where: { userId: base.student.id } });
    expect(profileAfter.enrolmentStatus).toBe("REVOKED");
    expect(await prisma.auditLog.findFirst({ where: { action: "BIOMETRIC_RECOVERY_APPROVED", actorId: admin.id } })).not.toBeNull();

    const challenge = await call("/api/biometric/challenge", { method: "POST", cookie: studentCookie, body: { purpose: "ENROLMENT" } });
    expect(challenge.status).toBe(200);
    const reEnrol = await call("/api/biometric/enrol", {
      method: "POST",
      cookie: studentCookie,
      body: { challengeId: challenge.body.data.challengeId, consent: true, ...buildEvidence({ actions: challenge.body.data.actions as FaceAction[], descriptor: base.descriptor }) },
    });
    expect(reEnrol.status).toBe(200);
    expect(reEnrol.body.data.status).toBe("ACTIVE");

    const repCookie = await login("rep@test.dev");
    const manual = await call("/api/attendance/manual-record", {
      method: "POST",
      cookie: repCookie,
      body: { courseId: base.course.id, studentId: base.student.id, date: "2026-12-21", status: "PRESENT", reason: "Identity verified in person by course representative" },
    });
    expect(manual.status).toBe(200);
    expect(manual.body.data.status).toBe("PRESENT");
    expect(manual.body.data.source).toBe("MANUAL_CORRECTION");
    expect(await prisma.auditLog.findFirst({ where: { action: "MANUAL_ATTENDANCE_RECORD", actorId: base.representative.id } })).not.toBeNull();

    const otherCourse = await prisma.course.create({ data: { courseCode: "ALT101", courseTitle: "Other Course", departmentId: base.department.id } });
    const forbidden = await call("/api/attendance/manual-record", {
      method: "POST",
      cookie: repCookie,
      body: { courseId: otherCourse.id, studentId: base.student.id, date: "2026-12-21", status: "PRESENT", reason: "Not my course at all" },
    });
    expect(forbidden.status).toBe(403);
  });

  it("requires approval for face re-enrolment and replaces the template only after approval", async () => {
    const base = await seedBase();
    const studentCookie = await login("stu@test.dev");
    const session = await createAttendanceSession(base);
    const newDescriptor = makeDescriptor(71);

    const challenge = await call("/api/biometric/challenge", { method: "POST", cookie: studentCookie, body: { purpose: "ENROLMENT" } });
    expect(challenge.status).toBe(200);
    const actions = challenge.body.data.actions as FaceAction[];
    const enrol = await call("/api/biometric/enrol", {
      method: "POST",
      cookie: studentCookie,
      body: { challengeId: challenge.body.data.challengeId, consent: true, ...buildEvidence({ actions, descriptor: newDescriptor }) },
    });
    expect(enrol.status).toBe(202);
    expect(enrol.body.data.status).toBe("PENDING_REVIEW");

    const request = await prisma.biometricEnrolmentRequest.findFirstOrThrow({ where: { userId: base.student.id, status: "PENDING" } });
    expect(request.reason).toBe("RE_ENROLMENT");

    // The current face reference stays active while the request is pending.
    const stillOld = await verifyFaceViaApi({ cookie: studentCookie, sessionId: session.id, descriptor: base.descriptor });
    expect(stillOld.verify.status).toBe(200);
    const newBefore = await verifyFaceViaApi({ cookie: studentCookie, sessionId: session.id, descriptor: newDescriptor });
    expect(newBefore.verify.status).toBe(403);
    expect(newBefore.verify.body.error.code).toBe("FACE_MISMATCH");

    const admin = await createUser("UNIVERSITY_ADMIN", "REN");
    const adminCookie = await login(admin.email);
    const approve = await call(`/api/admin/biometric/reviews/${request.id}/decision`, {
      method: "POST",
      cookie: adminCookie,
      body: { decision: "APPROVE", note: "Verified appearance change" },
    });
    expect(approve.status).toBe(200);
    expect(approve.body.data.status).toBe("APPROVED");

    // After approval the new face works and the outdated template no longer does.
    const newAfter = await verifyFaceViaApi({ cookie: studentCookie, sessionId: session.id, descriptor: newDescriptor });
    expect(newAfter.verify.status).toBe(200);
    const oldAfter = await verifyFaceViaApi({ cookie: studentCookie, sessionId: session.id, descriptor: base.descriptor });
    expect(oldAfter.verify.status).toBe(403);
    expect(oldAfter.verify.body.error.code).toBe("FACE_MISMATCH");
    expect((await prisma.biometricProfile.findUniqueOrThrow({ where: { userId: base.student.id } })).enrolmentStatus).toBe("ACTIVE");
  });
});
