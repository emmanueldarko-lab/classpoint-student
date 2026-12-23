import { randomInt } from "node:crypto";
import { env } from "../env.js";
import { sha256Hex } from "./crypto.js";

export type EmailDeliveryMethod = "RESEND" | "WEBHOOK" | "ADMIN_VERIFICATION" | "DEV_ECHO";

export function generateEmailCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashEmailCode(userId: string, code: string) {
  return sha256Hex(`${userId}:${code}:${env.cronSecret || "classpoint-email-code"}`);
}

export function emailDeliveryMethod(): EmailDeliveryMethod {
  if (env.resendApiKey) return "RESEND";
  if (env.emailWebhookUrl) return "WEBHOOK";
  // Development and tests echo the code in the API response instead of sending.
  if (!env.isProduction) return "DEV_ECHO";
  return "ADMIN_VERIFICATION";
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] || ch));
}

export async function sendEmail(options: {
  to: string;
  subject: string;
  text: string;
  html: string;
  code?: string;
  purpose?: string;
}): Promise<EmailDeliveryMethod> {
  const method = emailDeliveryMethod();
  if (method === "RESEND") {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.resendApiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from: env.emailFrom, to: [options.to], subject: options.subject, text: options.text, html: options.html }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      throw new Error(`Resend rejected the email (${response.status}).`);
    }
    return method;
  }
  if (method === "WEBHOOK") {
    const response = await fetch(env.emailWebhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(env.emailWebhookSecret ? { authorization: `Bearer ${env.emailWebhookSecret}` } : {}),
      },
      body: JSON.stringify({ to: options.to, subject: options.subject, text: options.text, html: options.html, code: options.code, purpose: options.purpose }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      throw new Error(`The email webhook rejected the message (${response.status}).`);
    }
    return method;
  }
  if (method === "DEV_ECHO") return method;
  // Production with no provider configured: fail loudly instead of silently
  // falling back to manual verification or echoing the code.
  const error = new Error("Email delivery is not configured on this deployment.") as Error & { code?: string };
  error.code = "EMAIL_NOT_CONFIGURED";
  throw error;
}

export async function sendVerificationCodeEmail(to: string, fullName: string, code: string, ttlMinutes: number): Promise<EmailDeliveryMethod> {
  const appUrl = env.appUrl.replace(/\/+$/, "");
  const text = [
    `Hello ${fullName},`,
    "",
    `Your CLASSPOINT email verification code is ${code}.`,
    `It expires in ${ttlMinutes} minutes. If you did not start a registration, you can ignore this email.`,
    "",
    `Privacy notice: ${appUrl}/privacy`,
  ].join("\n");
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#0f172a">
      <h2 style="color:#1d4ed8;margin-bottom:4px">CLASSPOINT</h2>
      <p>Hello ${escapeHtml(fullName)},</p>
      <p>Your email verification code is:</p>
      <p style="font-size:30px;font-weight:700;letter-spacing:8px;margin:16px 0">${code}</p>
      <p>The code expires in ${ttlMinutes} minutes. If you did not start a registration, you can ignore this email.</p>
      <p style="font-size:12px;color:#64748b">CLASSPOINT verifies your email to protect your student identity. We never send passwords by email.</p>
    </div>`;
  return sendEmail({ to, subject: "Your CLASSPOINT verification code", text, html, code, purpose: "REGISTRATION" });
}
