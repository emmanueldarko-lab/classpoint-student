import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiClientError, api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { formatDate, formatTime } from "../../lib/format";
import { Badge, EmptyState, ErrorBox, PageHeader, Spinner } from "../../components/common/Ui";

type Course = { id: string; courseCode: string; courseTitle: string };
type User = {
  id: string; fullName: string; studentId: string | null; email: string; role: string;
  programme?: string | null; level?: string | null; accountStatus?: string; emailVerified?: boolean; faceStatus?: string;
};
type Setting = { key: string; value: string };
type RegistryEntry = { id: string; studentId: string; fullName: string; email: string | null; programme: string | null; level: string | null; status: string };
type Review = {
  id: string; reason: string; status: string; createdAt: string; reviewedAt: string | null; reviewNote: string | null; studentNote: string | null;
  closestDistance: number | null; qualityScore: number | null; livenessScore: number | null;
  user: { id: string; fullName: string; studentId: string | null; email: string; accountStatus: string };
};
type AuthLog = {
  id: string; createdAt: string; eventType: string; eventStatus: string; failureCategory: string | null; identifier: string | null; ipAddress: string | null;
  user?: { fullName: string; studentId: string | null; email: string; role?: string } | null;
};
type BioLog = {
  id: string; createdAt: string; verificationStatus: string; livenessStatus: string; matchResult: string | null;
  similarity: number | null; distance: number | null; failureCategory: string | null; purpose: string; ipAddress: string | null;
  user?: { fullName: string; studentId: string | null; email: string } | null;
};
type AuditLog = {
  id: string; createdAt: string; action: string; resourceType: string; resourceId: string | null; details: string | null;
  actor?: { fullName: string; email: string; role: string } | null;
};

type Tab = "overview" | "registry" | "reviews" | "accounts" | "departments" | "semesters" | "assign" | "roles" | "logs" | "settings";

const ROLE_LABELS: Record<string, string> = {
  STUDENT: "Student",
  COURSE_REPRESENTATIVE: "Course representative",
  UNIVERSITY_ADMIN: "University admin",
  SUPER_ADMIN: "Super admin",
};

function errMessage(error: unknown, fallback: string) {
  return error instanceof ApiClientError ? error.message : fallback;
}

