import { prisma } from "../db.js";

/**
 * Canonical student ID format: PUIT/ followed by 8–10 digits (e.g. PUIT/23210060).
 * A plain digit string is accepted as well and is stored in the PUIT/ form, so
 * `23210060` and `PUIT/23210060` always resolve to the same unique account.
 */
export const STUDENT_ID_MESSAGE = "Student ID must be 8 to 10 digits, for example PUIT/23210060 or 23210060.";
const STUDENT_ID_RE = /^(?:PUIT[\/\-]?)?(\d{8,10})$/;

export function canonicalStudentId(raw: string): string | null {
  const value = raw.trim().toUpperCase().replace(/\s+/g, "");
  const match = STUDENT_ID_RE.exec(value);
  return match ? `PUIT/${match[1]}` : null;
}

export function isValidStudentId(raw: string) {
  return canonicalStudentId(raw) !== null;
}

/** Normalises a student ID for storage and uniqueness checks. */
export function normalizeStudentId(studentId: string) {
  return canonicalStudentId(studentId) ?? studentId.trim().replace(/\s+/g, " ").toUpperCase();
}

function nameTokens(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/[\s'-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

/**
 * The authorised register holds the canonical full name. The submitted name
 * must contain every token of the registered name (extra middle names are
 * allowed) so "Ama K. Mensah" matches "Ama Mensah" but "Kofi Mensah" does not.
 */
export function namesMatch(registeredFullName: string, submittedFullName: string) {
  const registered = nameTokens(registeredFullName);
  const submitted = new Set(nameTokens(submittedFullName));
  if (!registered.length) return false;
  return registered.every((token) => submitted.has(token));
}

export interface RegistryVerification {
  ok: boolean;
  reason?: "NOT_FOUND" | "INACTIVE" | "NAME_MISMATCH";
  entry?: {
    id: string;
    studentId: string;
    fullName: string;
    programme: string | null;
    level: string | null;
    departmentId: string | null;
  };
}

/** Stage 2: verify the student ID against the authorised university register. */
export async function verifyStudentRegistry(rawStudentId: string, fullName: string): Promise<RegistryVerification> {
  const studentId = normalizeStudentId(rawStudentId);
  const entry = await prisma.studentRegistryEntry.findUnique({ where: { studentId } });
  if (!entry) return { ok: false, reason: "NOT_FOUND" };
  if (entry.status !== "ACTIVE") return { ok: false, reason: "INACTIVE" };
  if (!namesMatch(entry.fullName, fullName)) return { ok: false, reason: "NAME_MISMATCH" };
  return {
    ok: true,
    entry: {
      id: entry.id,
      studentId: entry.studentId,
      fullName: entry.fullName,
      programme: entry.programme,
      level: entry.level,
      departmentId: entry.departmentId,
    },
  };
}
