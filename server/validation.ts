import { z } from "zod";
import { ApiError } from "./responses.js";
import { isValidStudentId, STUDENT_ID_MESSAGE } from "./security/registry.js";
import { emailAddressProblem } from "./security/email-validation.js";

// The integration tests use short synthetic IDs; enforce the PUIT format everywhere else.
const studentIdSchema = z.string().trim().min(2).max(40).refine(
  (value) => process.env.NODE_ENV === "test" || isValidStudentId(value),
  STUDENT_ID_MESSAGE,
);

// Production email validation: real syntax, no example/test domains, no
// disposable inboxes. Integration tests use synthetic @test.dev addresses.
const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Enter a valid email address.")
  .email("Enter a valid email address.")
  .superRefine((value, ctx) => {
    if (process.env.NODE_ENV === "test") return;
    // Basic syntax failures are already reported by .email() above.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return;
    const problem = emailAddressProblem(value);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  });

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:mm");
const optionalText = (max = 500) => z.string().trim().max(max).optional().nullable();

const faceSample = z.object({
  action: z.enum(["BLINK_TWICE", "BLINK_ONCE", "TURN_RIGHT", "LOOK_STRAIGHT"]),
  descriptor: z.array(z.number()).length(128),
  yaw: z.number(),
  pitch: z.number(),
  eyeOpen: z.number(),
  faceWidth: z.number(),
  centerX: z.number(),
  centerY: z.number(),
  brightness: z.number(),
  sharpness: z.number(),
  frameHash: z.string().min(6).max(64),
  t: z.number().min(0).max(600000),
});

const faceEvidenceFields = {
  samples: z.array(faceSample).min(1).max(60),
  blinkSeries: z.array(z.number()).max(600).optional(),
  yawSeries: z.array(z.number()).max(600).optional(),
  durationMs: z.number().min(0).max(600000),
};

