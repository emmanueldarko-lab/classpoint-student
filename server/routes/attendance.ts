import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { requireRole, requireUser, isAdminRole } from "../auth.js";
import { assertCourseAdmin, accessibleCourseIds } from "../rbac.js";
import { audit } from "../audit.js";
import { assertAccuracy, assertCoordinatePair, getEffectiveGeofenceRadius, getGpsAccuracyThreshold, haversineMetres } from "../geo.js";
import { notify, notifyCourseAdmins } from "../notifications.js";
import { finaliseSession } from "../finalise.js";
import { enforceRateLimit } from "../rate-limit.js";
import { formatDateOnly } from "../timetable.js";
import { ApiError, ok } from "../responses.js";
import { parse, readJson, schemas } from "../validation.js";
import { query } from "../request.js";
import { consumeFaceVerificationToken, requireFaceVerificationToken } from "../security/biometric-service.js";
import { getSettingBool } from "../security/settings.js";
import {
  ATTENDANCE_STATUS,
  COUNTED_STATUSES,
  MESSAGES,
  RATE_LIMITS,
  SESSION_STATUS,
} from "../../shared/constants.js";

function idAt(path: string, index: number) {
  return path.split("/").filter(Boolean)[index] || "";
}

function dateRange(request: Request) {
  const q = query(request);
  const to = q.get("to") || formatDateOnly(new Date());
  const from = q.get("from") || formatDateOnly(new Date(Date.now() - 90 * 24 * 60 * 60 * 1000));
  return { from, to };
}

async function countLectures(userId: string, from: string, to: string) {
  const start = new Date(`${from}T00:00:00.000Z`).getTime();
  const end = new Date(`${to}T00:00:00.000Z`).getTime();
  const days = Math.min(180, Math.max(0, Math.round((end - start) / 86_400_000) + 1));
  if (!days) return { scheduled: 0, cancelled: 0 };

  // One bulk query for enrolments, schedules and exceptions instead of one
  // query per course per day. This keeps the student summary fast even when
  // the default 90-day range is used over a networked Postgres connection.
  const enrolments = await prisma.courseEnrolment.findMany({
    where: { studentId: userId, enrolmentStatus: "ACTIVE" },
    select: { courseId: true },
  });
  const courseIds = enrolments.map((e) => e.courseId);
  if (!courseIds.length) return { scheduled: 0, cancelled: 0 };

  const startDate = new Date(`${from}T00:00:00.000Z`);
  const endDate = new Date(`${to}T00:00:00.000Z`);
  const schedules = await prisma.lectureSchedule.findMany({
    where: {
      courseId: { in: courseIds },
      status: "ACTIVE",
      effectiveStartDate: { lte: endDate },
      effectiveEndDate: { gte: startDate },
    },
  });
  if (!schedules.length) return { scheduled: 0, cancelled: 0 };

  const exceptions = await prisma.scheduleException.findMany({
    where: {
      scheduleId: { in: schedules.map((s) => s.id) },
      exceptionDate: { gte: startDate, lte: endDate },
    },
  });
  const exceptionMap = new Map(
    exceptions.map((e) => [`${e.scheduleId}:${formatDateOnly(e.exceptionDate)}`, e]),
  );

  let scheduled = 0;
  let cancelled = 0;
  for (let i = 0; i < days; i++) {
    const date = new Date(start + i * 86_400_000);
    const day = formatDateOnly(date);
    const dayOfWeek = date.getUTCDay();
    for (const s of schedules) {
      if (s.dayOfWeek !== dayOfWeek) continue;
      if (s.effectiveStartDate > date || s.effectiveEndDate < date) continue;
      scheduled += 1;
      if (exceptionMap.get(`${s.id}:${day}`)?.exceptionType === "CANCELLED") cancelled += 1;
    }
  }
  return { scheduled, cancelled };
}

