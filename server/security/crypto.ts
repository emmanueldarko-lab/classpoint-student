import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { env } from "../env.js";
import { ApiError } from "../responses.js";

// Dev-only fallback key. Production requires BIOMETRIC_ENCRYPTION_KEY so the
// encrypted templates in the database cannot be decrypted without the secret.
const DEV_FALLBACK_SECRET = "classpoint-development-biometric-key-not-for-production";

let cachedKey: Buffer | null = null;

function encryptionKey(): Buffer {
  if (cachedKey) return cachedKey;
  if (env.biometricEncryptionKey) {
    const raw = env.biometricEncryptionKey.trim();
    const key = /^[0-9a-fA-F]{64}$/.test(raw)
      ? Buffer.from(raw, "hex")
      : Buffer.from(raw, "base64");
    if (key.length !== 32) {
      throw new ApiError(503, "Biometric encryption key is misconfigured.", "BIOMETRIC_NOT_CONFIGURED");
    }
    cachedKey = key;
    return key;
  }
  if (env.isProduction) {
    throw new ApiError(503, "Face verification is not configured on this deployment.", "BIOMETRIC_NOT_CONFIGURED");
  }
  cachedKey = scryptSync(DEV_FALLBACK_SECRET, "classpoint-biometric-salt", 32);
  return cachedKey;
}

export function hasBiometricEncryptionKey() {
  return Boolean(env.biometricEncryptionKey) || !env.isProduction;
}

/** Encrypts a JSON-serialisable value with AES-256-GCM. */
export function encryptBiometric<T>(value: T): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(value), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(".");
}

/** Decrypts a value produced by encryptBiometric. Returns null if tampered. */
export function decryptBiometric<T>(payload: string): T | null {
  try {
    const [version, ivB64, tagB64, cipherB64] = payload.split(".");
    if (version !== "v1" || !ivB64 || !tagB64 || !cipherB64) return null;
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(cipherB64, "base64")), decipher.final()]);
    return JSON.parse(plaintext.toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function sha256Hex(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
