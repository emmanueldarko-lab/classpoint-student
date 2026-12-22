import bcrypt from "bcryptjs";
import { prisma } from "../server/db.js";
import { handleRequest } from "../server/app.js";
import { hashToken, newToken } from "../server/auth.js";
import { encryptBiometric } from "../server/security/crypto.js";
import type { FaceAction, FaceEvidence, FaceSample } from "../shared/biometric.js";

export const TEST_DATE = "2026-12-21"; // Monday
export const PASSWORD = "Student@123";
export const STRONG_PASSWORD = "K3lvin@Wave#2026";

export async function resetDb() {
  await prisma.faceVerificationToken.deleteMany();
  await prisma.biometricChallenge.deleteMany();
  await prisma.biometricVerificationLog.deleteMany();
  await prisma.biometricEnrolmentRequest.deleteMany();
  await prisma.biometricProfile.deleteMany();
  await prisma.authenticationLog.deleteMany();
  await prisma.emailVerificationCode.deleteMany();
  await prisma.mfaChallenge.deleteMany();
  await prisma.studentRegistryEntry.deleteMany();
  await prisma.attendanceRecord.deleteMany();
  await prisma.attendanceLiveCount.deleteMany();
  await prisma.attendanceSession.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.attendanceCorrectionRequest.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.authSession.deleteMany();
  await prisma.passwordResetToken.deleteMany();
  await prisma.rateLimit.deleteMany();
  await prisma.scheduleException.deleteMany();
  await prisma.lectureSchedule.deleteMany();
  await prisma.courseEnrolment.deleteMany();
  await prisma.courseAdministrator.deleteMany();
  await prisma.course.deleteMany();
  await prisma.semester.deleteMany();
  await prisma.classroom.deleteMany();
  await prisma.department.deleteMany();
  await prisma.user.deleteMany();
  await prisma.systemSetting.deleteMany();
}

