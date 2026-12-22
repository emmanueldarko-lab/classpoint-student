export const ROLES = {
  STUDENT: "STUDENT",
  COURSE_REPRESENTATIVE: "COURSE_REPRESENTATIVE",
  UNIVERSITY_ADMIN: "UNIVERSITY_ADMIN",
  SUPER_ADMIN: "SUPER_ADMIN",
} as const;

export const ATTENDANCE_STATUS = {
  PRESENT: "PRESENT",
  ABSENT: "ABSENT",
  EXCUSED: "EXCUSED",
  CANCELLED: "CANCELLED",
} as const;

export const SESSION_STATUS = {
  ACTIVE: "ACTIVE",
  CLOSED: "CLOSED",
  EXPIRED: "EXPIRED",
  CANCELLED: "CANCELLED",
} as const;

export const DEFAULT_GEOFENCE_RADIUS_M = 5.15;
export const DEFAULT_GPS_ACCURACY_THRESHOLD_M = 25;
export const DEFAULT_SESSION_DURATION_MIN = 180;
export const SESSION_COOKIE_NAME = "classpoint_session";
export const SESSION_TTL_HOURS = 12;
export const PASSWORD_RESET_TTL_MINUTES = 30;
export const RATE_LIMITS = {
  login: { limit: 10, windowMs: 10 * 60 * 1000 },
  register: { limit: 10, windowMs: 60 * 60 * 1000 },
  emailVerify: { limit: 15, windowMs: 15 * 60 * 1000 },
  mark: { limit: 8, windowMs: 60 * 1000 },
  resetRequest: { limit: 3, windowMs: 60 * 60 * 1000 },
  biometricChallenge: { limit: 40, windowMs: 5 * 60 * 1000 },
  biometricEnrol: { limit: 20, windowMs: 10 * 60 * 1000 },
  biometricVerify: { limit: 30, windowMs: 5 * 60 * 1000 },
  recovery: { limit: 5, windowMs: 60 * 60 * 1000 },
} as const;

export const ACCOUNT_STATUS = {
  PENDING_VERIFICATION: "PENDING_VERIFICATION",
  ACTIVE: "ACTIVE",
  SUSPENDED: "SUSPENDED",
  DISABLED: "DISABLED",
  LOCKED: "LOCKED",
} as const;

export const MESSAGES = {
  inside: "Attendance successfully recorded. You are within the classroom attendance zone.",
  outside: "You are outside the permitted classroom range. Move closer to the classroom and try again.",
  permissionDenied: "Location permission is required to verify your classroom presence. Enable location access and try again.",
  inaccurate: "Your location could not be verified accurately. Please enable your device's location service and try again.",
  expired: "This attendance session has closed. Attendance can no longer be recorded.",
  duplicate: "Your attendance has already been recorded for this lecture.",
  notEnrolled: "You are not enrolled in this course.",
  noActiveSession: "There is no active attendance session for this course right now.",
  success: "ATTENDANCE SUCCESSFULLY RECORDED",
} as const;

export const ALLOWED_ROLES = Object.values(ROLES);
export const COUNTED_STATUSES = [ATTENDANCE_STATUS.PRESENT, ATTENDANCE_STATUS.ABSENT] as const;
