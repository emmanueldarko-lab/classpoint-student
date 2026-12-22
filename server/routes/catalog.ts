import { prisma } from "../db.js";
import { requireRole, requireUser, isAdminRole, hashPassword } from "../auth.js";
import type { SessionUser } from "../../shared/types.js";
import { accessibleCourseIds, assertCourseAdmin, canAdministerCourse } from "../rbac.js";
import { audit } from "../audit.js";
import { ApiError, ok } from "../responses.js";
import { parse, readJson, schemas } from "../validation.js";
import { query } from "../request.js";

function idAt(path: string, index: number) {
  return path.split("/").filter(Boolean)[index] || "";
}

function courseFilter(ids: string[] | null) {
  return ids ? { id: { in: ids } } : {};
}

async function assertCanViewCourse(user: SessionUser, courseId: string) {
  if (isAdminRole(user.role)) return;
  if (user.role === "COURSE_REPRESENTATIVE") {
    await assertCourseAdmin(user, courseId);
    return;
  }
  const enrolled = await prisma.courseEnrolment.findFirst({
    where: { studentId: user.id, courseId, enrolmentStatus: "ACTIVE" },
  });
  if (!enrolled) throw new ApiError(403, "You are not enrolled in this course.", "COURSE_FORBIDDEN");
}