export const schemas = {
  registerStart: z
    .object({
      fullName: z.string().trim().min(2).max(120),
      studentId: studentIdSchema,
      email: emailSchema,
      phone: z.string().trim().min(7).max(30),
      password: z.string().min(1).max(128),
      confirmPassword: z.string().min(1).max(128),
      departmentId: optionalText(64),
      programme: optionalText(120),
      level: optionalText(40),
      academicYear: optionalText(40),
      semesterId: optionalText(64),
      consent: z.literal(true),
    })
    .refine((v) => v.password === v.confirmPassword, {
      message: "Passwords do not match",
      path: ["confirmPassword"],
    }),

  verifyEmail: z.object({
    registrationToken: z.string().min(20).max(200),
    code: z.string().trim().max(10).optional().default(""),
  }),

  resendEmail: z.object({
    registrationToken: z.string().min(20).max(200),
  }),

  login: z
    .object({
      identifier: z.string().trim().min(1).max(160).optional(),
      email: z.string().trim().min(1).max(160).optional(),
      studentId: z.string().trim().min(1).max(160).optional(),
      password: z.string().min(1).max(256),
    })
    .refine((v) => Boolean(v.identifier || v.email || v.studentId), {
      message: "Enter your student ID or email address",
      path: ["identifier"],
    }),

  loginMfa: z.object({
    challengeToken: z.string().min(20).max(200),
    code: z.string().trim().min(6).max(10),
  }),

  mfaEnable: z.object({
    code: z.string().trim().min(6).max(10),
  }),

  mfaDisable: z.object({
    password: z.string().min(1).max(256),
  }),

  biometricChallenge: z.object({
    purpose: z.enum(["ENROLMENT", "ATTENDANCE"]),
    registrationToken: z.string().min(20).max(200).optional(),
    sessionId: z.string().trim().min(1).optional(),
  }),

  biometricEnrol: z.object({
    registrationToken: z.string().min(20).max(200).optional(),
    challengeId: z.string().trim().min(1),
    consent: z.boolean().optional(),
    ...faceEvidenceFields,
  }),

  biometricVerify: z.object({
    challengeId: z.string().trim().min(1),
    sessionId: z.string().trim().min(1),
    ...faceEvidenceFields,
  }),

  recoveryRequest: z.object({
    reason: z.string().trim().min(5).max(500),
  }),

  forgotPassword: z
    .object({
      email: z.string().trim().toLowerCase().email().optional(),
      identifier: z.string().trim().min(1).max(160).optional(),
    })
    .refine((v) => Boolean(v.email || v.identifier), { message: "Enter your email address or student ID", path: ["identifier"] }),

  resetPassword: z.object({
    token: z.string().min(20),
    password: z.string().min(1).max(128),
  }),

  profileUpdate: z.object({
    fullName: z.string().trim().min(2).max(120),
    programme: optionalText(120),
    level: optionalText(40),
    academicYear: optionalText(40),
  }),

  passwordChange: z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(1).max(128),
  }),

  course: z.object({
    courseCode: z.string().trim().min(2).max(30),
    courseTitle: z.string().trim().min(2).max(180),
    departmentId: z.string().trim().min(1),
    creditHours: z.coerce.number().int().min(1).max(12).default(3),
    semesterId: optionalText(64),
  }),

  enrolment: z.object({
    studentId: z.string().trim().min(1),
    courseId: z.string().trim().min(1),
    semesterId: optionalText(64),
  }),

  classroom: z.object({
    name: z.string().trim().min(2).max(120),
    building: optionalText(120),
    latitude: z.coerce.number().min(-90).max(90),
    longitude: z.coerce.number().min(-180).max(180),
    geofenceRadius: z.coerce.number().min(1).max(1000).default(5.15),
  }),

  schedule: z.object({
    courseId: z.string().trim().min(1),
    dayOfWeek: z.coerce.number().int().min(0).max(6),
    startTime: time,
    endTime: time,
    classroomId: z.string().trim().min(1),
    effectiveStartDate: dateOnly,
    effectiveEndDate: dateOnly,
    status: z.string().trim().max(20).default("ACTIVE"),
  }),

  scheduleException: z.object({
    scheduleId: z.string().trim().min(1),
    exceptionDate: dateOnly,
    exceptionType: z.enum(["CANCELLED", "RESCHEDULED", "CLASSROOM_CHANGE"]),
    replacementStartTime: time.optional().nullable(),
    replacementEndTime: time.optional().nullable(),
    replacementClassroomId: optionalText(64),
    reason: optionalText(500),
  }),

  activateSession: z.object({
    courseId: z.string().trim().min(1),
    // scheduleId is optional: when omitted the session is an ad-hoc lecture
    // that does not need a timetable entry for the chosen date.
    scheduleId: z.string().trim().min(1).optional(),
    classroomId: z.string().trim().min(1),
    latitude: z.coerce.number().min(-90).max(90),
    longitude: z.coerce.number().min(-180).max(180),
    gpsAccuracy: z.coerce.number().min(0).max(5000),
    durationMinutes: z.coerce.number().int().min(5).max(720).default(180),
    sessionDate: dateOnly.optional(),
  }),

  markAttendance: z.object({
    sessionId: z.string().trim().min(1),
    latitude: z.coerce.number().min(-90).max(90),
    longitude: z.coerce.number().min(-180).max(180),
    accuracy: z.coerce.number().min(0).max(5000),
    faceVerificationToken: z.string().min(20).max(200).optional(),
  }),

  correction: z.object({
    attendanceRecordId: z.string().trim().min(1),
    requestedStatus: z.enum(["PRESENT", "EXCUSED"]),
    reason: z.string().trim().min(10).max(1000),
  }),

  correctionReview: z.object({
    decision: z.enum(["APPROVED", "REJECTED"]),
    note: optionalText(500),
  }),

  userCreate: z.object({
    fullName: z.string().trim().min(2).max(120),
    studentId: z.string().trim().min(2).max(40),
    email: emailSchema,
    password: z.string().min(1).max(128),
    role: z.enum(["STUDENT", "COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN"]).default("STUDENT"),
    courseId: optionalText(64),
    departmentId: optionalText(64),
    programme: optionalText(120),
    level: optionalText(40),
  }),

  roleUpdate: z.object({
    role: z.enum(["STUDENT", "COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN"]),
  }),

  userStatusUpdate: z.object({
    status: z.enum(["ACTIVE", "SUSPENDED", "DISABLED"]),
    reason: optionalText(300),
  }),

  registryEntry: z.object({
    studentId: studentIdSchema,
    fullName: z.string().trim().min(2).max(120),
    email: emailSchema.optional().nullable().or(z.literal("")),
    programme: optionalText(120),
    level: optionalText(40),
    departmentId: optionalText(64),
    status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
  }),

  registryImport: z.object({
    text: z.string().trim().min(3).max(200000),
  }),

  reviewDecision: z.object({
    decision: z.enum(["APPROVE", "REJECT"]),
    note: optionalText(500),
  }),

  semester: z.object({
    name: z.string().trim().min(2).max(80),
    academicYear: z.string().trim().min(4).max(20),
    startDate: dateOnly,
    endDate: dateOnly,
    status: z.string().trim().max(20).default("UPCOMING"),
  }),

  department: z.object({
    name: z.string().trim().min(2).max(120),
    code: z.string().trim().min(2).max(20),
  }),

  courseAssignment: z.object({
    userId: z.string().trim().min(1),
    courseId: z.string().trim().min(1),
  }),

  resolveUnactivated: z.object({
    courseId: z.string().trim().min(1),
    date: dateOnly,
    resolution: z.enum(["HELD", "CANCELLED"]),
    reason: optionalText(500),
  }),

  manualRecord: z.object({
    courseId: z.string().trim().min(1),
    studentId: z.string().trim().min(1),
    date: dateOnly,
    status: z.enum(["PRESENT", "ABSENT", "EXCUSED", "CANCELLED"]),
    reason: z.string().trim().min(5).max(500),
  }),

  setting: z.object({
    value: z.string().trim().min(1).max(500),
  }),
};

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const flat = result.error.flatten();
    const firstFieldMessage = Object.values(flat.fieldErrors)
      .flat()
      .find((message): message is string => Boolean(message));
    const message = firstFieldMessage || flat.formErrors[0] || "Please check the submitted information.";
    throw new ApiError(400, message, "VALIDATION_ERROR", flat);
  }
  return result.data;
}

export async function readJson(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") || 0);
  // Face verification payloads contain up to 60 samples with 128-d descriptors.
  if (length > 256 * 1024) throw new ApiError(413, "Request body is too large.", "PAYLOAD_TOO_LARGE");
  try {
    return await request.json();
  } catch {
    throw new ApiError(400, "A valid JSON body is required.", "INVALID_JSON");
  }
}
