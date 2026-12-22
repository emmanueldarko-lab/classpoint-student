import { prisma } from "../db.js";
import { requireRole, revokeUserSessions } from "../auth.js";
import { audit } from "../audit.js";
import { notify } from "../notifications.js";
import { ApiError, ok } from "../responses.js";
import { parse, readJson, schemas } from "../validation.js";
import { query } from "../request.js";
import { canonicalStudentId, normalizeStudentId, STUDENT_ID_MESSAGE } from "../security/registry.js";
import { logAuthEvent } from "../security/auth-log.js";
import { reviewEnrolmentRequest } from "../security/biometric-service.js";

function idAt(path: string, index: number) {
  return path.split("/").filter(Boolean)[index] || "";
}

function parseRegistryLines(text: string) {
  const rows: Array<{ studentId: string; fullName: string; programme: string | null; level: string | null; email: string | null }> = [];
  const errors: string[] = [];
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  lines.forEach((line, index) => {
    if (index === 0 && /^student\s*id/i.test(line)) return; // header row
    const parts = line.split(/[,\t;]/).map((part) => part.trim());
    const [studentId, fullName, programme, level, email] = parts;
    if (!studentId || !fullName || studentId.length < 2 || fullName.length < 2) {
      errors.push(`Line ${index + 1}: expected "studentId, fullName, programme, level, email".`);
      return;
    }
    if (!canonicalStudentId(studentId)) {
      errors.push(`Line ${index + 1}: ${STUDENT_ID_MESSAGE}`);
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push(`Line ${index + 1}: "${email}" is not a valid email address.`);
      return;
    }
    rows.push({ studentId, fullName, programme: programme || null, level: level || null, email: email || null });
  });
  return { rows, errors };
}