export async function handleCatalogRoutes(request: Request, path: string, method: string) {
  // Courses
  if (path === "/api/courses" && method === "GET") {
    const user = await requireUser(request);
    // Teaching staff may browse every course so they can run attendance for
    // any class; students only see courses they are enrolled in.
    const ids = isAdminRole(user.role) || user.role === "COURSE_REPRESENTATIVE"
      ? null
      : await accessibleCourseIds(user);
    const courses = await prisma.course.findMany({
      where: courseFilter(ids),
      include: {
        department: { select: { id: true, name: true, code: true } },
        semester: { select: { id: true, name: true, academicYear: true } },
        _count: { select: { enrolments: true, schedules: true } },
      },
      orderBy: { courseCode: "asc" },
    });
    return ok(courses);
  }

  if (path === "/api/courses" && method === "POST") {
    const user = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.course, await readJson(request));
    const existing = await prisma.course.findUnique({ where: { courseCode: body.courseCode } });
    if (existing) throw new ApiError(409, "That course code already exists.", "DUPLICATE_COURSE");
    const course = await prisma.course.create({ data: body });
    await audit(user.id, "COURSE_CREATED", "course", course.id);
    return ok(course, 201);
  }

  if (path.startsWith("/api/courses/") && !path.includes("/enrolments")) {
    const courseId = idAt(path, 2);
    const user = await requireUser(request);
    if (method === "GET") {
      await assertCanViewCourse(user, courseId);
      const course = await prisma.course.findUnique({
        where: { id: courseId },
        include: {
          department: true,
          semester: true,
          schedules: { include: { classroom: true }, orderBy: { dayOfWeek: "asc" } },
          _count: { select: { enrolments: true } },
        },
      });
      if (!course) throw new ApiError(404, "Course not found.", "NOT_FOUND");
      return ok(course);
    }
    if (method === "PUT") {
      if (!isAdminRole(user.role)) throw new ApiError(403, "Only administrators can change course records.", "FORBIDDEN");
      const body = parse(schemas.course, await readJson(request));
      const course = await prisma.course.update({ where: { id: courseId }, data: body });
      await audit(user.id, "COURSE_UPDATED", "course", courseId, body);
      return ok(course);
    }
    if (method === "DELETE") {
      if (!isAdminRole(user.role)) throw new ApiError(403, "Only administrators can remove courses.", "FORBIDDEN");
      await prisma.course.delete({ where: { id: courseId } });
      await audit(user.id, "COURSE_DELETED", "course", courseId);
      return ok({ removed: true });
    }
  }

  // Departments
  if (path === "/api/departments" && method === "GET") {
    return ok(await prisma.department.findMany({ orderBy: { name: "asc" } }));
  }
  if (path === "/api/departments" && method === "POST") {
    const user = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.department, await readJson(request));
    const department = await prisma.department.create({ data: body });
    await audit(user.id, "DEPARTMENT_CREATED", "department", department.id);
    return ok(department, 201);
  }

  // Semesters
  if (path === "/api/semesters" && method === "GET") {
    // Public reference data: the registration form lists semesters before sign-in.
    return ok(await prisma.semester.findMany({ orderBy: { startDate: "desc" } }));
  }
  if (path === "/api/semesters" && method === "POST") {
    const user = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.semester, await readJson(request));
    const semester = await prisma.semester.create({
      data: {
        ...body,
        startDate: new Date(`${body.startDate}T00:00:00.000Z`),
        endDate: new Date(`${body.endDate}T00:00:00.000Z`),
      },
    });
    await audit(user.id, "SEMESTER_CREATED", "semester", semester.id);
    return ok(semester, 201);
  }

  // Classrooms
  if (path === "/api/classrooms" && method === "GET") {
    await requireUser(request);
    return ok(await prisma.classroom.findMany({ orderBy: { name: "asc" } }));
  }
  if (path === "/api/classrooms" && method === "POST") {
    const user = await requireRole(request, "COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.classroom, await readJson(request));
    const classroom = await prisma.classroom.create({ data: body });
    await audit(user.id, "CLASSROOM_CREATED", "classroom", classroom.id, body);
    return ok(classroom, 201);
  }
  if (path.startsWith("/api/classrooms/") && method === "PUT") {
    const user = await requireRole(request, "COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.classroom, await readJson(request));
    const id = idAt(path, 2);
    const classroom = await prisma.classroom.update({ where: { id }, data: body });
    await audit(user.id, "CLASSROOM_UPDATED", "classroom", id, body);
    return ok(classroom);
  }

  // Enrolments
  if (path === "/api/enrolments" && method === "GET") {
    const user = await requireUser(request);
    const courseId = query(request).get("courseId");
    if (!courseId) throw new ApiError(400, "courseId is required.", "MISSING_COURSE");
    await assertCanViewCourse(user, courseId);
    const enrolments = await prisma.courseEnrolment.findMany({
      where: { courseId },
      include: { student: { select: { id: true, fullName: true, studentId: true, email: true, programme: true, level: true } } },
      orderBy: { student: { fullName: "asc" } },
    });
    return ok(enrolments);
  }
  if (path === "/api/enrolments" && method === "POST") {
    const user = await requireRole(request, "COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.enrolment, await readJson(request));
    if (!(await canAdministerCourse(user, body.courseId))) {
      throw new ApiError(403, "You are not assigned to this course.", "COURSE_FORBIDDEN");
    }
    const existing = await prisma.courseEnrolment.findFirst({
      where: { studentId: body.studentId, courseId: body.courseId, semesterId: body.semesterId || null },
    });
    const enrolment = existing
      ? await prisma.courseEnrolment.update({ where: { id: existing.id }, data: { enrolmentStatus: "ACTIVE" } })
      : await prisma.courseEnrolment.create({ data: { ...body, semesterId: body.semesterId || null } });
    await audit(user.id, "ENROLMENT_CREATED", "enrolment", enrolment.id);
    return ok(enrolment, 201);
  }
  if (path.startsWith("/api/enrolments/") && method === "DELETE") {
    const user = await requireRole(request, "COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const enrolment = await prisma.courseEnrolment.findUnique({ where: { id: idAt(path, 2) } });
    if (!enrolment) throw new ApiError(404, "Enrolment not found.", "NOT_FOUND");
    await assertCourseAdmin(user, enrolment.courseId);
    await prisma.courseEnrolment.delete({ where: { id: enrolment.id } });
    await audit(user.id, "ENROLMENT_REMOVED", "enrolment", enrolment.id);
    return ok({ removed: true });
  }

  // Users
  if (path === "/api/users" && method === "GET") {
    const user = await requireRole(request, "COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const q = query(request);
    const courseId = q.get("courseId");
    const search = (q.get("search") || "").trim();
    if (courseId) await assertCourseAdmin(user, courseId);
    const users = await prisma.user.findMany({
      where: {
        ...(courseId ? { enrolments: { some: { courseId } } } : {}),
        ...(!courseId && !isAdminRole(user.role)
          ? { administered: { some: { courseId: { in: (await accessibleCourseIds(user)) || [] } } } }
          : {}),
        ...(search ? { OR: [{ studentId: { contains: search } }, { email: { contains: search } }, { fullName: { contains: search } }] } : {}),
      },
      select: { id: true, fullName: true, studentId: true, email: true, role: true, programme: true, level: true, accountStatus: true, emailVerifiedAt: true, biometricProfile: { select: { enrolmentStatus: true } } },
      orderBy: { fullName: "asc" },
    });
    return ok(users.map((u) => ({
      id: u.id,
      fullName: u.fullName,
      studentId: u.studentId,
      email: u.email,
      role: u.role,
      programme: u.programme,
      level: u.level,
      accountStatus: u.accountStatus,
      emailVerified: Boolean(u.emailVerifiedAt),
      faceStatus: u.biometricProfile?.enrolmentStatus || "NOT_ENROLLED",
    })));
  }
  if (path === "/api/users" && method === "POST") {
    const user = await requireRole(request, "COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.userCreate, await readJson(request));
    if (user.role === "COURSE_REPRESENTATIVE") {
      if (!body.courseId) throw new ApiError(400, "courseId is required for representative provisioning.", "MISSING_COURSE");
      await assertCourseAdmin(user, body.courseId);
    }
    if (body.role === "SUPER_ADMIN" && user.role !== "SUPER_ADMIN") {
      throw new ApiError(403, "Only a super admin can create another super admin.", "FORBIDDEN");
    }
    const duplicate = await prisma.user.findFirst({
      where: { OR: [{ studentId: body.studentId }, { email: body.email }] },
    });
    if (duplicate) throw new ApiError(409, "A user with that student ID or email already exists.", "DUPLICATE_USER");
    const created = await prisma.user.create({
      data: {
        fullName: body.fullName,
        studentId: body.studentId,
        email: body.email,
        passwordHash: await hashPassword(body.password),
        role: body.role,
        departmentId: body.departmentId || null,
        programme: body.programme || null,
        level: body.level || null,
      },
    });
    if (body.courseId) {
      await prisma.courseEnrolment.create({
        data: { studentId: created.id, courseId: body.courseId },
      });
      if (body.role === "COURSE_REPRESENTATIVE") {
        await prisma.courseAdministrator.create({ data: { userId: created.id, courseId: body.courseId } });
      }
    }
    await audit(user.id, "USER_CREATED", "user", created.id, { role: body.role, courseId: body.courseId });
    return ok({ id: created.id, fullName: created.fullName, email: created.email, role: created.role }, 201);
  }
  if (/^\/api\/users\/[^/]+$/.test(path) && method === "PUT") {
    const user = await requireRole(request, "COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const id = idAt(path, 2);
    const body = parse(schemas.profileUpdate, await readJson(request));
    if (user.role === "COURSE_REPRESENTATIVE") {
      const shared = await prisma.courseEnrolment.findFirst({
        where: { studentId: id, courseId: { in: (await accessibleCourseIds(user)) || [] } },
      });
      if (!shared) throw new ApiError(403, "This student is not in your assigned courses.", "FORBIDDEN");
    }
    const updated = await prisma.user.update({ where: { id }, data: body });
    await audit(user.id, "USER_UPDATED", "user", id, body);
    return ok({ id: updated.id, fullName: updated.fullName, email: updated.email });
  }
  if (/^\/api\/users\/[^/]+\/role$/.test(path) && method === "PUT") {
    const user = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const id = idAt(path, 2);
    const body = parse(schemas.roleUpdate, await readJson(request));
    if (body.role === "SUPER_ADMIN" && user.role !== "SUPER_ADMIN") {
      throw new ApiError(403, "Only a super admin can assign the super admin role.", "FORBIDDEN");
    }
    if (id === user.id) {
      throw new ApiError(400, "You cannot change your own role.", "SELF_ROLE_CHANGE");
    }
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) throw new ApiError(404, "User not found.", "NOT_FOUND");
    if (target.role === "SUPER_ADMIN" && body.role !== "SUPER_ADMIN") {
      const otherSupers = await prisma.user.count({ where: { role: "SUPER_ADMIN", accountStatus: "ACTIVE", id: { not: target.id } } });
      if (otherSupers === 0) throw new ApiError(400, "At least one active super admin must remain.", "LAST_SUPER_ADMIN");
    }
    const updated = await prisma.user.update({ where: { id }, data: { role: body.role } });
    await audit(user.id, "USER_ROLE_UPDATED", "user", id, { role: body.role });
    return ok({ id: updated.id, role: updated.role });
  }

  // Course administrator assignments
  if (path === "/api/course-administrators" && method === "POST") {
    const user = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const body = parse(schemas.courseAssignment, await readJson(request));
    const assignment = await prisma.courseAdministrator.upsert({
      where: { userId_courseId: { userId: body.userId, courseId: body.courseId } },
      create: body,
      update: {},
    });
    await prisma.user.update({ where: { id: body.userId }, data: { role: "COURSE_REPRESENTATIVE" } });
    await audit(user.id, "COURSE_ADMINISTRATOR_ASSIGNED", "course_administrator", assignment.id, body);
    return ok(assignment, 201);
  }
  if (path.startsWith("/api/course-administrators/") && method === "DELETE") {
    const user = await requireRole(request, "UNIVERSITY_ADMIN", "SUPER_ADMIN");
    const id = idAt(path, 2);
    await prisma.courseAdministrator.delete({ where: { id } });
    await audit(user.id, "COURSE_ADMINISTRATOR_REMOVED", "course_administrator", id);
    return ok({ removed: true });
  }

  // System settings (super admin)
  if (path === "/api/settings" && method === "GET") {
    const user = await requireRole(request, "SUPER_ADMIN");
    return ok(await prisma.systemSetting.findMany({ orderBy: { key: "asc" } }));
  }
  if (path === "/api/settings" && method === "PUT") {
    const user = await requireRole(request, "SUPER_ADMIN");
    const q = query(request);
    const key = q.get("key");
    if (!key) throw new ApiError(400, "key is required.", "MISSING_KEY");
    const body = parse(schemas.setting, await readJson(request));
    const setting = await prisma.systemSetting.upsert({
      where: { key },
      create: { key, value: body.value, updatedBy: user.id },
      update: { value: body.value, updatedBy: user.id },
    });
    await audit(user.id, "SETTING_UPDATED", "setting", key, { value: body.value });
    return ok(setting);
  }

  return null;
}
