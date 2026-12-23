import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../server/db.js";
import { totpCode } from "../server/security/totp.js";
import {
  PASSWORD,
  STRONG_PASSWORD,
  addRegistryEntry,
  buildEvidence,
  call,
  createUser,
  login,
  makeDescriptor,
  registrationPayload,
  registerStudentViaApi,
  resetDb,
  seedBase,
} from "./helpers.js";
import type { FaceAction } from "../shared/biometric.js";

describe("authentication, registration and role-based access", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("registers a student through the multi-stage flow and activates the account only after face enrolment", async () => {
    await addRegistryEntry("PU1001", "Ama Mensah", { email: "ama@test.dev" });

    const start = await call("/api/auth/register/start", {
      method: "POST",
      body: registrationPayload("PU1001", "Ama Mensah", "ama@test.dev"),
    });
    expect(start.status).toBe(201);
    expect(start.body.data.next).toBe("VERIFY_EMAIL");
    expect(start.body.data.emailDelivery).toBe("DEV_ECHO");
    expect(start.body.data.devCode).toMatch(/^\d{6}$/);
    expect(start.cookie).toBe(""); // no session before verification + face enrolment

    const pending = await prisma.user.findUniqueOrThrow({ where: { studentId: "PU1001" } });
    expect(pending.accountStatus).toBe("PENDING_VERIFICATION");
    expect(pending.role).toBe("STUDENT");
    expect(pending.emailVerifiedAt).toBeNull();
    expect(pending.consentAcceptedAt).not.toBeNull();

    const registrationToken = start.body.data.registrationToken as string;
    const wrongCode = await call("/api/auth/register/verify-email", {
      method: "POST",
      body: { registrationToken, code: "000000" === start.body.data.devCode ? "111111" : "000000" },
    });
    expect(wrongCode.status).toBe(400);
    expect(wrongCode.body.error.code).toBe("EMAIL_CODE_INVALID");

    const verify = await call("/api/auth/register/verify-email", {
      method: "POST",
      body: { registrationToken, code: start.body.data.devCode },
    });
    expect(verify.status).toBe(200);
    expect(verify.body.data.next).toBe("FACE_ENROLMENT");

    const afterEmail = await prisma.user.findUniqueOrThrow({ where: { studentId: "PU1001" } });
    expect(afterEmail.emailVerifiedAt).not.toBeNull();
    expect(afterEmail.accountStatus).toBe("PENDING_VERIFICATION");

    const challenge = await call("/api/biometric/challenge", {
      method: "POST",
      body: { purpose: "ENROLMENT", registrationToken },
    });
    expect(challenge.status).toBe(200);
    expect(challenge.body.data.actions).toEqual(["BLINK_TWICE", "TURN_RIGHT", "LOOK_STRAIGHT"]);

    const enrol = await call("/api/biometric/enrol", {
      method: "POST",
      body: {
        registrationToken,
        challengeId: challenge.body.data.challengeId,
        consent: true,
        ...buildEvidence({ actions: challenge.body.data.actions as FaceAction[], descriptor: makeDescriptor(7) }),
      },
    });
    expect(enrol.status).toBe(201);
    expect(enrol.body.data.status).toBe("ACTIVE");
    expect(enrol.body.data.next).toBe("DASHBOARD");
    expect(enrol.body.data.user.role).toBe("STUDENT");
    expect(enrol.body.data.user.faceEnrolled).toBe(true);
    expect(enrol.cookie).toContain("classpoint_session=");

    const me = await call("/api/auth/me", { cookie: enrol.cookie });
    expect(me.status).toBe(200);
    expect(me.body.data.studentId).toBe("PU1001");
    expect(me.body.data.faceEnrolled).toBe(true);

    const profile = await prisma.biometricProfile.findUniqueOrThrow({ where: { userId: pending.id } });
    expect(profile.enrolmentStatus).toBe("ACTIVE");
    expect(profile.encryptedBiometricTemplate).not.toContain("descriptor");
    expect(profile.encryptedBiometricTemplate.startsWith("v1.")).toBe(true);

    const audit = await prisma.auditLog.findFirst({ where: { action: "USER_REGISTERED", actorId: pending.id } });
    expect(audit).not.toBeNull();
    const authLog = await prisma.authenticationLog.findFirst({ where: { userId: pending.id, eventType: "REGISTRATION_COMPLETED", eventStatus: "SUCCESS" } });
    expect(authLog).not.toBeNull();
  });

  it("rejects duplicate student IDs with the specified message and leaves the original account intact", async () => {
    await registerStudentViaApi({ studentId: "PU2002", fullName: "Kwame Mensah", email: "kwame@test.dev", seed: 2 });
    const duplicate = await call("/api/auth/register/start", {
      method: "POST",
      body: registrationPayload("PU2002", "Kwame Mensah", "another@test.dev"),
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("STUDENT_ID_TAKEN");
    expect(duplicate.body.error.message).toBe("Registration failed. This Student ID has already been registered by another user.");
    expect(await prisma.user.count({ where: { studentId: "PU2002" } })).toBe(1);
  });

  it("resumes an unfinished registration when the same student re-enters their details", async () => {
    await addRegistryEntry("PU2003", "Adwoa Serwaa");
    const payload = registrationPayload("PU2003", "Adwoa Serwaa", "adwoa@test.dev");
    const first = await call("/api/auth/register/start", { method: "POST", body: payload });
    expect(first.status).toBe(201);

    // A wrong password must not expose or take over the pending account.
    const wrongPassword = await call("/api/auth/register/start", {
      method: "POST",
      body: registrationPayload("PU2003", "Adwoa Serwaa", "adwoa@test.dev", {
        password: "WrongPass#2026",
        confirmPassword: "WrongPass#2026",
      }),
    });
    expect(wrongPassword.status).toBe(409);
    expect(wrongPassword.body.error.code).toBe("STUDENT_ID_TAKEN");

    const resumed = await call("/api/auth/register/start", { method: "POST", body: payload });
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.next).toBe("VERIFY_EMAIL");
    expect(resumed.body.data.devCode).toMatch(/^\d{6}$/);
    expect(await prisma.user.count({ where: { studentId: "PU2003" } })).toBe(1);

    const verify = await call("/api/auth/register/verify-email", {
      method: "POST",
      body: { registrationToken: resumed.body.data.registrationToken, code: resumed.body.data.devCode },
    });
    expect(verify.status).toBe(200);

    const afterEmail = await call("/api/auth/register/start", { method: "POST", body: payload });
    expect(afterEmail.status).toBe(200);
    expect(afterEmail.body.data.next).toBe("FACE_ENROLMENT");
    expect(afterEmail.body.data.devCode).toBeUndefined();
  });

  it("lets students register with their own Student ID without a register lookup", async () => {
    const unknown = await call("/api/auth/register/start", {
      method: "POST",
      body: registrationPayload("GHOST-1", "Ama Mensah", "ghost@test.dev", { programme: "Information Technology", level: "200" }),
    });
    expect(unknown.status).toBe(201);
    expect(unknown.body.data.next).toBe("VERIFY_EMAIL");

    const created = await prisma.user.findUniqueOrThrow({ where: { studentId: "GHOST-1" } });
    expect(created.accountStatus).toBe("PENDING_VERIFICATION");
    expect(created.programme).toBe("Information Technology");
    expect(created.level).toBe("200");

    // A name that differs from any register entry is also accepted.
    await addRegistryEntry("PU3003", "Ama Mensah");
    const otherName = await call("/api/auth/register/start", {
      method: "POST",
      body: registrationPayload("PU3003", "Kofi Boateng", "kofi@test.dev"),
    });
    expect(otherName.status).toBe(201);
    expect(otherName.body.data.next).toBe("VERIFY_EMAIL");
    expect(await prisma.user.findUniqueOrThrow({ where: { studentId: "PU3003" } })).toMatchObject({
      fullName: "Kofi Boateng",
      accountStatus: "PENDING_VERIFICATION",
    });
  });

  it("enforces the strong password policy at registration", async () => {
    await addRegistryEntry("PU4004", "Yaa Asantewaa");
    const weak = await call("/api/auth/register/start", {
      method: "POST",
      body: registrationPayload("PU4004", "Yaa Asantewaa", "yaa@test.dev", { password: "password123", confirmPassword: "password123" }),
    });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe("WEAK_PASSWORD");
  });

  it("blocks pending accounts from signing in and rejects invalid credentials with a generic message", async () => {
    await addRegistryEntry("PU5005", "Kojo Antwi");
    const start = await call("/api/auth/register/start", {
      method: "POST",
      body: registrationPayload("PU5005", "Kojo Antwi", "kojo@test.dev"),
    });
    expect(start.status).toBe(201);
    const pendingLogin = await call("/api/auth/login", {
      method: "POST",
      body: { identifier: "kojo@test.dev", password: STRONG_PASSWORD },
    });
    expect(pendingLogin.status).toBe(403);
    expect(pendingLogin.body.error.code).toBe("ACCOUNT_PENDING_VERIFICATION");

    await createUser("STUDENT", "LOG");
    const wrong = await call("/api/auth/login", { method: "POST", body: { identifier: "log@test.dev", password: "WrongPassword1!" } });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(wrong.body.error.message).toBe("Invalid credentials. Check your student ID or email and password, then try again.");

    const unknown = await call("/api/auth/login", { method: "POST", body: { identifier: "nobody@test.dev", password: "WrongPassword1!" } });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
  });

  it("allows login with a student ID and locks the account after repeated failures", async () => {
    const student = await createUser("STUDENT", "IDL");
    const byStudentId = await call("/api/auth/login", { method: "POST", body: { identifier: student.studentId, password: PASSWORD } });
    expect(byStudentId.status).toBe(200);
    expect(byStudentId.cookie).toContain("classpoint_session=");

    for (let attempt = 0; attempt < 5; attempt++) {
      await call("/api/auth/login", { method: "POST", body: { identifier: "idl@test.dev", password: "Nope#12345" } });
    }
    const locked = await call("/api/auth/login", { method: "POST", body: { identifier: "idl@test.dev", password: PASSWORD } });
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe("ACCOUNT_LOCKED");
    const record = await prisma.user.findUniqueOrThrow({ where: { id: student.id } });
    expect(record.accountStatus).toBe("LOCKED");
    expect(record.failedLoginAttempts).toBeGreaterThanOrEqual(5);
  });

  it("supports TOTP multi-factor authentication for staff accounts", async () => {
    const admin = await createUser("UNIVERSITY_ADMIN", "MFA");
    const firstLogin = await call("/api/auth/login", { method: "POST", body: { identifier: admin.email, password: PASSWORD } });
    expect(firstLogin.status).toBe(200);
    const setup = await call("/api/auth/mfa/setup", { method: "POST", cookie: firstLogin.cookie });
    expect(setup.status).toBe(200);
    const secret = setup.body.data.secret as string;
    expect(setup.body.data.otpauthUrl).toContain("otpauth://totp/");
    const enable = await call("/api/auth/mfa/enable", { method: "POST", cookie: firstLogin.cookie, body: { code: totpCode(secret) } });
    expect(enable.status).toBe(200);
    expect(enable.body.data.mfaEnabled).toBe(true);

    await call("/api/auth/logout", { method: "POST", cookie: firstLogin.cookie });
    const secondLogin = await call("/api/auth/login", { method: "POST", body: { identifier: admin.email, password: PASSWORD } });
    expect(secondLogin.status).toBe(200);
    expect(secondLogin.body.data.mfaRequired).toBe(true);
    expect(secondLogin.cookie).toBe("");
    const challengeToken = secondLogin.body.data.challengeToken as string;

    const badMfa = await call("/api/auth/login/mfa", { method: "POST", body: { challengeToken, code: "000000" } });
    expect(badMfa.status).toBe(401);
    const goodMfa = await call("/api/auth/login/mfa", { method: "POST", body: { challengeToken, code: totpCode(secret) } });
    expect(goodMfa.status).toBe(200);
    expect(goodMfa.body.data.mfaEnabled).toBe(true);
    expect(goodMfa.cookie).toContain("classpoint_session=");
  });

  it("resets a password with a single-use link and revokes existing sessions", async () => {
    const student = await createUser("STUDENT", "RST");
    const cookie = await login("rst@test.dev");
    expect((await call("/api/auth/me", { cookie })).status).toBe(200);

    const forgot = await call("/api/auth/forgot-password", { method: "POST", body: { identifier: "rst@test.dev" } });
    expect(forgot.status).toBe(200);
    const devToken = forgot.body.data.devToken as string;
    expect(devToken).toBeTruthy();

    const newPassword = "N3w#SecurePass!26";
    const reset = await call("/api/auth/reset-password", { method: "POST", body: { token: devToken, password: newPassword } });
    expect(reset.status).toBe(200);

    expect((await call("/api/auth/me", { cookie })).status).toBe(401);
    const oldLogin = await call("/api/auth/login", { method: "POST", body: { identifier: student.email, password: PASSWORD } });
    expect(oldLogin.status).toBe(401);
    const newLogin = await call("/api/auth/login", { method: "POST", body: { identifier: student.email, password: newPassword } });
    expect(newLogin.status).toBe(200);

    const reuse = await call("/api/auth/reset-password", { method: "POST", body: { token: devToken, password: "An0ther#Secure!26" } });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error.code).toBe("INVALID_RESET_TOKEN");
  });

  it("does not reveal whether an account exists during password recovery", async () => {
    await createUser("STUDENT", "REC");
    const existing = await call("/api/auth/forgot-password", { method: "POST", body: { identifier: "rec@test.dev" } });
    const missing = await call("/api/auth/forgot-password", { method: "POST", body: { identifier: "missing@test.dev" } });
    expect(existing.status).toBe(200);
    expect(missing.status).toBe(200);
    expect(existing.body.data.message).toBe(missing.body.data.message);
  });

  it("revokes sessions on logout and prevents users from changing their own role", async () => {
    const admin = await createUser("UNIVERSITY_ADMIN", "ROL");
    const cookie = await login("rol@test.dev");
    const selfRole = await call(`/api/users/${admin.id}/role`, { method: "PUT", cookie, body: { role: "STUDENT" } });
    expect(selfRole.status).toBe(400);
    expect(selfRole.body.error.code).toBe("SELF_ROLE_CHANGE");

    const logout = await call("/api/auth/logout", { method: "POST", cookie });
    expect(logout.status).toBe(200);
    expect((await call("/api/auth/me", { cookie })).status).toBe(401);
    const session = await prisma.authSession.findFirst({ where: { userId: admin.id } });
    expect(session?.revokedAt).not.toBeNull();
    expect(session?.revokedReason).toBe("LOGOUT");
  });

  it("prevents a student from activating attendance", async () => {
    const base = await seedBase();
    const cookie = await login("stu@test.dev");
    const response = await call("/api/attendance-sessions/activate", {
      method: "POST",
      cookie,
      body: {
        courseId: base.course.id,
        scheduleId: base.schedule.id,
        classroomId: base.classroom.id,
        latitude: 5.6037,
        longitude: -0.187,
        gpsAccuracy: 10,
        durationMinutes: 180,
      },
    });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("FORBIDDEN");
  });

  it("prevents a representative from administering an unassigned course", async () => {
    await seedBase();
    const otherCourse = await prisma.course.create({
      data: {
        courseCode: "NET301",
        courseTitle: "Networks",
        departmentId: (await prisma.department.findFirstOrThrow()).id,
      },
    });
    const cookie = await login("rep@test.dev");
    const response = await call("/api/schedules", {
      method: "POST",
      cookie,
      body: {
        courseId: otherCourse.id,
        dayOfWeek: 2,
        startTime: "10:00",
        endTime: "12:00",
        classroomId: (await prisma.classroom.findFirstOrThrow()).id,
        effectiveStartDate: "2026-01-01",
        effectiveEndDate: "2026-12-31",
      },
    });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("COURSE_FORBIDDEN");
  });
});