export async function handleAttendanceRoutes(request: Request, path: string, method: string) {
  if (path === "/api/attendance/mark" && method === "POST") {
    const user = await requireRole(request, "STUDENT");
    const body = parse(schemas.markAttendance, await readJson(request));
    await enforceRateLimit("mark", user.id, RATE_LIMITS.mark.limit, RATE_LIMITS.mark.windowMs);
    assertCoordinatePair(body.latitude, body.longitude);

    const session = await prisma.attendanceSession.findUnique({
      where: { id: body.sessionId },
      include: { course: true },
    });
    if (!session) throw new ApiError(404, "Attendance session not found.", "NOT_FOUND");
    if (session.status !== SESSION_STATUS.ACTIVE || session.closedAt) {
      throw new ApiError(409, MESSAGES.expired, "SESSION_CLOSED");
    }
    if (session.expiryTime <= new Date()) {
      await finaliseSession(session.id);
      throw new ApiError(409, MESSAGES.expired, "SESSION_EXPIRED");
    }

    const existing = await prisma.attendanceRecord.findUnique({
      where: { sessionId_studentId: { sessionId: session.id, studentId: user.id } },
    });
    if (existing) throw new ApiError(409, MESSAGES.duplicate, "DUPLICATE_ATTENDANCE");

    const enrolment = await prisma.courseEnrolment.findFirst({
      where: { studentId: user.id, courseId: session.courseId, enrolmentStatus: "ACTIVE" },
    });
    if (!enrolment) throw new ApiError(403, MESSAGES.notEnrolled, "NOT_ENROLLED");

    // Face identity verification is mandatory before GPS is even considered:
    // the student must present a live face matching the one enrolled on this
    // account, proven by a short-lived single-use token bound to this session.
    const biometricRequired = await getSettingBool("biometric_required", true);
    let faceToken: Awaited<ReturnType<typeof requireFaceVerificationToken>> | null = null;
    if (biometricRequired) {
      if (!body.faceVerificationToken) {
        throw new ApiError(403, "Verify your face before marking attendance. Press MARK ATTENDANCE and complete the face check.", "FACE_VERIFICATION_REQUIRED");
      }
      faceToken = await requireFaceVerificationToken({
        userId: user.id,
        sessionId: session.id,
        token: body.faceVerificationToken,
      });
    }

    const threshold = await getGpsAccuracyThreshold();
    if (!assertAccuracy(body.accuracy, threshold)) {
      throw new ApiError(
        422,
        `Your location reading has an accuracy of ${body.accuracy.toFixed(1)} m, but the maximum allowed is ${threshold.toFixed(1)} m. ${MESSAGES.inaccurate}`,
        "GPS_ACCURACY_LOW",
      );
    }

    const distance = haversineMetres(
      body.latitude,
      body.longitude,
      session.latitude,
      session.longitude,
    );
    const effectiveRadius = await getEffectiveGeofenceRadius(session.geofenceRadius, body.accuracy);
    if (distance > effectiveRadius) {
      await audit(user.id, "ATTENDANCE_SUSPICIOUS_OUTSIDE", "attendance_session", session.id, {
        distance: Math.round(distance),
        radius: session.geofenceRadius,
        effectiveRadius: Math.round(effectiveRadius),
        accuracy: body.accuracy,
        studentLatitude: body.latitude,
        studentLongitude: body.longitude,
        referenceLatitude: session.latitude,
        referenceLongitude: session.longitude,
      });
      await notifyCourseAdmins(
        session.courseId,
        "Suspicious attendance attempt",
        `${user.studentId ?? user.fullName} attempted attendance ${Math.round(distance)}m outside the classroom zone.`,
        "WARNING",
        session.id,
      );
      throw new ApiError(
        403,
        `You are about ${Math.round(distance).toLocaleString()} m from the classroom reference point. Allowed radius is ${session.geofenceRadius} m${effectiveRadius !== session.geofenceRadius ? ` (+ ${Math.round(body.accuracy)} m GPS accuracy tolerance = ${Math.round(effectiveRadius)} m)` : ""}. Move closer and try again, or ask your representative to update the classroom coordinates / use your live location when starting attendance.`,
        "OUTSIDE_GEOFENCE",
        { distance: Math.round(distance), radius: session.geofenceRadius, effectiveRadius: Math.round(effectiveRadius), accuracy: body.accuracy },
      );
    }

    const fresh = await prisma.attendanceSession.findUnique({ where: { id: session.id } });
    if (!fresh || fresh.expiryTime <= new Date() || fresh.status !== SESSION_STATUS.ACTIVE) {
      await finaliseSession(session.id);
      throw new ApiError(409, MESSAGES.expired, "SESSION_EXPIRED");
    }

    if (faceToken) await consumeFaceVerificationToken(faceToken.id);

    let record;
    try {
      record = await prisma.attendanceRecord.create({
        data: {
          sessionId: session.id,
          courseId: session.courseId,
          studentId: user.id,
          attendanceDate: session.sessionDate,
          status: ATTENDANCE_STATUS.PRESENT,
          markedAt: new Date(),
          verificationDistance: distance,
          reportedGpsAccuracy: body.accuracy,
          verificationResult: faceToken ? "FACE_AND_GEOFENCE" : "INSIDE_GEOFENCE",
          faceMatchDistance: faceToken?.similarity != null ? Math.round((1 - faceToken.similarity) * 1000) / 1000 : null,
          faceVerifiedAt: faceToken ? faceToken.createdAt : null,
          livenessStatus: faceToken?.livenessStatus ?? null,
          source: faceToken ? "STUDENT_FACE_GPS" : "STUDENT_GPS",
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ApiError(409, MESSAGES.duplicate, "DUPLICATE_ATTENDANCE");
      }
      throw error;
    }

    const presentCount = await prisma.attendanceRecord.count({
      where: { sessionId: session.id, status: ATTENDANCE_STATUS.PRESENT },
    });
    await prisma.attendanceLiveCount.upsert({
      where: { sessionId: session.id },
      create: { sessionId: session.id, presentCount },
      update: { presentCount },
    });

    await audit(user.id, "ATTENDANCE_MARKED", "attendance_record", record.id, {
      distance: Math.round(distance),
      accuracy: body.accuracy,
      faceVerified: Boolean(faceToken),
      faceSimilarity: faceToken?.similarity ?? null,
      livenessStatus: faceToken?.livenessStatus ?? null,
    });
    await notify(user.id, "Attendance recorded", MESSAGES.inside, "SUCCESS", record.id);
    return ok({
      record,
      message: `${MESSAGES.success} ${MESSAGES.inside}`,
      course: session.course.courseCode,
      date: formatDateOnly(session.sessionDate),
      timeMarked: record.markedAt?.toISOString(),
      status: record.status,
    }, 201);
  }

  if (path === "/api/attendance/my-records" && method === "GET") {
    const user = await requireRole(request, "STUDENT");
    const { from, to } = dateRange(request);
    const courseId = query(request).get("courseId");
    const records = await prisma.attendanceRecord.findMany({
      where: {
        studentId: user.id,
        attendanceDate: {
          gte: new Date(`${from}T00:00:00.000Z`),
          lte: new Date(`${to}T23:59:59.999Z`),
        },
        ...(courseId ? { courseId } : {}),
      },
      include: {
        course: { select: { id: true, courseCode: true, courseTitle: true } },
        session: { select: { id: true, startTime: true, expiryTime: true, status: true } },
      },
      orderBy: { attendanceDate: "desc" },
    });
    return ok(records);
  }

  if (path === "/api/attendance/my-summary" && method === "GET") {
    const user = await requireRole(request, "STUDENT");
    const { from, to } = dateRange(request);
    const records = await prisma.attendanceRecord.findMany({
      where: {
        studentId: user.id,
        attendanceDate: {
          gte: new Date(`${from}T00:00:00.000Z`),
          lte: new Date(`${to}T23:59:59.999Z`),
        },
      },
      select: { status: true },
    });
    const present = records.filter((r) => r.status === ATTENDANCE_STATUS.PRESENT).length;
    const absent = records.filter((r) => r.status === ATTENDANCE_STATUS.ABSENT).length;
    const excused = records.filter((r) => r.status === ATTENDANCE_STATUS.EXCUSED).length;
    const cancelled = records.filter((r) => r.status === ATTENDANCE_STATUS.CANCELLED).length;
    const counted = present + absent;
    const scheduled = await countLectures(user.id, from, to);
    return ok({
      totalScheduled: Math.max(scheduled.scheduled, records.length),
      totalCounted: counted,
      present,
      absent,
      excused,
      cancelled,
      percentage: counted ? Number(((present / counted) * 100).toFixed(1)) : 0,
    });
  }

  if (path.startsWith("/api/attendance/course/") && method === "GET") {
    const user = await requireUser(request);
    const courseId = idAt(path, 3);
    if (!isAdminRole(user.role)) await assertCourseAdmin(user, courseId);
    const { from, to } = dateRange(request);
    const q = query(request);
    const status = q.get("status");
    const studentId = q.get("studentId");
    const records = await prisma.attendanceRecord.findMany({
      where: {
        courseId,
        attendanceDate: {
          gte: new Date(`${from}T00:00:00.000Z`),
          lte: new Date(`${to}T23:59:59.999Z`),
        },
        ...(status ? { status } : {}),
        ...(studentId ? { studentId } : {}),
      },
      include: {
        student: { select: { id: true, fullName: true, studentId: true, email: true } },
        session: { select: { id: true, startTime: true, expiryTime: true } },
      },
      orderBy: [{ attendanceDate: "desc" }, { student: { fullName: "asc" } }],
    });
    return ok(records);
  }

  return null;
}
