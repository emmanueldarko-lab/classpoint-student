export type Role =
  | "STUDENT"
  | "COURSE_REPRESENTATIVE"
  | "UNIVERSITY_ADMIN"
  | "SUPER_ADMIN";

export type AttendanceStatus = "PRESENT" | "ABSENT" | "EXCUSED" | "CANCELLED";

export type AccountStatus = "PENDING_VERIFICATION" | "ACTIVE" | "SUSPENDED" | "DISABLED" | "LOCKED";

export interface SessionUser {
  id: string;
  fullName: string;
  studentId: string | null;
  email: string;
  role: Role;
  departmentId: string | null;
  programme: string | null;
  level: string | null;
  academicYear: string | null;
  accountStatus: string;
  emailVerified: boolean;
  faceEnrolled: boolean;
  mfaEnabled: boolean;
}

export interface AttendanceSummary {
  totalScheduled: number;
  totalCounted: number;
  present: number;
  absent: number;
  excused: number;
  cancelled: number;
  percentage: number;
}

export interface DateRange {
  from?: string;
  to?: string;
}
