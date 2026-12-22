import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { KeyRound, Laptop, Lock, ShieldCheck, Smartphone } from "lucide-react";
import { api, ApiClientError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDate, formatTime } from "../lib/format";
import { passwordPolicyReady } from "../lib/passwordPolicy";
import { Badge, EmptyState, ErrorBox, PageHeader, Spinner } from "../components/common/Ui";
import { PasswordChecklist } from "./auth/AuthPages";

type NotificationItem = { id: string; title: string; message: string; type: string; readStatus: boolean; createdAt: string };

export function NotificationsPage() {
  const queryClient = useQueryClient();
  const items = useQuery({ queryKey: ["notifications"], queryFn: () => api<NotificationItem[]>("/notifications"), refetchInterval: 15000 });
  const mark = useMutation({
    mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: "PUT" }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const markAll = useMutation({
    mutationFn: () => api("/notifications/read-all", { method: "PUT" }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <>
      <PageHeader title="Notifications" subtitle="In-app updates from CLASSPOINT." actions={<button className="btn-secondary btn-sm" disabled={markAll.isPending} onClick={() => markAll.mutate()}>Mark all as read</button>} />
      {items.isLoading ? <Spinner /> : !items.data?.length ? <EmptyState title="No notifications yet" /> : (
        <div className="space-y-3">
          {items.data.map((item) => (
            <div key={item.id} className={`card-pad ${item.readStatus ? "" : "border-l-4 border-l-brand-500"}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><p className="font-semibold text-slate-900">{item.title}</p><p className="muted mt-1">{item.message}</p></div>
                <div className="flex items-center gap-2"><Badge value={item.type} /><span className="text-xs text-slate-400">{formatDate(item.createdAt)} {formatTime(item.createdAt)}</span></div>
              </div>
              {!item.readStatus && <button className="mt-3 text-xs font-semibold text-brand-600 hover:underline" onClick={() => mark.mutate(item.id)}>Mark as read</button>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

type AuthSessionItem = {
  id: string;
  sessionIdentifier: string | null;
  deviceInfo: string | null;
  ipAddress: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  current: boolean;
};

function SessionsSection() {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const sessions = useQuery({ queryKey: ["auth-sessions"], queryFn: () => api<AuthSessionItem[]>("/auth/sessions") });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/auth/sessions/${id}`, { method: "DELETE" }),
    onSuccess: () => { setMessage("Session signed out."); setError(""); queryClient.invalidateQueries(); },
    onError: (e) => setError(e instanceof ApiClientError ? e.message : "Could not revoke session."),
  });
  const revokeOthers = useMutation({
    mutationFn: () => api("/auth/sessions/revoke-others", { method: "POST" }),
    onSuccess: () => { setMessage("All other devices have been signed out."); setError(""); queryClient.invalidateQueries(); },
    onError: (e) => setError(e instanceof ApiClientError ? e.message : "Could not revoke sessions."),
  });

  return (
    <section className="card-pad lg:col-span-2">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title flex items-center gap-2"><Laptop size={17} className="text-brand-600" /> Active sessions</h2>
        <button className="btn-secondary btn-sm" disabled={revokeOthers.isPending} onClick={() => revokeOthers.mutate()}>
          <Lock size={14} /> Sign out all other devices
        </button>
      </div>
      {error && <div className="mb-3"><ErrorBox message={error} /></div>}
      {message && <div className="mb-3 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</div>}
      {sessions.isLoading ? <Spinner /> : !sessions.data?.length ? <EmptyState title="No active sessions" /> : (
        <div className="space-y-2">
          {sessions.data.map((session) => (
            <div key={session.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 py-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-800">
                  <Smartphone size={15} className="text-slate-400" />
                  <span className="truncate">{session.deviceInfo || "Unknown device"}</span>
                  {session.current && <Badge value="ACTIVE">This device</Badge>}
                </p>
                <p className="muted mt-1 text-xs">
                  IP {session.ipAddress || "unknown"} · Started {formatDate(session.createdAt)} {formatTime(session.createdAt)} · Last active {session.lastUsedAt ? `${formatDate(session.lastUsedAt)} ${formatTime(session.lastUsedAt)}` : "—"} · Expires {formatDate(session.expiresAt)} {formatTime(session.expiresAt)}
                </p>
              </div>
              <button className="btn-secondary btn-sm" disabled={revoke.isPending} onClick={() => revoke.mutate(session.id)}>
                {session.current ? "Sign out" : "Revoke"}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function MfaSection() {
  const { user, refresh } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  if (user?.role === "STUDENT") return null;

  const begin = async () => {
    setError(""); setMessage(""); setBusy(true);
    try {
      setSetup(await api<{ secret: string; otpauthUrl: string }>("/auth/mfa/setup", { method: "POST" }));
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Could not start MFA setup.");
    } finally { setBusy(false); }
  };

  const enable = async () => {
    setError(""); setBusy(true);
    try {
      await api("/auth/mfa/enable", { method: "POST", body: JSON.stringify({ code: code.trim() }) });
      setSetup(null); setCode(""); setMessage("Two-factor authentication is now enabled for your account.");
      await refresh();
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Could not enable MFA.");
    } finally { setBusy(false); }
  };

  const disable = async () => {
    setError(""); setBusy(true);
    try {
      await api("/auth/mfa/disable", { method: "POST", body: JSON.stringify({ password }) });
      setPassword(""); setMessage("Two-factor authentication has been disabled.");
      await refresh();
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Could not disable MFA.");
    } finally { setBusy(false); }
  };

  return (
    <section className="card-pad lg:col-span-2">
      <h2 className="section-title mb-3 flex items-center gap-2"><ShieldCheck size={17} className="text-brand-600" /> Two-factor authentication (staff accounts)</h2>
      {error && <div className="mb-3"><ErrorBox message={error} /></div>}
      {message && <div className="mb-3 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</div>}
      {user?.mfaEnabled ? (
        <div className="space-y-3">
          <p className="text-sm text-emerald-700">Two-factor authentication is <strong>enabled</strong>. Signing in requires your password and a code from your authenticator app.</p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1">
              <label className="label">Confirm your password to disable MFA</label>
              <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </div>
            <button className="btn-danger" disabled={!password || busy} onClick={() => void disable()}>Disable MFA</button>
          </div>
        </div>
      ) : setup ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-700">Add this account to your authenticator app (Google Authenticator, Authy, 1Password, etc.) using the setup key below, then enter the 6-digit code it shows.</p>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Setup key</p>
            <code className="mt-1 block break-all text-base font-semibold tracking-widest text-slate-900">{setup.secret}</code>
            <a href={setup.otpauthUrl} className="mt-2 inline-block text-xs font-medium text-brand-600 hover:underline">Open in authenticator app</a>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-44">
              <label className="label">6-digit code</label>
              <input className="input tracking-[0.4em]" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            </div>
            <button className="btn-primary" disabled={code.length !== 6 || busy} onClick={() => void enable()}>Enable MFA</button>
            <button className="btn-secondary" onClick={() => setSetup(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="muted max-w-xl text-sm">Protect your staff account with a time-based one-time code in addition to your password. Strongly recommended for course representatives and administrators.</p>
          <button className="btn-primary" disabled={busy} onClick={() => void begin()}>Set up MFA</button>
        </div>
      )}
    </section>
  );
}

export function ProfilePage() {
  const { user, refresh } = useAuth();
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [profile, setProfile] = useState({ fullName: user?.fullName || "", programme: user?.programme || "", level: user?.level || "", academicYear: user?.academicYear || "" });
  const [passwords, setPasswords] = useState({ currentPassword: "", newPassword: "" });

  const saveProfile = useMutation({
    mutationFn: () => api("/profile", { method: "PUT", body: JSON.stringify(profile) }),
    onSuccess: async () => { await refresh(); queryClient.invalidateQueries(); setMessage("Profile updated."); setError(""); },
    onError: (e) => setError(e instanceof ApiClientError ? e.message : "Could not save profile."),
  });
  const savePassword = useMutation({
    mutationFn: () => api("/auth/change-password", { method: "POST", body: JSON.stringify(passwords) }),
    onSuccess: () => { setPasswords({ currentPassword: "", newPassword: "" }); setMessage("Password updated. Other devices have been signed out."); setError(""); queryClient.invalidateQueries(); },
    onError: (e) => setError(e instanceof ApiClientError ? e.message : "Could not update password."),
  });

  const canSavePassword = passwords.currentPassword.length > 0 && passwordPolicyReady(passwords.newPassword) && !savePassword.isPending;

  return (
    <>
      <PageHeader title="Profile & security" subtitle="Keep your personal details, password, sessions and sign-in protection up to date." />
      {error && <ErrorBox message={error} />}
      {message && <div className="mb-5 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</div>}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card-pad">
          <h2 className="section-title mb-4">Personal details</h2>
          <div className="space-y-3">
            <div><label className="label">Full name</label><input className="input" value={profile.fullName} onChange={(e) => setProfile({ ...profile, fullName: e.target.value })} /></div>
            <div><label className="label">Student ID</label><input className="input" value={user?.studentId || "—"} disabled /></div>
            <div><label className="label">Email</label><input className="input" value={user?.email || ""} disabled /></div>
            <div><label className="label">Programme</label><input className="input" value={profile.programme} onChange={(e) => setProfile({ ...profile, programme: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label">Level</label><input className="input" value={profile.level} onChange={(e) => setProfile({ ...profile, level: e.target.value })} /></div>
              <div><label className="label">Academic year</label><input className="input" value={profile.academicYear} onChange={(e) => setProfile({ ...profile, academicYear: e.target.value })} /></div>
            </div>
            <button className="btn-primary" disabled={saveProfile.isPending} onClick={() => saveProfile.mutate()}>Save profile</button>
          </div>
          {user?.role === "STUDENT" && (
            <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <p className="font-semibold text-slate-800">Face ID</p>
              <p className="muted mt-1 text-xs">{user.faceEnrolled ? "Your face template is active. Manage or re-enrol it from the Face ID page." : "Face enrolment is required before marking attendance."}</p>
              <Link to="/face-enrolment" className="mt-2 inline-block text-xs font-semibold text-brand-600 hover:underline">Open Face ID settings</Link>
            </div>
          )}
        </section>
        <section className="card-pad">
          <h2 className="section-title mb-4 flex items-center gap-2"><KeyRound size={17} className="text-brand-600" /> Change password</h2>
          <div className="space-y-3">
            <div><label className="label">Current password</label><input className="input" type="password" value={passwords.currentPassword} onChange={(e) => setPasswords({ ...passwords, currentPassword: e.target.value })} autoComplete="current-password" /></div>
            <div>
              <label className="label">New password</label>
              <input className="input" type="password" value={passwords.newPassword} onChange={(e) => setPasswords({ ...passwords, newPassword: e.target.value })} autoComplete="new-password" />
              <PasswordChecklist password={passwords.newPassword} />
            </div>
            <button className="btn-secondary" disabled={!canSavePassword} onClick={() => savePassword.mutate()}>Update password</button>
            <p className="muted text-xs">Changing your password signs out every other device.</p>
          </div>
        </section>
        <SessionsSection />
        <MfaSection />
      </div>
    </>
  );
}

type Correction = {
  id: string; status: string; reason: string; requestedStatus: string;
  student: { fullName: string; studentId: string | null };
  attendanceRecord: { course: { courseCode: string }; attendanceDate: string; status: string };
};

export function CorrectionReviewPage() {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const items = useQuery({ queryKey: ["corrections"], queryFn: () => api<Correction[]>("/corrections?status=PENDING") });
  const review = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: string }) => api(`/corrections/${id}/review`, { method: "PUT", body: JSON.stringify({ decision, note: decision === "APPROVED" ? "Approved by authorised reviewer" : "Rejected by authorised reviewer" }) }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (e) => setError(e instanceof ApiClientError ? e.message : "Could not review request."),
  });
  return (
    <>
      <PageHeader title="Correction requests" subtitle="Review attendance corrections submitted by students." />
      {error && <ErrorBox message={error} />}
      {items.isLoading ? <Spinner /> : !items.data?.length ? <EmptyState title="No pending requests" /> : (
        <div className="space-y-3">
          {items.data.map((item) => (
            <div key={item.id} className="card-pad">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><p className="font-semibold">{item.student.studentId || item.student.fullName} · {item.attendanceRecord.course.courseCode}</p><p className="muted mt-1">{formatDate(item.attendanceRecord.attendanceDate)} · current: {item.attendanceRecord.status} · requested: {item.requestedStatus}</p></div>
                <Badge value={item.status} />
              </div>
              <p className="mt-3 text-sm text-slate-700">{item.reason}</p>
              <div className="mt-4 flex gap-2">
                <button className="btn-primary btn-sm" disabled={review.isPending} onClick={() => review.mutate({ id: item.id, decision: "APPROVED" })}>Approve</button>
                <button className="btn-secondary btn-sm" disabled={review.isPending} onClick={() => review.mutate({ id: item.id, decision: "REJECTED" })}>Reject</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

const PRIVACY_SECTIONS: Array<{ title: string; body: string[] }> = [
  {
    title: "Who we are and what this notice covers",
    body: [
      "CLASSPOINT is the attendance platform used by your university to record lecture attendance. This notice explains how we process your personal data and, in particular, your facial biometric data, in line with the Ghana Data Protection Act 2012 (Act 843).",
    ],
  },
  {
    title: "Data we process",
    body: [
      "Identity and contact data: full name, student ID, university email address, phone number, department, programme, level, academic year and semester.",
      "Authentication data: a salted Argon2id password hash (never your password), one-time verification codes, multi-factor secrets for staff accounts, active sessions (device summary, IP address, timestamps) and sign-in / security logs.",
      "Biometric data: during enrolment you complete a guided liveness check (blink twice, turn your head to the right, look straight at the camera). Your device converts the live frames into a 128-number mathematical face template. Only that template is stored, encrypted with AES-256-GCM. Raw photos and videos are never stored or uploaded.",
      "Location data: at the moment you mark attendance, your device's GPS coordinates and accuracy are sent to confirm you are inside the classroom geofence. Location is only requested after your face has been verified.",
    ],
  },
  {
    title: "Why we process it and our lawful basis",
    body: [
      "We process identity, authentication and location data to operate your account and verify attendance (performance of the university's legitimate academic function).",
      "We process facial biometric data only with your explicit consent, given before enrolment and recorded with a timestamp. You can withdraw consent at any time, but because attendance identity verification is mandatory, you will then need to use the authorised alternative verification route below.",
      "We do not use your biometric data for marketing, profiling, surveillance or any purpose other than verifying your identity for your own attendance.",
    ],
  },
  {
    title: "How your biometric data is protected",
    body: [
      "Face detection, landmark analysis and matching run on your own device. The server issues a single-use liveness challenge and independently re-checks every sample before accepting it.",
      "Templates are encrypted at rest and are never returned by any API, not even to administrators. Only the comparison result is stored.",
      "Your live face is compared one-to-one with the template enrolled on your own account. Duplicate enrolment is checked server-side; a confident duplicate is rejected without revealing whose face it matches, and an uncertain match is sent for human review rather than treated as fraud.",
      "Access is restricted to authorised university administrators and super administrators, and every enrolment, verification, review and administrative action is recorded in an audit log.",
    ],
  },
  {
    title: "Retention",
    body: [
      "Biometric templates are kept while your student account is active and for as long as needed to meet academic attendance record requirements. When a template is replaced, the previous template is revoked and no longer used.",
      "Authentication and biometric verification logs are kept for security monitoring and dispute resolution. Verification tokens and challenges expire within minutes; verification codes expire within 15 minutes.",
      "Failed face verification never suspends your account. You may request re-enrolment, submit a recovery request, or ask your course representative for an authorised assisted attendance.",
    ],
  },
  {
    title: "Your rights under Act 843",
    body: [
      "You have the right to be informed about how your data is used, to access your personal data, to request correction of inaccurate data, to object to or withdraw consent for biometric processing, and to complain to the Data Protection Commission of Ghana.",
      "To exercise these rights, contact your university administrator. You can view your sessions, revoke devices and change your password from Profile & security at any time.",
    ],
  },
  {
    title: "Alternative verification",
    body: [
      "If you cannot verify your face (for example due to injury, lighting or camera problems), submit a recovery request on your Face ID page or contact your course representative, who can record an authorised assisted attendance after confirming your identity in person.",
    ],
  },
];

export function PrivacyPage({ insideApp = false }: { insideApp?: boolean }) {
  const content = (
    <>
      {!insideApp && <PageHeader title="Privacy & biometric data notice" subtitle="How CLASSPOINT protects your personal data and facial biometrics — Ghana Data Protection Act 2012 (Act 843)." />}
      <div className="space-y-4">
        {PRIVACY_SECTIONS.map((section) => (
          <section key={section.title} className="card-pad">
            <h2 className="section-title mb-2">{section.title}</h2>
            <div className="space-y-2 text-sm leading-relaxed text-slate-700">
              {section.body.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
            </div>
          </section>
        ))}
      </div>
    </>
  );

  if (insideApp) {
    return (
      <>
        <PageHeader title="Privacy & biometric data notice" subtitle="How CLASSPOINT protects your personal data and facial biometrics — Ghana Data Protection Act 2012 (Act 843)." />
        {content}
      </>
    );
  }
  return (
    <div className="min-h-screen bg-[#f8fbff] px-4 py-10 sm:px-8">
      <div className="mx-auto max-w-3xl">
        <div className="mb-6 flex items-center justify-between">
          <Link to="/login" className="text-sm font-semibold text-brand-600 hover:underline">← Back to sign in</Link>
        </div>
        {content}
      </div>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f8fbff] px-5 text-center">
      <div>
        <p className="text-5xl font-bold text-brand-600">404</p>
        <h1 className="mt-3 text-xl font-semibold text-slate-900">Page not found</h1>
        <p className="muted mt-2">The page you requested does not exist.</p>
        <Link to="/dashboard" className="btn-primary mt-5 inline-flex">Go to dashboard</Link>
      </div>
    </div>
  );
}
