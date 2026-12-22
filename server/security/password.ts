import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { argon2id, argon2Verify } from "hash-wasm";
import { env } from "../env.js";
import { COMMON_PASSWORDS } from "./common-passwords.js";

// OWASP-recommended minimum Argon2id parameters (19 MiB, t=2, p=1).
const ARGON2 = {
  memorySize: 19456,
  iterations: 2,
  parallelism: 1,
  hashLength: 32,
};

export interface PasswordContext {
  fullName?: string | null;
  studentId?: string | null;
  email?: string | null;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  return argon2id({
    password,
    salt,
    parallelism: ARGON2.parallelism,
    iterations: ARGON2.iterations,
    memorySize: ARGON2.memorySize,
    hashLength: ARGON2.hashLength,
    outputType: "encoded",
  });
}

/** Verifies Argon2id hashes and legacy bcrypt hashes (existing accounts). */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  if (hash.startsWith("$argon2")) {
    try {
      return await argon2Verify({ password, hash });
    } catch {
      return false;
    }
  }
  return bcrypt.compare(password, hash);
}

export function needsPasswordRehash(hash: string) {
  return !hash.startsWith("$argon2id$");
}

async function isBreachedPassword(password: string): Promise<boolean> {
  if (!env.passwordBreachCheck) return false;
  try {
    const digest = createHash("sha1").update(password).digest("hex").toUpperCase();
    const prefix = digest.slice(0, 5);
    const suffix = digest.slice(5);
    const response = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { "Add-Padding": "true", "User-Agent": "CLASSPOINT-PasswordCheck" },
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return false;
    const text = await response.text();
    for (const line of text.split(/\r?\n/)) {
      const [hashSuffix, count] = line.trim().split(":");
      if (hashSuffix === suffix && Number(count) > 0) return true;
    }
    return false;
  } catch {
    // Never block sign-up because the breach service is unreachable.
    return false;
  }
}

function hasSequence(value: string) {
  const sequences = ["0123456789", "abcdefghijklmnopqrstuvwxyz", "qwertyuiop", "asdfghjkl", "zxcvbnm"];
  for (const seq of sequences) {
    for (let i = 0; i <= seq.length - 4; i++) {
      const forward = seq.slice(i, i + 4);
      const backward = [...forward].reverse().join("");
      if (value.includes(forward) || value.includes(backward)) return true;
    }
  }
  return false;
}

/**
 * Returns a human-readable reason when the password is unacceptable, or null.
 * Rules: >= 10 chars, upper + lower + number + special, not common, not a
 * keyboard/number sequence, no 4+ repeated characters, and must not contain
 * the user's name, student ID or email local part.
 */
export async function validatePasswordPolicy(password: string, context: PasswordContext = {}): Promise<string | null> {
  if (typeof password !== "string" || password.length < 10) return "Password must be at least 10 characters long.";
  if (password.length > 128) return "Password must be at most 128 characters long.";
  if (!/[a-z]/.test(password)) return "Password must include at least one lowercase letter.";
  if (!/[A-Z]/.test(password)) return "Password must include at least one uppercase letter.";
  if (!/[0-9]/.test(password)) return "Password must include at least one number.";
  if (!/[^A-Za-z0-9]/.test(password)) return "Password must include at least one special character (for example ! @ # $ %).";
  if (/\s/.test(password)) return "Password must not contain spaces.";

  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return "This password is too common and easily guessed. Choose a less predictable password.";
  if (/(.)\1{3,}/.test(lower)) return "Password must not repeat the same character four or more times in a row.";
  if (hasSequence(lower)) return "Password must not contain simple sequences such as 1234, abcd or qwerty.";

  const personal = [context.studentId, context.email?.split("@")[0], ...(context.fullName || "").split(/\s+/)]
    .map((v) => (v || "").trim().toLowerCase())
    .filter((v) => v.length >= 3);
  for (const item of personal) {
    if (lower.includes(item)) return "Password must not contain your name, student ID or email address.";
  }

  if (await isBreachedPassword(password)) {
    return "This password has appeared in a known data breach. Choose a password you have not used elsewhere.";
  }
  return null;
}
