import { prisma } from "../db.js";

export async function getSetting(key: string): Promise<string | null> {
  const row = await prisma.systemSetting.findUnique({ where: { key } });
  return row?.value ?? null;
}

export async function getSettingNumber(key: string, fallback: number): Promise<number> {
  const value = await getSetting(key);
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export async function getSettingBool(key: string, fallback: boolean): Promise<boolean> {
  const value = await getSetting(key);
  if (value === null) return fallback;
  return value === "1" || value.toLowerCase() === "true";
}

export const SETTING_DEFAULTS = {
  face_match_threshold: 0.55,
  face_duplicate_threshold: 0.48,
  face_review_threshold: 0.6,
  face_token_ttl_seconds: 180,
  biometric_required: true,
  max_login_attempts: 5,
  lockout_minutes: 15,
  email_code_ttl_minutes: 15,
  registration_ttl_hours: 24,
  // When false, students may register with any valid-format Student ID without
  // it being looked up on the university register first. Set to true to
  // restore register (ID + name) verification.
  student_id_verification: false,
  // Check that a registration email's domain has MX/A records before creating the account.
  email_mx_validation: true,
  challenge_ttl_seconds: 120,
} as const;
