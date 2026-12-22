import { prisma } from "../db.js";

/** Normalises a student ID for storage and uniqueness checks. */
export function normalizeStudentId(studentId: string) {
  return studentId.trim().replace(/\s+/g, " ").toUpperCase();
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
