import dotenv from "dotenv";

if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: ".env" });
}

export const env = {
  appUrl: process.env.APP_URL || "http://localhost:5173",
  allowedOrigins: (process.env.ALLOWED_ORIGINS || "").split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean),
  databaseUrl: process.env.DATABASE_URL || "",
  directUrl: process.env.DIRECT_URL || "",
  supabaseUrl: process.env.SUPABASE_URL || "",
  supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
  cronSecret: process.env.CRON_SECRET || "",
  resetWebhookUrl: process.env.PASSWORD_RESET_WEBHOOK_URL || "",
  resetWebhookSecret: process.env.PASSWORD_RESET_WEBHOOK_SECRET || "",
  isProduction: process.env.NODE_ENV === "production",
  // Identity verification configuration
  biometricEncryptionKey: process.env.BIOMETRIC_ENCRYPTION_KEY || "",
  biometricProvider: (process.env.BIOMETRIC_PROVIDER || "LOCAL").toUpperCase(),
  resendApiKey: process.env.RESEND_API_KEY || "",
  emailFrom: process.env.EMAIL_FROM || "CLASSPOINT <onboarding@resend.dev>",
  emailWebhookUrl: process.env.EMAIL_WEBHOOK_URL || "",
  emailWebhookSecret: process.env.EMAIL_WEBHOOK_SECRET || "",
  // Never echo verification codes in production builds.
  emailDevEcho: process.env.NODE_ENV !== "production",
  passwordBreachCheck: process.env.PASSWORD_BREACH_CHECK !== "off" && process.env.NODE_ENV !== "test",
};

export function isHttpsApp() {
  return env.appUrl.startsWith("https://");
}