export function AdminPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("overview");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const isSuper = user?.role === "SUPER_ADMIN";

  const departments = useQuery({ queryKey: ["departments"], queryFn: () => api<Array<{ id: string; name: string; code: string }>>("/departments") });
  const semesters = useQuery({ queryKey: ["semesters"], queryFn: () => api<Array<{ id: string; name: string; academicYear: string; startDate: string; endDate: string; status: string }>>("/semesters") });
  const courses = useQuery({ queryKey: ["courses"], queryFn: () => api<Course[]>("/courses") });
  const users = useQuery({ queryKey: ["admin-users"], queryFn: () => api<User[]>("/users") });
  const registry = useQuery({ queryKey: ["admin-registry"], queryFn: () => api<RegistryEntry[]>("/admin/registry") });
  const pendingReviews = useQuery({ queryKey: ["admin-reviews", "PENDING"], queryFn: () => api<Review[]>("/admin/biometric/reviews?status=PENDING") });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api<Setting[]>("/settings"), enabled: isSuper });

  const invalidate = (text = "Saved successfully.") => { queryClient.invalidateQueries(); setMessage(text); setError(""); };
  const fail = (fallback: string) => (e: unknown) => { setError(errMessage(e, fallback)); setMessage(""); };

  const createDepartment = useMutation({
    mutationFn: (form: FormData) => api("/departments", { method: "POST", body: JSON.stringify({ name: form.get("name"), code: form.get("code") }) }),
    onSuccess: () => invalidate(), onError: fail("Could not save department."),
  });
  const createSemester = useMutation({
    mutationFn: (form: FormData) => api("/semesters", { method: "POST", body: JSON.stringify({ name: form.get("name"), academicYear: form.get("academicYear"), startDate: form.get("startDate"), endDate: form.get("endDate") }) }),
    onSuccess: () => invalidate(), onError: fail("Could not save semester."),
  });
  const assign = useMutation({
    mutationFn: (form: FormData) => api("/course-administrators", { method: "POST", body: JSON.stringify({ userId: form.get("userId"), courseId: form.get("courseId") }) }),
    onSuccess: () => invalidate(), onError: fail("Could not assign representative."),
  });
  const changeRole = useMutation({
    mutationFn: (form: FormData) => api(`/users/${form.get("userId")}/role`, { method: "PUT", body: JSON.stringify({ role: form.get("role") }) }),
    onSuccess: () => invalidate(), onError: fail("Could not update role."),
  });
  const saveSetting = useMutation({
    mutationFn: (form: FormData) => api(`/settings?key=${form.get("key")}`, { method: "PUT", body: JSON.stringify({ value: form.get("value") }) }),
    onSuccess: () => invalidate(), onError: fail("Could not save setting."),
  });

  const submit = (fn: (form: FormData) => void) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    fn(new FormData(event.currentTarget));
    event.currentTarget.reset();
  };

  const tabs: Array<[Tab, string]> = [
    ["overview", "Overview"],
    ["registry", "Student registry"],
    ["reviews", `Identity reviews${pendingReviews.data?.length ? ` (${pendingReviews.data.length})` : ""}`],
    ["accounts", "Accounts & access"],
    ["departments", "Departments"],
    ["semesters", "Semesters"],
    ["assign", "Assign representatives"],
    ["roles", "User roles"],
    ["logs", "Security logs"],
    ...(isSuper ? [["settings", "System settings"] as [Tab, string]] : []),
  ];

  return (
    <>
      <PageHeader title={isSuper ? "Platform administration" : "Institution administration"} subtitle="Manage the student register, identity reviews, accounts and security monitoring that CLASSPOINT relies on." />
      <div className="mb-6 flex flex-wrap gap-2">
        {tabs.map(([key, label]) => (
          <button key={key} onClick={() => { setTab(key); setError(""); setMessage(""); }} className={`rounded-lg px-4 py-2 text-sm font-medium ${tab === key ? "bg-brand-600 text-white" : "border border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>{label}</button>
        ))}
      </div>
      {error && <div className="mb-4"><ErrorBox message={error} /></div>}
      {message && <div className="mb-5 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</div>}

      {tab === "overview" && (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="card-pad"><p className="muted">Courses</p><p className="mt-1 text-2xl font-bold">{courses.data?.length ?? 0}</p></div>
            <div className="card-pad"><p className="muted">Departments</p><p className="mt-1 text-2xl font-bold">{departments.data?.length ?? 0}</p></div>
            <div className="card-pad"><p className="muted">Users</p><p className="mt-1 text-2xl font-bold">{users.data?.length ?? 0}</p></div>
            <div className="card-pad">
              <p className="muted">Student registry entries</p>
              <p className="mt-1 text-2xl font-bold">{registry.data?.length ?? 0}</p>
              {!registry.data?.length && <p className="mt-1 text-xs text-amber-700">Add authorised students so they can register.</p>}
            </div>
          </div>
          {(pendingReviews.data?.length ?? 0) > 0 && (
            <button className="flex w-full items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-left text-sm text-amber-900" onClick={() => setTab("reviews")}>
              <span><strong>{pendingReviews.data?.length} face enrolment{pendingReviews.data?.length === 1 ? "" : "s"}</strong> waiting for identity review.</span>
              <span className="font-semibold underline">Open identity reviews</span>
            </button>
          )}
          <section className="card-pad text-sm text-slate-600">
            <h2 className="section-title mb-2">How identity verification works</h2>
            <ol className="list-decimal space-y-1 pl-5">
              <li>Add every authorised student (Student ID + full name as registered) to the <strong>Student registry</strong>. Registration is rejected for IDs not on this list.</li>
              <li>Students verify their email. Without an email sender configured, verify emails manually from <strong>Accounts &amp; access</strong>.</li>
              <li>Students enrol their face on their own device. Confident duplicate faces are rejected automatically; uncertain matches and re-enrolments appear in <strong>Identity reviews</strong>.</li>
              <li>Attendance requires a live 1:1 face match against the student's own enrolled face, then GPS verification.</li>
            </ol>
          </section>
        </div>
      )}

      {tab === "registry" && <RegistryTab onDone={(text) => invalidate(text)} onError={fail("Could not save registry entry.")} />}
      {tab === "reviews" && <ReviewsTab onDone={(text) => invalidate(text)} onError={fail("Could not review the enrolment request.")} />}
      {tab === "accounts" && <AccountsTab users={users.data || []} loading={users.isLoading} onDone={(text) => invalidate(text)} onError={fail("Could not update the account.")} />}
      {tab === "logs" && <LogsTab isSuper={isSuper} />}

      {tab === "departments" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="card-pad"><h2 className="section-title mb-4">Add department</h2>
            <form onSubmit={submit((f) => createDepartment.mutate(f))} className="space-y-3">
              <input className="input" name="name" placeholder="Department name" required />
              <input className="input" name="code" placeholder="Code (e.g. CSC)" required />
              <button className="btn-primary">Save department</button>
            </form>
          </section>
          <section className="card-pad"><h2 className="section-title mb-4">Departments</h2>
            {departments.isLoading ? <Spinner /> : <ul className="space-y-2 text-sm">{departments.data?.map((d) => <li key={d.id} className="flex justify-between rounded-lg bg-slate-50 px-3 py-2"><span>{d.name}</span><span className="font-semibold text-brand-700">{d.code}</span></li>)}</ul>}
          </section>
        </div>
      )}

      {tab === "semesters" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="card-pad"><h2 className="section-title mb-4">Add semester</h2>
            <form onSubmit={submit((f) => createSemester.mutate(f))} className="grid gap-3 sm:grid-cols-2">
              <input className="input" name="name" placeholder="e.g. Semester 1" required />
              <input className="input" name="academicYear" placeholder="e.g. 2025/2026" required />
              <input className="input" type="date" name="startDate" required />
              <input className="input" type="date" name="endDate" required />
              <button className="btn-primary sm:col-span-2">Save semester</button>
            </form>
          </section>
          <section className="card-pad"><h2 className="section-title mb-4">Semesters</h2>
            {semesters.isLoading ? <Spinner /> : <ul className="space-y-2 text-sm">{semesters.data?.map((s) => <li key={s.id} className="rounded-lg bg-slate-50 px-3 py-2"><span className="font-medium">{s.name} · {s.academicYear}</span><p className="muted">{formatDate(s.startDate)} – {formatDate(s.endDate)}</p></li>)}</ul>}
          </section>
        </div>
      )}

      {tab === "assign" && (
        <section className="card-pad max-w-2xl"><h2 className="section-title mb-4">Assign a course representative</h2>
          <form onSubmit={submit((f) => assign.mutate(f))} className="grid gap-3 sm:grid-cols-2">
            <select className="input" name="userId" required><option value="">Select user</option>{users.data?.map((u) => <option key={u.id} value={u.id}>{u.fullName} ({u.email})</option>)}</select>
            <select className="input" name="courseId" required><option value="">Select course</option>{courses.data?.map((c) => <option key={c.id} value={c.id}>{c.courseCode}</option>)}</select>
            <button className="btn-primary sm:col-span-2">Assign representative</button>
          </form>
          <p className="muted mt-3 text-xs">Assigning a representative also updates that user’s role to COURSE_REPRESENTATIVE. Course representatives only see and manage the courses they are assigned to.</p>
        </section>
      )}

      {tab === "roles" && (
        <section className="card-pad max-w-2xl"><h2 className="section-title mb-4">Change a user role</h2>
          <form onSubmit={submit((f) => changeRole.mutate(f))} className="grid gap-3 sm:grid-cols-2">
            <select className="input" name="userId" required><option value="">Select user</option>{users.data?.filter((u) => u.id !== user?.id).map((u) => <option key={u.id} value={u.id}>{u.fullName} — {ROLE_LABELS[u.role] || u.role}</option>)}</select>
            <select className="input" name="role" required><option value="STUDENT">Student</option><option value="COURSE_REPRESENTATIVE">Course representative</option><option value="UNIVERSITY_ADMIN">University admin</option>{isSuper && <option value="SUPER_ADMIN">Super admin</option>}</select>
            <button className="btn-primary sm:col-span-2">Update role</button>
          </form>
          <p className="muted mt-3 text-xs">Users cannot change their own role. The super admin role can only be assigned by an existing super admin and is never available through public registration.</p>
        </section>
      )}

      {tab === "settings" && isSuper && (
        <section className="card-pad max-w-2xl"><h2 className="section-title mb-4">System settings</h2>
          <form onSubmit={submit((f) => saveSetting.mutate(f))} className="grid gap-3 sm:grid-cols-2">
            <input className="input" name="key" list="setting-keys" placeholder="Setting key" required />
            <datalist id="setting-keys">
              <option value="gps_accuracy_threshold_m" />
              <option value="geofence_accuracy_tolerance" />
              <option value="biometric_required" />
              <option value="face_match_threshold" />
              <option value="face_duplicate_threshold" />
              <option value="face_review_threshold" />
              <option value="face_token_ttl_seconds" />
              <option value="challenge_ttl_seconds" />
              <option value="max_login_attempts" />
              <option value="lockout_minutes" />
              <option value="email_code_ttl_minutes" />
              <option value="registration_ttl_hours" />
              <option value="student_id_verification" />
              <option value="email_mx_validation" />
            </datalist>
            <input className="input" name="value" placeholder="Value" required />
            <button className="btn-primary sm:col-span-2">Save setting</button>
          </form>
          <div className="mt-5 space-y-2 text-sm">{settings.data?.map((s) => <div key={s.key} className="flex justify-between rounded-lg bg-slate-50 px-3 py-2"><code>{s.key}</code><span className="font-medium">{s.value}</span></div>)}</div>
          <p className="muted mt-3 text-xs">Face thresholds use Euclidean distance between 128-d descriptors: a lower match threshold is stricter. The default match threshold is 0.55, duplicate rejection 0.48 and manual review 0.60.</p>
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Student registry
// ---------------------------------------------------------------------------

function RegistryTab({ onDone, onError }: { onDone: (message: string) => void; onError: (error: unknown) => void }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [importText, setImportText] = useState("");
  const [importResult, setImportResult] = useState<{ imported: number; skipped: number; errors: string[] } | null>(null);
  const entries = useQuery({ queryKey: ["admin-registry", search], queryFn: () => api<RegistryEntry[]>(`/admin/registry${search ? `?search=${encodeURIComponent(search)}` : ""}`) });

  const add = useMutation({
    mutationFn: (form: FormData) => api("/admin/registry", {
      method: "POST",
      body: JSON.stringify({
        studentId: form.get("studentId"),
        fullName: form.get("fullName"),
        email: form.get("email") || "",
        programme: form.get("programme") || "",
        level: form.get("level") || "",
      }),
    }),
    onSuccess: () => { queryClient.invalidateQueries(); onDone("Registry entry saved."); },
    onError,
  });
  const importCsv = useMutation({
    mutationFn: () => api<{ imported: number; skipped: number; errors: string[] }>("/admin/registry/import", { method: "POST", body: JSON.stringify({ text: importText }) }),
    onSuccess: (result) => { setImportResult(result); setImportText(""); queryClient.invalidateQueries(); onDone(`Imported ${result.imported} registry ${result.imported === 1 ? "entry" : "entries"}.`); },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/admin/registry/${id}`, { method: "DELETE" }),
    onSuccess: () => { queryClient.invalidateQueries(); onDone("Registry entry removed."); },
    onError,
  });

  const submitAdd = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    add.mutate(new FormData(event.currentTarget));
    event.currentTarget.reset();
  };

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <div className="space-y-6">
        <section className="card-pad">
          <h2 className="section-title mb-1">Add an authorised student</h2>
          <p className="muted mb-4 text-xs">Only students whose Student ID and full name match this register can create an account. The full name must contain all the names registered here.</p>
          <form onSubmit={submitAdd} className="grid gap-3 sm:grid-cols-2">
            <div><label className="label">Student ID</label><input className="input" name="studentId" placeholder="PUIT/23210060" pattern="(?:PUIT/)?\d{8,10}" title="8 to 10 digits, e.g. PUIT/23210060" required /></div>
            <div><label className="label">Full name (as registered)</label><input className="input" name="fullName" placeholder="e.g. Ama Mensah" required /></div>
            <div><label className="label">University email (optional)</label><input className="input" type="email" name="email" /></div>
            <div><label className="label">Programme (optional)</label><input className="input" name="programme" /></div>
            <div><label className="label">Level (optional)</label><input className="input" name="level" placeholder="e.g. 300" /></div>
            <div className="flex items-end"><button className="btn-primary w-full" disabled={add.isPending}>{add.isPending ? "Saving…" : "Add to registry"}</button></div>
          </form>
        </section>
        <section className="card-pad">
          <h2 className="section-title mb-1">Bulk import</h2>
          <p className="muted mb-3 text-xs">One student per line: <code>studentId, fullName, programme, level, email</code>. A header row is ignored.</p>
          <textarea className="input min-h-32 font-mono text-xs" value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={"studentId, fullName, programme, level, email\nPUIT/23210060, Ama Mensah, Computer Science, 300, ama@university.edu.gh"} />
          <button className="btn-primary mt-3" disabled={importText.trim().length < 3 || importCsv.isPending} onClick={() => importCsv.mutate()}>{importCsv.isPending ? "Importing…" : "Import students"}</button>
          {importResult && (
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700">
              <p><strong>{importResult.imported}</strong> imported, <strong>{importResult.skipped}</strong> skipped.</p>
              {importResult.errors.length > 0 && <ul className="mt-1 list-disc pl-4 text-rose-700">{importResult.errors.map((line) => <li key={line}>{line}</li>)}</ul>}
            </div>
          )}
        </section>
      </div>

      <section className="card-pad">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title">Registry</h2>
          <input className="input w-56" placeholder="Search ID, name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {entries.isLoading ? <Spinner /> : !entries.data?.length ? <EmptyState title="No registry entries" message="Add students one by one or import a list so they can register." /> : (
          <div className="max-h-[560px] overflow-auto">
            <table className="w-full">
              <thead className="sticky top-0"><tr><th className="th">Student ID</th><th className="th">Full name</th><th className="th">Programme</th><th className="th"></th></tr></thead>
              <tbody>
                {entries.data.map((entry) => (
                  <tr key={entry.id}>
                    <td className="td font-medium">{entry.studentId}</td>
                    <td className="td">{entry.fullName}{entry.email && <p className="muted text-xs">{entry.email}</p>}</td>
                    <td className="td text-xs">{entry.programme || "—"}{entry.level ? ` · L${entry.level}` : ""}</td>
                    <td className="td text-right">
                      <button className="text-xs font-semibold text-rose-600 hover:underline" disabled={remove.isPending} onClick={() => { if (window.confirm(`Remove ${entry.studentId} from the authorised registry?`)) remove.mutate(entry.id); }}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Identity reviews
// ---------------------------------------------------------------------------

function ReviewsTab({ onDone, onError }: { onDone: (message: string) => void; onError: (error: unknown) => void }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState("PENDING");
  const reviews = useQuery({ queryKey: ["admin-reviews", status], queryFn: () => api<Review[]>(`/admin/biometric/reviews?status=${status}`) });
  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "APPROVE" | "REJECT" }) => api(`/admin/biometric/reviews/${id}/decision`, {
      method: "POST",
      body: JSON.stringify({ decision, note: decision === "APPROVE" ? "Approved by university administrator" : "Rejected by university administrator" }),
    }),
    onSuccess: (_data, variables) => { queryClient.invalidateQueries(); onDone(variables.decision === "APPROVE" ? "Request approved." : "Request rejected."); },
    onError,
  });

  const reasonLabels: Record<string, string> = {
    RE_ENROLMENT: "Requested face re-enrolment",
    DUPLICATE_UNCERTAIN: "Uncertain similarity to an existing enrolment",
    RECOVERY: "Face verification recovery request",
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="muted max-w-2xl text-sm">
          Face captures land here when they are an uncertain match to an existing enrolment or when a student asks to replace their face reference. A pending review is never treated as fraud. Approving activates the new template; rejecting keeps the current one (or leaves the account pending if it has no active template). Recovery requests carry no new capture: approving one resets the student&apos;s face reference so they can enrol again, and rejecting it leaves the current reference untouched.
        </p>
        <select className="input w-44" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="PENDING">Pending</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
          <option value="ALL">All</option>
        </select>
      </div>
      {reviews.isLoading ? <Spinner /> : !reviews.data?.length ? <EmptyState title="No identity reviews" message="Face captures that need a manual decision will appear here." /> : (
        <div className="space-y-3">
          {reviews.data.map((review) => (
            <div key={review.id} className="card-pad">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-slate-900">{review.user.fullName} · {review.user.studentId || review.user.email}</p>
                  <p className="muted mt-1 text-xs">
                    {reasonLabels[review.reason] || review.reason} · Submitted {formatDate(review.createdAt)} {formatTime(review.createdAt)}
                    {review.closestDistance != null ? ` · Closest match distance ${review.closestDistance.toFixed(3)}` : ""}
                    {review.qualityScore != null ? ` · Quality ${Math.round(review.qualityScore * 100)}%` : ""}
                    {review.livenessScore != null ? ` · Liveness ${Math.round(review.livenessScore * 100)}%` : ""}
                  </p>
                </div>
                <Badge value={review.status} />
              </div>
              {review.studentNote && <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"><span className="font-semibold">Student&apos;s explanation:</span> {review.studentNote}</p>}
              {review.reviewNote && <p className="muted mt-2 text-xs">Review note: {review.reviewNote}</p>}
              {review.status === "PENDING" && (
                <div className="mt-4 flex flex-wrap gap-2">
                  <button className="btn-primary btn-sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: review.id, decision: "APPROVE" })}>
                    {review.reason === "RECOVERY" ? "Approve and allow re-enrolment" : "Approve and activate"}
                  </button>
                  <button className="btn-secondary btn-sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: review.id, decision: "REJECT" })}>Reject</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Accounts & access
// ---------------------------------------------------------------------------

function AccountsTab({ users, loading, onDone, onError }: { users: User[]; loading: boolean; onDone: (message: string) => void; onError: (error: unknown) => void }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const verifyEmail = useMutation({
    mutationFn: (id: string) => api(`/admin/users/${id}/verify-email`, { method: "POST" }),
    onSuccess: () => { queryClient.invalidateQueries(); onDone("Email address verified. The student can continue to face enrolment."); },
    onError,
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status, reason }: { id: string; status: "ACTIVE" | "SUSPENDED" | "DISABLED"; reason?: string }) =>
      api(`/admin/users/${id}/status`, { method: "PUT", body: JSON.stringify({ status, reason }) }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries();
      onDone(variables.status === "ACTIVE" ? "Account reactivated." : variables.status === "SUSPENDED" ? "Account suspended and all sessions revoked." : "Account disabled and all sessions revoked.");
    },
    onError,
  });

  const changeStatus = (user: User, status: "ACTIVE" | "SUSPENDED" | "DISABLED") => {
    const reason = window.prompt(`Reason for setting ${user.fullName}'s account to ${status} (optional):`, "");
    if (reason === null) return;
    setStatus.mutate({ id: user.id, status, reason: reason.trim() || undefined });
  };

  const filtered = users.filter((u) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return [u.fullName, u.email, u.studentId || "", u.role].some((value) => value.toLowerCase().includes(q));
  });

  return (
    <section className="card-pad">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="section-title">Accounts & access</h2>
          <p className="muted mt-1 text-xs">Verify email addresses when email delivery is unavailable, and suspend or disable accounts. Suspending or disabling immediately revokes every active session.</p>
        </div>
        <input className="input w-64" placeholder="Search name, ID, email or role" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {loading ? <Spinner /> : !filtered.length ? <EmptyState title="No users found" /> : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr><th className="th">User</th><th className="th">Role</th><th className="th">Email</th><th className="th">Face ID</th><th className="th">Status</th><th className="th">Actions</th></tr></thead>
            <tbody>
              {filtered.map((u) => (
                <tr key={u.id}>
                  <td className="td"><span className="font-medium text-slate-900">{u.fullName}</span><p className="muted text-xs">{u.studentId || "—"}</p></td>
                  <td className="td text-xs">{ROLE_LABELS[u.role] || u.role}</td>
                  <td className="td"><span className="text-xs">{u.email}</span><p className={`text-xs font-semibold ${u.emailVerified ? "text-emerald-700" : "text-amber-700"}`}>{u.emailVerified ? "Verified" : "Not verified"}</p></td>
                  <td className="td"><Badge value={u.faceStatus || "NOT_ENROLLED"} /></td>
                  <td className="td"><Badge value={u.accountStatus || "ACTIVE"} /></td>
                  <td className="td">
                    <div className="flex flex-wrap gap-1.5">
                      {!u.emailVerified && (
                        <button className="rounded-md bg-brand-50 px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-100" disabled={verifyEmail.isPending} onClick={() => verifyEmail.mutate(u.id)}>Verify email</button>
                      )}
                      {u.accountStatus === "ACTIVE" && (
                        <>
                          <button className="rounded-md bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700 hover:bg-amber-100" disabled={setStatus.isPending} onClick={() => changeStatus(u, "SUSPENDED")}>Suspend</button>
                          <button className="rounded-md bg-rose-50 px-2 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100" disabled={setStatus.isPending} onClick={() => changeStatus(u, "DISABLED")}>Disable</button>
                        </>
                      )}
                      {u.accountStatus && u.accountStatus !== "ACTIVE" && (
                        <button className="rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100" disabled={setStatus.isPending} onClick={() => changeStatus(u, "ACTIVE")}>Reactivate</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Security logs
// ---------------------------------------------------------------------------

function LogsTab({ isSuper }: { isSuper: boolean }) {
  const [type, setType] = useState<"auth" | "biometric" | "audit">("auth");
  const logs = useQuery({
    queryKey: ["admin-security-logs", type],
    queryFn: () => api<Array<AuthLog | BioLog | AuditLog>>(`/admin/security/logs?type=${type}&limit=150`),
    refetchInterval: 20000,
  });

  const rows = (logs.data || []) as Array<Record<string, unknown>>;

  return (
    <section className="card-pad">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="section-title">Security & audit logs</h2>
          <p className="muted mt-1 text-xs">Authentication events, biometric verification attempts and administrative audit entries. Refreshes every 20 seconds.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {(["auth", "biometric", ...(isSuper ? ["audit"] : [])] as Array<"auth" | "biometric" | "audit">).map((value) => (
            <button key={value} onClick={() => setType(value)} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${type === value ? "bg-brand-600 text-white" : "border border-slate-300 bg-white text-slate-600"}`}>
              {value === "auth" ? "Authentication" : value === "biometric" ? "Biometric" : "Audit"}
            </button>
          ))}
        </div>
      </div>

      {logs.isLoading ? <Spinner /> : !rows.length ? <EmptyState title="No log entries yet" /> : (
        <div className="overflow-x-auto">
          {type === "auth" && (
            <table className="w-full">
              <thead><tr><th className="th">Time</th><th className="th">Event</th><th className="th">Result</th><th className="th">Detail</th><th className="th">User / identifier</th><th className="th">IP</th></tr></thead>
              <tbody>
                {(rows as unknown as AuthLog[]).map((log) => (
                  <tr key={log.id}>
                    <td className="td whitespace-nowrap text-xs">{formatDate(log.createdAt)} {formatTime(log.createdAt)}</td>
                    <td className="td text-xs font-medium">{log.eventType}</td>
                    <td className="td"><Badge value={log.eventStatus} /></td>
                    <td className="td text-xs">{log.failureCategory || "—"}</td>
                    <td className="td text-xs">{log.user ? `${log.user.fullName} (${log.user.studentId || log.user.email})` : log.identifier || "—"}</td>
                    <td className="td text-xs">{log.ipAddress || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {type === "biometric" && (
            <table className="w-full">
              <thead><tr><th className="th">Time</th><th className="th">Purpose</th><th className="th">Result</th><th className="th">Liveness</th><th className="th">Match</th><th className="th">Distance</th><th className="th">User</th><th className="th">IP</th></tr></thead>
              <tbody>
                {(rows as unknown as BioLog[]).map((log) => (
                  <tr key={log.id}>
                    <td className="td whitespace-nowrap text-xs">{formatDate(log.createdAt)} {formatTime(log.createdAt)}</td>
                    <td className="td text-xs">{log.purpose}</td>
                    <td className="td"><Badge value={log.verificationStatus} /></td>
                    <td className="td text-xs">{log.livenessStatus}</td>
                    <td className="td text-xs">{log.matchResult || "—"}{log.failureCategory ? ` · ${log.failureCategory}` : ""}</td>
                    <td className="td text-xs">{log.distance != null ? log.distance.toFixed(3) : "—"}</td>
                    <td className="td text-xs">{log.user ? `${log.user.fullName} (${log.user.studentId || log.user.email})` : "—"}</td>
                    <td className="td text-xs">{log.ipAddress || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {type === "audit" && (
            <table className="w-full">
              <thead><tr><th className="th">Time</th><th className="th">Action</th><th className="th">Entity</th><th className="th">Actor</th><th className="th">Details</th></tr></thead>
              <tbody>
                {(rows as unknown as AuditLog[]).map((log) => (
                  <tr key={log.id}>
                    <td className="td whitespace-nowrap text-xs">{formatDate(log.createdAt)} {formatTime(log.createdAt)}</td>
                    <td className="td text-xs font-medium">{log.action}</td>
                    <td className="td text-xs">{log.resourceType}{log.resourceId ? ` · ${log.resourceId}` : ""}</td>
                    <td className="td text-xs">{log.actor ? `${log.actor.fullName} (${log.actor.role})` : "System"}</td>
                    <td className="td max-w-xs truncate text-xs">{log.details || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
