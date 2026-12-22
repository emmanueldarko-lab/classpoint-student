import { prisma } from "../db.js";
import { getClientIp } from "../request.js";

export type AuthEventStatus = "SUCCESS" | "FAILURE" | "INFO";

/**
 * Records an authentication / identity event. Logging must never break the
 * request being audited, so failures are swallowed after a console warning.
 */
export async function logAuthEvent(options: {
  userId?: string | null;
  identifier?: string | null;
  eventType: string;
  status: AuthEventStatus;
  failureCategory?: string | null;
  request?: Request;
}) {
  try {
    const request = options.request;
    const userAgent = request?.headers.get("user-agent")?.slice(0, 250) || null;
    const ipAddress = request ? getClientIp(request) : null;
    await prisma.authenticationLog.create({
      data: {
        userId: options.userId ?? null,
        identifier: options.identifier ? options.identifier.slice(0, 120) : null,
        eventType: options.eventType,
        eventStatus: options.status,
        failureCategory: options.failureCategory ?? null,
        ipAddress,
        userAgent,
      },
    });
  } catch (error) {
    console.warn("[classpoint] could not write authentication log", error);
  }
}

export function deviceSummary(request: Request) {
  const ua = request.headers.get("user-agent") || "Unknown device";
  return ua.slice(0, 250);
}
