import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../server/db.js";
import { call, createAttendanceSession, createUser, issueFaceToken, login, resetDb, seedBase } from "./helpers.js";

describe("GPS attendance verification (after face identity verification)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("records attendance when the student is inside the geofence with a valid face token", async () => {
    const base = await seedBase();
    const session = await createAttendanceSession(base);
    const cookie = await login("stu@test.dev");
    const faceVerificationToken = await issueFaceToken(base.student.id, session.id);
    const response = await call("/api/attendance/mark", {
      method: "POST",
      cookie,
      body: { sessionId: session.id, latitude: 5.6037, longitude: -0.187, accuracy: 10, faceVerificationToken },
    });
    expect(response.status).toBe(201);
    expect(response.body.data.status).toBe("PRESENT");
    expect(response.body.data.message).toContain("ATTENDANCE SUCCESSFULLY RECORDED");
    expect(response.body.data.message).toContain("within the classroom attendance zone");

    const record = await prisma.attendanceRecord.findUniqueOrThrow({
      where: { sessionId_studentId: { sessionId: session.id, studentId: base.student.id } },
    });
    expect(record.verificationDistance).toBeLessThanOrEqual(session.geofenceRadius);
    expect(record.verificationResult).toBe("FACE_AND_GEOFENCE");
    expect(record.faceMatchDistance).not.toBeNull();
    expect(record.faceVerifiedAt).not.toBeNull();
    expect(record.livenessStatus).toBe("PASSED");
    expect(record.source).toBe("STUDENT_FACE_GPS");
    const live = await prisma.attendanceLiveCount.findUniqueOrThrow({ where: { sessionId: session.id } });
    expect(live.presentCount).toBe(1);

    const token = await prisma.faceVerificationToken.findFirstOrThrow({ where: { userId: base.student.id, sessionId: session.id } });
    expect(token.usedAt).not.toBeNull();
  });

  it("rejects a student outside the boundary and logs the attempt", async () => {
    const base = await seedBase();
    const session = await createAttendanceSession(base);
    const cookie = await login("stu@test.dev");
    const faceVerificationToken = await issueFaceToken(base.student.id, session.id);
    const response = await call("/api/attendance/mark", {
      method: "POST",
      cookie,
      body: { sessionId: session.id, latitude: 5.61, longitude: -0.187, accuracy: 10, faceVerificationToken },
    });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("OUTSIDE_GEOFENCE");
    expect(response.body.error.message).toContain("from the classroom reference point");
    expect(response.body.error.details.distance).toBeGreaterThan(0);
    expect(response.body.error.details.radius).toBe(session.geofenceRadius);
    const audit = await prisma.auditLog.findFirst({ where: { action: "ATTENDANCE_SUSPICIOUS_OUTSIDE" } });
    expect(audit).not.toBeNull();
    // The face token is not consumed when the geofence check fails.
    const token = await prisma.faceVerificationToken.findFirstOrThrow({ where: { userId: base.student.id, sessionId: session.id } });
    expect(token.usedAt).toBeNull();
  });

  it("rejects unreliable GPS accuracy", async () => {
    const base = await seedBase();
    const session = await createAttendanceSession(base);
    const cookie = await login("stu@test.dev");
    const faceVerificationToken = await issueFaceToken(base.student.id, session.id);
    const response = await call("/api/attendance/mark", {
      method: "POST",
      cookie,
      body: { sessionId: session.id, latitude: 5.6037, longitude: -0.187, accuracy: 50, faceVerificationToken },
    });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("GPS_ACCURACY_LOW");
    expect(response.body.error.message).toContain("could not be verified accurately");
  });

  it("rejects attendance after the server-side expiry", async () => {
    const base = await seedBase();
    const session = await createAttendanceSession(base, { expiryHours: -1 });
    const cookie = await login("stu@test.dev");
    const response = await call("/api/attendance/mark", {
      method: "POST",
      cookie,
      body: { sessionId: session.id, latitude: 5.6037, longitude: -0.187, accuracy: 10 },
    });
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain("session has closed");
    // Finalisation immediately records the missing student as absent; no PRESENT record is created.
    const record = await prisma.attendanceRecord.findUniqueOrThrow({
      where: { sessionId_studentId: { sessionId: session.id, studentId: base.student.id } },
    });
    expect(record.status).toBe("ABSENT");
  });

  it("prevents duplicate attendance submissions", async () => {
    const base = await seedBase();
    const session = await createAttendanceSession(base);
    const cookie = await login("stu@test.dev");
    const faceVerificationToken = await issueFaceToken(base.student.id, session.id);
    const payload = { sessionId: session.id, latitude: 5.6037, longitude: -0.187, accuracy: 10, faceVerificationToken };
    expect((await call("/api/attendance/mark", { method: "POST", cookie, body: payload })).status).toBe(201);
    const duplicate = await call("/api/attendance/mark", { method: "POST", cookie, body: payload });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("DUPLICATE_ATTENDANCE");
  });

  it("rejects a student who is not enrolled in the course", async () => {
    const base = await seedBase();
    const session = await createAttendanceSession(base);
    await createUser("STUDENT", "OUT");
    const cookie = await login("out@test.dev");
    const response = await call("/api/attendance/mark", {
      method: "POST",
      cookie,
      body: { sessionId: session.id, latitude: 5.6037, longitude: -0.187, accuracy: 10 },
    });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("NOT_ENROLLED");
  });
});