export async function handleIdentityRoutes(request: Request, path: string, method: string) {
  // -------------------------------------------------------------------------
  // Authorised university student register
  // -------------------------------------------------------------------------
  if (path === "/api/admin/registry" && method === "GET") {
    await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const search = (query(request).get("search") || "").trim();
    const entries = await prisma.studentRegistryEntry.findMany({
      where: search
        ? { OR: [{ studentId: { contains: search } }, { fullName: { contains: search } }, { email: { contains: search } }] }
        : {},
      orderBy: { studentId: "asc" },
      take: 500,
    });
    return ok(entries);
  }

  if (path === "/api/admin/registry" && method === "POST") {
    const actor = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.registryEntry, await readJson(request));
    const studentId = normalizeStudentId(body.studentId);
    const entry = await prisma.studentRegistryEntry.upsert({
      where: { studentId },
      create: {
        studentId,
        fullName: body.fullName.trim(),
        email: body.email ? body.email.toLowerCase() : null,
        programme: body.programme || null,
        level: body.level || null,
        departmentId: body.departmentId || null,
        status: body.status,
        createdBy: actor.id,
      },
      update: {
        fullName: body.fullName.trim(),
        email: body.email ? body.email.toLowerCase() : null,
        programme: body.programme || null,
        level: body.level || null,
        departmentId: body.departmentId || null,
        status: body.status,
      },
    });
    await audit(actor.id, "REGISTRY_ENTRY_UPSERTED", "student_registry_entry", entry.id, { studentId });
    return ok(entry, 201);
  }

  if (path === "/api/admin/registry/import" && method === "POST") {
    const actor = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.registryImport, await readJson(request));
    const { rows, errors } = parseRegistryLines(body.text);
    let imported = 0;
    for (const row of rows) {
      const studentId = normalizeStudentId(row.studentId);
      await prisma.studentRegistryEntry.upsert({
        where: { studentId },
        create: { ...row, studentId, status: "ACTIVE", createdBy: actor.id },
        update: { fullName: row.fullName, programme: row.programme, level: row.level, email: row.email },
      });
      imported += 1;
    }
    await audit(actor.id, "REGISTRY_IMPORTED", "student_registry_entry", null, { imported, errors: errors.slice(0, 5) });
    return ok({ imported, skipped: errors.length, errors: errors.slice(0, 10) });
  }

  if (/^\/api\/admin\/registry\/[^/]+$/.test(path) && method === "DELETE") {
    const actor = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const id = idAt(path, 3);
    const entry = await prisma.studentRegistryEntry.findUnique({ where: { id } });
    if (!entry) throw new ApiError(404, "Registry entry not found.", "NOT_FOUND");
    await prisma.studentRegistryEntry.delete({ where: { id } });
    await audit(actor.id, "REGISTRY_ENTRY_DELETED", "student_registry_entry", id, { studentId: entry.studentId });
    return ok({ removed: true });
  }

  // -------------------------------------------------------------------------
  // Account administration
  // -------------------------------------------------------------------------
  if (/^\/api\/admin\/users\/[^/]+\/verify-email$/.test(path) && method === "POST") {
    const actor = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const id = idAt(path, 3);
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) throw new ApiError(404, "User not found.", "NOT_FOUND");
    if (target.emailVerifiedAt) return ok({ id: target.id, emailVerifiedAt: target.emailVerifiedAt, alreadyVerified: true });
    const now = new Date();
    await prisma.user.update({ where: { id: target.id }, data: { emailVerifiedAt: now } });
    await audit(actor.id, "EMAIL_VERIFIED_BY_ADMIN", "user", target.id, { email: target.email });
    await logAuthEvent({ userId: target.id, identifier: target.email, eventType: "EMAIL_VERIFICATION", status: "SUCCESS", failureCategory: "VERIFIED_BY_ADMIN", request });
    await notify(target.id, "Email verified", "A university administrator verified your email address. Continue to face enrolment to activate your account.", "SUCCESS", target.id);
    return ok({ id: target.id, emailVerifiedAt: now });
  }

  if (/^\/api\/admin\/users\/[^/]+\/status$/.test(path) && method === "PUT") {
    const actor = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const id = idAt(path, 3);
    const body = parse(schemas.userStatusUpdate, await readJson(request));
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) throw new ApiError(404, "User not found.", "NOT_FOUND");
    if (target.id === actor.id) throw new ApiError(400, "You cannot change the status of your own account.", "SELF_STATUS_CHANGE");
    if ((target.role === "SUPER_ADMIN" || target.role === "UNIVERSITY_ADMIN") && actor.role !== "SUPER_ADMIN") {
      throw new ApiError(403, "Only a super admin can change the status of an administrator account.", "FORBIDDEN");
    }
    if (target.role === "SUPER_ADMIN" && actor.role === "SUPER_ADMIN" && body.status !== "ACTIVE") {
      const otherSupers = await prisma.user.count({ where: { role: "SUPER_ADMIN", accountStatus: "ACTIVE", id: { not: target.id } } });
      if (otherSupers === 0) throw new ApiError(400, "At least one active super admin must remain.", "LAST_SUPER_ADMIN");
    }
    const updated = await prisma.user.update({
      where: { id: target.id },
      data: {
        accountStatus: body.status,
        ...(body.status === "ACTIVE" ? { failedLoginAttempts: 0, lockedUntil: null } : {}),
      },
    });
    if (body.status !== "ACTIVE") {
      await revokeUserSessions(target.id, `ACCOUNT_${body.status}`);
    }
    await audit(actor.id, "ACCOUNT_STATUS_CHANGED", "user", target.id, { from: target.accountStatus, to: body.status, reason: body.reason || null });
    await logAuthEvent({ userId: target.id, identifier: target.email, eventType: "ACCOUNT_STATUS_CHANGED", status: "INFO", failureCategory: body.status, request });
    const labels: Record<string, string> = {
      ACTIVE: "reactivated",
      SUSPENDED: "suspended",
      DISABLED: "disabled",
    };
    await notify(target.id, `Account ${labels[body.status] || body.status.toLowerCase()}`, body.reason ? `Your account was ${labels[body.status] || body.status.toLowerCase()}: ${body.reason}` : `Your account was ${labels[body.status] || body.status.toLowerCase()} by a university administrator.`, body.status === "ACTIVE" ? "SUCCESS" : "WARNING", target.id);
    return ok({ id: updated.id, accountStatus: updated.accountStatus });
  }

  // -------------------------------------------------------------------------
  // Face enrolment review queue (uncertain duplicates and re-enrolments)
  // -------------------------------------------------------------------------
  if (path === "/api/admin/biometric/reviews" && method === "GET") {
    await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const status = query(request).get("status") || "PENDING";
    const reviews = await prisma.biometricEnrolmentRequest.findMany({
      where: status === "ALL" ? {} : { status },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { user: { select: { id: true, fullName: true, studentId: true, email: true, accountStatus: true } } },
    });
    return ok(reviews.map((review) => ({
      id: review.id,
      reason: review.reason,
      status: review.status,
      createdAt: review.createdAt,
      reviewedAt: review.reviewedAt,
      reviewNote: review.reviewNote,
      studentNote: review.studentNote,
      closestDistance: review.closestDistance,
      qualityScore: review.qualityScore,
      livenessScore: review.livenessScore,
      user: review.user,
    })));
  }

  if (/^\/api\/admin\/biometric\/reviews\/[^/]+\/decision$/.test(path) && method === "POST") {
    const actor = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const id = idAt(path, 4);
    const body = parse(schemas.reviewDecision, await readJson(request));
    const result = await reviewEnrolmentRequest({ requestId: id, reviewerId: actor.id, decision: body.decision, note: body.note });
    return ok(result);
  }

  // -------------------------------------------------------------------------
  // Security & audit logs
  // -------------------------------------------------------------------------
  if (path === "/api/admin/security/logs" && method === "GET") {
    const actor = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const q = query(request);
    const type = q.get("type") || "auth";
    const limit = Math.min(200, Math.max(1, Number(q.get("limit") || 100)));
    if (type === "biometric") {
      const logs = await prisma.biometricVerificationLog.findMany({
        orderBy: { createdAt: "desc" },
        take: limit,
        include: { user: { select: { id: true, fullName: true, studentId: true, email: true } } },
      });
      return ok(logs);
    }
    if (type === "audit") {
      if (actor.role !== "SUPER_ADMIN") throw new ApiError(403, "Only a super admin can view the audit log.", "FORBIDDEN");
      const logs = await prisma.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: limit,
        include: { actor: { select: { id: true, fullName: true, email: true, role: true } } },
      });
      return ok(logs);
    }
    const logs = await prisma.authenticationLog.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
      include: { user: { select: { id: true, fullName: true, studentId: true, email: true, role: true } } },
    });
    return ok(logs);
  }

  return null;
}