export async function call(
  path: string,
  options: { method?: string; body?: unknown; cookie?: string; origin?: string } = {},
) {
  const headers: Record<string, string> = { "x-forwarded-for": "127.0.0.1" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.cookie) headers.cookie = options.cookie;
  if (options.origin) headers.origin = options.origin;
  const request = new Request(`http://localhost${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const response = await handleRequest(request);
  const payload = await response.json().catch(() => null);
  const setCookies =
    (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ||
    (response.headers.get("set-cookie") ? [response.headers.get("set-cookie")!] : []);
  return {
    status: response.status,
    body: payload,
    cookie: setCookies.map((c) => c.split(";")[0]).join("; "),
  };
}

export async function createUser(role: string, suffix: string) {
  return prisma.user.create({
    data: {
      fullName: `Test ${role} ${suffix}`,
      studentId: `${suffix}001`,
      email: `${suffix.toLowerCase()}@test.dev`,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
      role,
      emailVerifiedAt: new Date(),
      ...(role === "STUDENT" ? { biometricConsentAt: new Date() } : {}),
    },
  });
}

export async function login(email: string, password = PASSWORD) {
  const response = await call("/api/auth/login", { method: "POST", body: { identifier: email, password } });
  if (response.status !== 200) throw new Error(`Login failed: ${JSON.stringify(response.body)}`);
  return response.cookie;
}

// ---------------------------------------------------------------------------
// Synthetic face descriptors and liveness evidence for automated tests.
// Descriptors are deterministic vectors; independent seeds are ~0.9 apart
// (different people), the same seed is distance 0 (same person).
// ---------------------------------------------------------------------------

export function makeDescriptor(seed: number, scale = 0.1): number[] {
  const out: number[] = [];
  for (let i = 0; i < 128; i++) {
    const x = Math.sin((seed + 1) * 12.9898 + (i + 1) * 78.233) * 43758.5453;
    const frac = x - Math.floor(x);
    out.push(Number(((frac * 2 - 1) * scale).toFixed(6)));
  }
  return out;
}

export function blendDescriptor(a: number[], b: number[], t: number): number[] {
  return a.map((value, index) => Number((value * (1 - t) + b[index] * t).toFixed(6)));
}

export type EvidenceVariant = "VALID" | "NO_MOTION" | "NO_BLINK" | "NO_TURN" | "BAD_FRAMING" | "OUT_OF_ORDER" | "INCONSISTENT";

export function buildEvidence(options: {
  actions: FaceAction[];
  descriptor: number[];
  variant?: EvidenceVariant;
  durationMs?: number;
}): FaceEvidence {
  const { actions, descriptor, variant = "VALID", durationMs = 6000 } = options;
  const tag = Math.random().toString(36).slice(2, 8);
  let counter = 0;
  const samples: FaceSample[] = [];
  let blinkSeries: number[] = [];
  let yawSeries: number[] = [];

  const add = (action: FaceAction, overrides: Partial<FaceSample> = {}) => {
    samples.push({
      action,
      descriptor: [...descriptor],
      yaw: 0.02,
      pitch: 0.02,
      eyeOpen: 0.95,
      faceWidth: 0.42,
      centerX: 0.5,
      centerY: 0.48,
      brightness: 130,
      sharpness: 120,
      frameHash: `${tag}${String(counter).padStart(2, "0")}abcd`,
      t: counter * 150,
      ...overrides,
    });
    counter += 1;
  };

  for (const action of actions) {
    if (action === "BLINK_TWICE") {
      blinkSeries = [0.92, 0.96, 0.2, 0.12, 0.94, 0.97, 0.18, 0.1, 0.93, 0.96, 0.92, 0.95];
      add(action, { eyeOpen: 0.95 });
      add(action, { eyeOpen: 0.15 });
      add(action, { eyeOpen: 0.95 });
    } else if (action === "BLINK_ONCE") {
      blinkSeries = [0.92, 0.95, 0.2, 0.12, 0.94, 0.96, 0.93, 0.95];
      add(action, { eyeOpen: 0.95 });
      add(action, { eyeOpen: 0.15 });
    } else if (action === "TURN_RIGHT") {
      yawSeries = [0.02, 0.04, 0.1, 0.2, 0.3, 0.34, 0.3, 0.2, 0.1, 0.03, 0.02];
      add(action, { yaw: 0.2 });
      add(action, { yaw: 0.3 });
    } else if (action === "LOOK_STRAIGHT") {
      for (let i = 0; i < 4; i++) add(action, { yaw: 0.01, pitch: 0.02, eyeOpen: 0.95 });
    }
  }

  if (variant === "NO_MOTION") {
    samples.forEach((sample) => { sample.frameHash = "staticframe01"; });
  } else if (variant === "NO_BLINK") {
    blinkSeries = new Array(14).fill(0.95);
  } else if (variant === "NO_TURN") {
    yawSeries = new Array(12).fill(0.02);
  } else if (variant === "BAD_FRAMING") {
    samples.forEach((sample) => { sample.faceWidth = 0.08; sample.centerX = 0.12; sample.centerY = 0.15; });
  } else if (variant === "OUT_OF_ORDER") {
    samples.reverse();
  } else if (variant === "INCONSISTENT") {
    // The straight-looking samples come from a different face than the rest.
    const other = makeDescriptor(999);
    samples.forEach((sample) => { if (sample.action === "LOOK_STRAIGHT") sample.descriptor = other; });
  }

  return { samples, blinkSeries, yawSeries, durationMs };
}

export async function addRegistryEntry(studentId: string, fullName: string, extra: { email?: string; programme?: string; level?: string } = {}) {
  return prisma.studentRegistryEntry.create({
    data: {
      studentId,
      fullName,
      email: extra.email ?? null,
      programme: extra.programme ?? "Computer Science",
      level: extra.level ?? "300",
      status: "ACTIVE",
    },
  });
}

export function registrationPayload(studentId: string, fullName: string, email: string, overrides: Record<string, unknown> = {}) {
  return {
    fullName,
    studentId,
    email,
    phone: "0244000000",
    password: STRONG_PASSWORD,
    confirmPassword: STRONG_PASSWORD,
    programme: "Computer Science",
    level: "300",
    academicYear: "2025/2026",
    consent: true,
    ...overrides,
  };
}

export interface RegisteredStudent {
  start: Awaited<ReturnType<typeof call>>;
  verify: Awaited<ReturnType<typeof call>>;
  challenge: Awaited<ReturnType<typeof call>>;
  enrol: Awaited<ReturnType<typeof call>>;
  cookie: string;
  userId: string;
  descriptor: number[];
}

/**
 * Drives the full multi-stage registration through the public API:
 * details -> email code -> server challenge -> face enrolment -> session.
 */
export async function registerStudentViaApi(options: {
  studentId: string;
  fullName: string;
  email: string;
  seed?: number;
  descriptor?: number[];
  registry?: boolean;
  evidenceVariant?: EvidenceVariant;
  password?: string;
}): Promise<RegisteredStudent> {
  const { studentId, fullName, email, seed = 1, registry = true, evidenceVariant = "VALID" } = options;
  const descriptor = options.descriptor ?? makeDescriptor(seed);
  if (registry) await addRegistryEntry(studentId, fullName, { email });

  const start = await call("/api/auth/register/start", {
    method: "POST",
    body: registrationPayload(studentId, fullName, email, options.password ? { password: options.password, confirmPassword: options.password } : {}),
  });
  if (start.status !== 201) throw new Error(`register/start failed: ${start.status} ${JSON.stringify(start.body)}`);
  const registrationToken = start.body.data.registrationToken as string;
  const code = start.body.data.devCode as string | undefined;
  if (!code) throw new Error("Expected a development verification code in test mode");

  const verify = await call("/api/auth/register/verify-email", {
    method: "POST",
    body: { registrationToken, code },
  });
  if (verify.status !== 200) throw new Error(`verify-email failed: ${verify.status} ${JSON.stringify(verify.body)}`);

  const challenge = await call("/api/biometric/challenge", {
    method: "POST",
    body: { purpose: "ENROLMENT", registrationToken },
  });
  if (challenge.status !== 200) throw new Error(`challenge failed: ${challenge.status} ${JSON.stringify(challenge.body)}`);

  const actions = challenge.body.data.actions as FaceAction[];
  const enrol = await call("/api/biometric/enrol", {
    method: "POST",
    body: {
      registrationToken,
      challengeId: challenge.body.data.challengeId,
      consent: true,
      ...buildEvidence({ actions, descriptor, variant: evidenceVariant }),
    },
  });
  const userId = enrol.body?.data?.user?.id as string | undefined;
  return { start, verify, challenge, enrol, cookie: enrol.cookie, userId: userId || "", descriptor };
}

/** Creates an ACTIVE student with an encrypted face template already enrolled. */
export async function createEnrolledStudent(suffix: string, seed = 1) {
  const student = await createUser("STUDENT", suffix);
  const descriptor = makeDescriptor(seed);
  await prisma.biometricProfile.create({
    data: {
      userId: student.id,
      provider: "LOCAL",
      providerIdentityReference: `local:${student.id}`,
      encryptedBiometricTemplate: encryptBiometric({ version: 1, descriptors: [descriptor], createdAt: new Date().toISOString() }),
      enrolmentStatus: "ACTIVE",
      qualityScore: 0.9,
      livenessScore: 0.9,
      descriptorCount: 1,
      enrolledAt: new Date(),
    },
  });
  return { student, descriptor };
}

/** Mints a valid single-use face verification token for attendance tests. */
export async function issueFaceToken(userId: string, sessionId: string) {
  const token = newToken(32);
  await prisma.faceVerificationToken.create({
    data: {
      tokenHash: hashToken(token),
      userId,
      sessionId,
      similarity: 0.92,
      livenessStatus: "PASSED",
      expiresAt: new Date(Date.now() + 120000),
    },
  });
  return token;
}

/** Runs the attendance face verification flow and returns the issued token. */
export async function verifyFaceViaApi(options: {
  cookie: string;
  sessionId: string;
  descriptor: number[];
  variant?: EvidenceVariant;
}) {
  const challenge = await call("/api/biometric/challenge", {
    method: "POST",
    cookie: options.cookie,
    body: { purpose: "ATTENDANCE", sessionId: options.sessionId },
  });
  if (challenge.status !== 200) throw new Error(`attendance challenge failed: ${challenge.status} ${JSON.stringify(challenge.body)}`);
  const actions = challenge.body.data.actions as FaceAction[];
  const verify = await call("/api/biometric/verify", {
    method: "POST",
    cookie: options.cookie,
    body: {
      challengeId: challenge.body.data.challengeId,
      sessionId: options.sessionId,
      ...buildEvidence({ actions, descriptor: options.descriptor, variant: options.variant || "VALID", durationMs: 4000 }),
    },
  });
  return { challenge, verify };
}

export async function seedBase() {
  const department = await prisma.department.create({ data: { name: "Computer Science", code: "CSC" } });
  const semester = await prisma.semester.create({
    data: {
      name: "Semester 1",
      academicYear: "2025/2026",
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      endDate: new Date("2026-12-31T00:00:00.000Z"),
      status: "ACTIVE",
    },
  });
  const classroom = await prisma.classroom.create({
    data: { name: "Hall A", building: "Main", latitude: 5.6037, longitude: -0.187, geofenceRadius: 5.15 },
  });
  const course = await prisma.course.create({
    data: {
      courseCode: "WAD301",
      courseTitle: "Web Application Development",
      departmentId: department.id,
      semesterId: semester.id,
      creditHours: 3,
    },
  });
  const representative = await createUser("COURSE_REPRESENTATIVE", "REP");
  const { student, descriptor } = await createEnrolledStudent("STU", 11);
  await prisma.courseAdministrator.create({ data: { userId: representative.id, courseId: course.id } });
  await prisma.courseEnrolment.create({ data: { studentId: student.id, courseId: course.id, semesterId: semester.id } });
  const schedule = await prisma.lectureSchedule.create({
    data: {
      courseId: course.id,
      dayOfWeek: 1,
      startTime: "09:00",
      endTime: "11:00",
      classroomId: classroom.id,
      effectiveStartDate: new Date("2026-01-01T00:00:00.000Z"),
      effectiveEndDate: new Date("2026-12-31T00:00:00.000Z"),
    },
  });
  return { department, semester, classroom, course, representative, student, descriptor, schedule };
}

export async function createAttendanceSession(
  base: Awaited<ReturnType<typeof seedBase>>,
  options: { expiryHours?: number; status?: string } = {},
) {
  const now = new Date();
  const session = await prisma.attendanceSession.create({
    data: {
      courseId: base.course.id,
      scheduleId: base.schedule.id,
      activatedBy: base.representative.id,
      classroomId: base.classroom.id,
      latitude: base.classroom.latitude,
      longitude: base.classroom.longitude,
      gpsAccuracy: 12,
      geofenceRadius: base.classroom.geofenceRadius,
      durationMinutes: 180,
      sessionDate: new Date(`${TEST_DATE}T00:00:00.000Z`),
      startTime: now,
      expiryTime: new Date(now.getTime() + (options.expiryHours ?? 3) * 3600000),
      status: options.status || "ACTIVE",
    },
  });
  await prisma.attendanceLiveCount.create({ data: { sessionId: session.id, presentCount: 0 } });
  return session;
}
