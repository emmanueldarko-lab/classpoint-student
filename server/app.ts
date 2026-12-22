import { handleAdminRoutes } from "./routes/admin.js";
import { handleAttendanceRoutes } from "./routes/attendance.js";
import { handleAuthRoutes } from "./routes/auth.js";
import { handleBiometricRoutes } from "./routes/biometric.js";
import { handleIdentityRoutes } from "./routes/identity.js";
import { handleCatalogRoutes } from "./routes/catalog.js";
import { handleCorrectionRoutes } from "./routes/corrections.js";
import { handleCronRoutes } from "./routes/cron.js";
import { handleReportRoutes } from "./routes/reports.js";
import { handleScheduleRoutes } from "./routes/schedules.js";
import { handleSessionRoutes } from "./routes/sessions.js";
import { env } from "./env.js";
import { assertSameOrigin, requestPath } from "./request.js";
import { errorResponse, fail, ok } from "./responses.js";

const handlers = [
  handleAuthRoutes,
  handleBiometricRoutes,
  handleCronRoutes,
  handleAttendanceRoutes,
  handleSessionRoutes,
  handleScheduleRoutes,
  handleCorrectionRoutes,
  handleReportRoutes,
  handleAdminRoutes,
  handleIdentityRoutes,
  handleCatalogRoutes,
];

export async function handleRequest(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    const path = requestPath(request);
    const method = request.method;

    if (path === "/api/health" && method === "GET") {
      return ok({ status: "ok", service: "classpoint", time: new Date().toISOString() });
    }
    if (path === "/api/config" && method === "GET") {
      return ok({
        supabaseUrl: env.supabaseUrl,
        supabaseAnonKey: env.supabaseAnonKey,
        realtimeEnabled: Boolean(env.supabaseUrl && env.supabaseAnonKey),
      });
    }

    for (const handler of handlers) {
      const response = await handler(request, path, method);
      if (response) return response;
    }
    return fail("The requested API endpoint does not exist.", 404, "NOT_FOUND");
  } catch (error) {
    return errorResponse(error);
  }
}
