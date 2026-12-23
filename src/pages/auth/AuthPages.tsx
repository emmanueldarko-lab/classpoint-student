import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, GraduationCap, Info, ShieldCheck, XCircle } from "lucide-react";
import { useAuth } from "../../lib/auth";
import { api, ApiClientError } from "../../lib/api";
import { ErrorBox } from "../../components/common/Ui";
import { FaceCapture, type FaceEnrolmentResponse } from "../../components/biometric/FaceCapture";
import { PASSWORD_RULES, passwordChecks, passwordPolicyReady } from "../../lib/passwordPolicy";
import type { SessionUser } from "../../../shared/types";

function AuthLayout({ title, subtitle, children, wide = false }: { title: string; subtitle: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-screen">
      <div className="hidden flex-1 flex-col justify-between bg-brand-900 p-12 text-white lg:flex">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10"><GraduationCap size={22} /></div>
          <div>
            <p className="text-lg font-bold tracking-wide">CLASSPOINT</p>
            <p className="text-xs text-brand-200">Smart Attendance System</p>
          </div>
        </div>
        <div className="max-w-lg">
          <h2 className="text-4xl font-bold leading-tight">Accurate Attendance.<br />Verified Identity.<br />Smarter Classrooms.</h2>
          <p className="mt-6 text-brand-100">
            Face-verified identity and GPS-verified presence. Nobody can mark attendance for you with your password alone.
          </p>
        </div>
        <div className="flex items-center gap-2 text-sm text-brand-200"><ShieldCheck size={17} /> Encrypted face templates · Server-side liveness checks · Role-based access</div>
      </div>
      <div className="flex flex-1 items-center justify-center bg-[#f8fbff] px-5 py-10">
        <div className={`w-full ${wide ? "max-w-2xl" : "max-w-md"}`}>
          <div className="mb-8 flex items-center gap-2 lg:hidden">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white"><GraduationCap size={19} /></div>
            <span className="font-bold text-brand-900">CLASSPOINT</span>
          </div>
          <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
          <p className="muted mt-2">{subtitle}</p>
          <div className="card-pad mt-6">{children}</div>
        </div>
      </div>
    </div>
  );
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}

export function PasswordChecklist({ password }: { password: string }) {
  const checks = passwordChecks(password);
  if (!password) return null;
  return (
    <ul className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
      {PASSWORD_RULES.map((rule) => {
        const ok = checks[rule.key];
        return (
          <li key={rule.key} className={`flex items-center gap-1.5 ${ok ? "text-emerald-700" : "text-slate-500"}`}>
            {ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />} {rule.label}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Login (student ID or email + password, optional staff MFA step)
// ---------------------------------------------------------------------------

export function LoginPage({ showRegister = true }: { showRegister?: boolean }) {
  const { user, login, completeMfa } = useAuth();
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [mfaToken, setMfaToken] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/dashboard" replace />;

  const afterLogin = (signedIn: SessionUser) => {
    if (signedIn.role === "STUDENT" && !signedIn.faceEnrolled) {
      navigate("/face-enrolment", { replace: true });
    } else {
      navigate("/dashboard", { replace: true });
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const result = await login(identifier, password);
      if (result.mfaRequired && result.challengeToken) {
        setMfaToken(result.challengeToken);
        setPassword("");
      } else {
        const me = await api<SessionUser>("/auth/me");
        afterLogin(me);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const submitMfa = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const signedIn = await completeMfa(mfaToken, mfaCode.trim());
      afterLogin(signedIn);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  if (mfaToken) {
    return (
      <AuthLayout title="Two-factor verification" subtitle="Enter the 6-digit code from your authenticator app.">
        <form onSubmit={submitMfa} className="space-y-4">
          {error && <ErrorBox message={error} />}
          <div>
            <label className="label">Authentication code</label>
            <input
              className="input tracking-[0.4em]"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ""))}
              required
            />
          </div>
          <button className="btn-primary w-full" disabled={busy || mfaCode.length !== 6}>{busy ? "Verifying…" : "Verify and sign in"}</button>
          <button type="button" className="btn-secondary w-full" onClick={() => { setMfaToken(""); setMfaCode(""); setError(""); }}>Start over</button>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Welcome back" subtitle="Sign in with your Student ID or email address and password.">
      <form onSubmit={submit} className="space-y-4">
        {error && <ErrorBox message={error} />}
        <div>
          <label className="label">Student ID or email address</label>
          <input
            className="input"
            autoComplete="username"
            placeholder="PUIT/23210060 or you@university.edu.gh"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            required
          />
        </div>
        <div>
          <label className="label">Password</label>
          <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        <button className="btn-primary w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <div className="flex justify-between text-sm">
          <Link to="/forgot-password" className="font-medium text-brand-600 hover:underline">Forgot password?</Link>
          {showRegister && <Link to="/register" className="font-medium text-brand-600 hover:underline">Create account</Link>}
        </div>
      </form>
    </AuthLayout>
  );
}

// ---------------------------------------------------------------------------
// Multi-stage student registration
//   details -> email code -> biometric consent + face enrolment -> dashboard
// ---------------------------------------------------------------------------

type Department = { id: string; name: string; code: string };
type Semester = { id: string; name: string; academicYear: string };
type Step = "details" | "email" | "face" | "pending-review";

interface SavedRegistration {
  token: string;
  email: string;
  emailDelivery: string;
  devCode?: string;
}

const STORAGE_KEY = "classpoint_registration_v1";

function loadSaved(): SavedRegistration | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedRegistration;
    return parsed?.token ? parsed : null;
  } catch {
    return null;
  }
}

function saveRegistration(value: SavedRegistration | null) {
  try {
    if (value) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}

const PROGRAMME_OPTIONS = [
  "Computer Science",
  "Information Technology",
  "ISE (Industrial Software Engineering)",
  "Information Systems",
  "Software Engineering",
  "Cybersecurity",
  "Data Science",
  "Computer Engineering",
  "Electrical / Electronics Engineering",
  "Mathematics",
  "Statistics",
  "Actuarial Science",
  "Physics",
  "Business Administration",
  "Accounting",
  "Economics",
  "Project Management",
  "E-Business",
  "Entrepreneurship",
  "Marketing",
  "Communication Studies",
  "Journalism",
  "Graphic Design",
  "Other",
];

const emptyForm = {
  fullName: "", studentId: "", email: "", phone: "", password: "", confirmPassword: "",
  departmentId: "", programme: "", level: "", academicYear: "", semesterId: "",
};

export function RegisterPage() {
  const { user, registerStart, verifyEmail, resendEmail, setSessionUser } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("details");
  const [saved, setSaved] = useState<SavedRegistration | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [semesters, setSemesters] = useState<Semester[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [programmeChoice, setProgrammeChoice] = useState("");
  const [consent, setConsent] = useState(false);
  const [biometricConsent, setBiometricConsent] = useState(false);
  const [code, setCode] = useState("");
  const [emailInfo, setEmailInfo] = useState("");
  const [reviewMessage, setReviewMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const passwordOk = useMemo(() => passwordPolicyReady(form.password), [form.password]);
  const passwordsMatch = form.password.length > 0 && form.password === form.confirmPassword;

  useEffect(() => {
    api<Department[]>("/departments").then(setDepartments).catch(() => setDepartments([]));
    api<Semester[]>("/semesters").then(setSemesters).catch(() => setSemesters([]));
    // If the registration's email was already verified (for example the student
    // verified it earlier and is returning to finish face enrolment), skip
    // straight to the face step. "Code required" just means it is not verified
    // yet, so stay on the email step.
    const resumeAt = (registration: SavedRegistration) => {
      setSaved(registration);
      setStep("email");
      verifyEmail(registration.token, "")
        .then((result) => {
          if (result.next === "FACE_ENROLMENT") setStep("face");
          else if (result.next === "DONE") {
            saveRegistration(null);
            navigate("/login", { replace: true });
          }
        })
        .catch(() => undefined);
    };
    // Resume link, used when a registration was started outside this browser
    // (for example through the API or on another device). The token is the
    // same secret that protects the pending registration; the verification
    // code is only echoed in development builds.
    const params = new URLSearchParams(window.location.search);
    const resumeToken = params.get("resume");
    if (resumeToken) {
      const resumed: SavedRegistration = {
        token: resumeToken,
        email: params.get("email") || "",
        emailDelivery: params.get("delivery") || (import.meta.env.DEV ? "DEV_ECHO" : "EMAIL"),
        devCode: import.meta.env.DEV ? params.get("code") || undefined : undefined,
      };
      saveRegistration(resumed);
      resumeAt(resumed);
      return;
    }
    const previous = loadSaved();
    if (previous) resumeAt(previous);
  }, [verifyEmail, navigate]);

  if (user) return <Navigate to="/dashboard" replace />;

  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: event.target.value }));

  const startOver = () => {
    saveRegistration(null);
    setSaved(null);
    setStep("details");
    setCode("");
    setError("");
    setEmailInfo("");
    setBiometricConsent(false);
    setProgrammeChoice("");
    setForm((f) => ({ ...f, password: "", confirmPassword: "", programme: "" }));
  };

  // ---- Stage 1 + 2: details, password policy, student ID verification -----
  const submitDetails = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    if (!passwordOk) {
      setError("Choose a stronger password that meets all the requirements below.");
      return;
    }
    if (!passwordsMatch) {
      setError("Passwords do not match.");
      return;
    }
    if (!consent) {
      setError("Please confirm that your details are correct and accept the data protection notice.");
      return;
    }
    setBusy(true);
    try {
      const result = await registerStart({ ...form, consent: true });
      const next: SavedRegistration = {
        token: result.registrationToken,
        email: result.email,
        emailDelivery: result.emailDelivery,
        devCode: result.devCode,
      };
      saveRegistration(next);
      setSaved(next);
      setEmailInfo("");
      setStep(result.next === "FACE_ENROLMENT" ? "face" : "email");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  // ---- Stage 3: email verification -----------------------------------------
  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!saved) return;
    setError("");
    setBusy(true);
    try {
      const result = await verifyEmail(saved.token, code.trim());
      if (result.next === "FACE_ENROLMENT") setStep("face");
      else if (result.next === "DONE") {
        saveRegistration(null);
        navigate("/login", { replace: true });
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const checkVerified = async () => {
    if (!saved) return;
    setError("");
    setBusy(true);
    try {
      const result = await verifyEmail(saved.token, "");
      if (result.next === "FACE_ENROLMENT") setStep("face");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    if (!saved) return;
    setError("");
    setBusy(true);
    try {
      const result = await resendEmail(saved.token);
      setEmailInfo(result.message);
      if (result.devCode) {
        const updated = { ...saved, devCode: result.devCode };
        saveRegistration(updated);
        setSaved(updated);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  // ---- Stage 5-7: biometric consent, face enrolment, activation ------------
  const handleEnrolResult = (result: FaceEnrolmentResponse) => {
    if (result.status === "ACTIVE" && result.user) {
      saveRegistration(null);
      setSessionUser(result.user);
      navigate("/dashboard", { replace: true });
      return;
    }
    setReviewMessage(result.message || "Your face capture needs a quick review by the university administrator. You will be notified once your account is activated.");
    setStep("pending-review");
  };

  const steps: Array<{ key: Step; label: string }> = [
    { key: "details", label: "1. Your details" },
    { key: "email", label: "2. Verify email" },
    { key: "face", label: "3. Face enrolment" },
  ];
  const stepIndex = step === "pending-review" ? 3 : steps.findIndex((s) => s.key === step);

  return (
    <AuthLayout
      wide={step === "face"}
      title={step === "pending-review" ? "Enrolment submitted for review" : "Create your student account"}
      subtitle={step === "details"
        ? "Step 1 of 3 — enter your details exactly as they appear in the university register."
        : step === "email"
          ? "Step 2 of 3 — verify your email address."
          : step === "face"
            ? "Step 3 of 3 — consent and enrol your face."
            : "An administrator will review your face capture shortly."}
    >
      <ol className="mb-6 flex flex-wrap items-center gap-2 text-xs">
        {steps.map((item, index) => (
          <li
            key={item.key}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold ${index < stepIndex ? "bg-emerald-50 text-emerald-700" : index === stepIndex ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-500"}`}
          >
            {index < stepIndex ? <CheckCircle2 size={13} /> : null}
            {item.label}
          </li>
        ))}
      </ol>

      {error && <div className="mb-4"><ErrorBox message={error} /></div>}

      {step === "details" && (
        <form onSubmit={submitDetails} className="space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label">Full name</label><input className="input" value={form.fullName} onChange={set("fullName")} autoComplete="name" required /></div>
            <div>
              <label className="label">Student ID</label>
              <input
                className="input"
                value={form.studentId}
                onChange={set("studentId")}
                placeholder="PUIT/23210060"
                pattern="(?:PUIT/)?\d{8,10}"
                title="8 to 10 digits, for example PUIT/23210060 or 23210060"
                required
              />
              <p className="mt-1 text-xs text-slate-500">8–10 digits, with or without the PUIT/ prefix.</p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label">Email address</label><input className="input" type="email" value={form.email} onChange={set("email")} autoComplete="email" required /></div>
            <div><label className="label">Phone number</label><input className="input" type="tel" value={form.phone} onChange={set("phone")} autoComplete="tel" placeholder="e.g. 024 000 0000" required /></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label">Password</label>
              <input className="input" type="password" value={form.password} onChange={set("password")} autoComplete="new-password" required />
            </div>
            <div>
              <label className="label">Confirm password</label>
              <input className="input" type="password" value={form.confirmPassword} onChange={set("confirmPassword")} autoComplete="new-password" required />
            </div>
          </div>
          <PasswordChecklist password={form.password} />
          {form.confirmPassword.length > 0 && !passwordsMatch && <p className="text-xs text-rose-600">Passwords do not match yet.</p>}
          <div>
            <label className="label">Department</label>
            <select className="input" value={form.departmentId} onChange={set("departmentId")}>
              <option value="">Select department</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
            </select>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="label">Programme</label>
              <select
                className="input"
                value={programmeChoice}
                onChange={(e) => {
                  const value = e.target.value;
                  setProgrammeChoice(value);
                  setForm((f) => ({ ...f, programme: value === "Other" ? "" : value }));
                }}
              >
                <option value="">Select programme</option>
                {PROGRAMME_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
              {programmeChoice === "Other" && (
                <input
                  className="input mt-2"
                  value={form.programme}
                  onChange={set("programme")}
                  placeholder="Type your programme"
                  aria-label="Your programme"
                />
              )}
            </div>
            <div><label className="label">Level</label><input className="input" value={form.level} onChange={set("level")} placeholder="e.g. 300" /></div>
            <div><label className="label">Academic year</label><input className="input" value={form.academicYear} onChange={set("academicYear")} placeholder="e.g. 2025/2026" /></div>
          </div>
          <div>
            <label className="label">Semester</label>
            <select className="input" value={form.semesterId} onChange={set("semesterId")}>
              <option value="">Select semester</option>
              {semesters.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.academicYear}</option>)}
            </select>
          </div>
          <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>
              I confirm that the details above are accurate and mine. I understand CLASSPOINT processes my personal data for attendance verification under the
              Ghana Data Protection Act 2012 (Act 843) and the <Link to="/privacy" target="_blank" className="font-semibold text-brand-600 hover:underline">privacy notice</Link>.
            </span>
          </label>
          <button className="btn-primary w-full" disabled={busy || !consent}>{busy ? "Verifying your Student ID…" : "Continue"}</button>
          <p className="text-center text-sm text-slate-600">Already registered? <Link to="/login" className="font-semibold text-brand-600 hover:underline">Sign in</Link></p>
        </form>
      )}

      {step === "email" && saved && (
        <div className="space-y-4">
          <div className="rounded-lg border border-brand-100 bg-brand-50 px-4 py-3 text-sm text-brand-900">
            We sent a 6-digit verification code to <strong>{saved.email}</strong>. The code expires in 15 minutes.
          </div>
          {saved.devCode && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Development mode: email delivery is not configured, so your code is <strong className="tracking-widest">{saved.devCode}</strong>.
            </div>
          )}
          {saved.emailDelivery === "ADMIN_VERIFICATION" && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
              <p className="flex items-center gap-2 font-semibold text-slate-800"><Info size={15} /> Administrator verification</p>
              <p className="mt-1">
                Email delivery is not configured on this deployment, so a university administrator will verify your email address for you.
                Once they have done so, press “I have been verified” to continue to face enrolment.
              </p>
            </div>
          )}
          {emailInfo && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{emailInfo}</div>}
          {saved.emailDelivery === "ADMIN_VERIFICATION" ? (
            <button type="button" className="btn-primary w-full" disabled={busy} onClick={() => void checkVerified()}>
              {busy ? "Checking…" : "I have been verified — continue"}
            </button>
          ) : (
            <form onSubmit={submitCode} className="space-y-4">
              <div>
                <label className="label">Verification code</label>
                <input
                  className="input tracking-[0.4em]"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  required
                />
              </div>
              <button className="btn-primary w-full" disabled={busy || code.length !== 6}>{busy ? "Verifying…" : "Verify email"}</button>
            </form>
          )}
          <div className="flex justify-between text-sm">
            <button type="button" className="font-medium text-brand-600 hover:underline" disabled={busy} onClick={() => void resend()}>Resend code</button>
            <button type="button" className="font-medium text-slate-500 hover:underline" onClick={startOver}>Start over</button>
          </div>
        </div>
      )}

      {step === "face" && saved && (
        <div className="space-y-5">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
            <p className="text-sm font-semibold text-slate-800">Biometric enrolment consent</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>We capture short live frames from your camera to confirm you are a real, present person (you will blink twice, turn your head to the right, then look straight at the camera).</li>
              <li>Your face is converted into an encrypted mathematical template. Photos and videos are <strong>never</strong> stored or uploaded.</li>
              <li>Your template is used only to verify that you — and not someone else — are marking your attendance.</li>
              <li>Access is restricted to authorised university staff. You may request re-enrolment or an assisted verification alternative at any time.</li>
              <li>Processing follows the Ghana Data Protection Act 2012 (Act 843). Read the <Link to="/privacy" target="_blank" className="font-semibold text-brand-600 hover:underline">full privacy notice</Link>.</li>
            </ul>
            <label className="mt-3 flex items-start gap-2 text-xs text-slate-700">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={biometricConsent} onChange={(e) => setBiometricConsent(e.target.checked)} />
              <span>I give my explicit consent to CLASSPOINT processing my facial biometric data for identity verification.</span>
            </label>
          </div>

          {biometricConsent ? (
            <FaceCapture
              purpose="ENROLMENT"
              registrationToken={saved.token}
              consent
              title="Enrol your face"
              description="Follow the three actions on screen. You will blink twice, turn your head to the right, then look straight at the camera."
              startLabel="Start face enrolment"
              onResult={(result) => handleEnrolResult(result as FaceEnrolmentResponse)}
            />
          ) : (
            <p className="text-sm text-slate-500">Tick the consent box above to start face enrolment.</p>
          )}

          <div className="flex justify-between text-sm">
            <span className="text-slate-500">Email verified: <strong>{saved.email}</strong></span>
            <button type="button" className="font-medium text-slate-500 hover:underline" onClick={startOver}>Start over</button>
          </div>
        </div>
      )}

      {step === "pending-review" && (
        <div className="space-y-4">
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p className="font-semibold">Your face capture is being reviewed</p>
            <p className="mt-1">{reviewMessage}</p>
          </div>
          <p className="text-sm text-slate-600">
            This happens when a capture is close to an existing enrolment or needs a quality check. It is not an accusation of fraud. You will receive a notification once an administrator has reviewed it, and you can then sign in normally.
          </p>
          <Link to="/login" className="btn-primary w-full">Go to sign in</Link>
          <button type="button" className="btn-secondary w-full" onClick={startOver}>Register another account</button>
        </div>
      )}
    </AuthLayout>
  );
}

// ---------------------------------------------------------------------------
// Password recovery
// ---------------------------------------------------------------------------

export function ForgotPasswordPage() {
  const [identifier, setIdentifier] = useState("");
  const [result, setResult] = useState("");
  const [devToken, setDevToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const response = await api<{ message: string; devToken?: string | null }>("/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify({ identifier }),
      });
      setResult(response.message);
      setDevToken(response.devToken || "");
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Reset your password" subtitle="Enter your email address or Student ID. If an account matches, we will send reset instructions.">
      <form onSubmit={submit} className="space-y-4">
        {error && <ErrorBox message={error} />}
        {result && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{result}</div>}
        {devToken && (
          <p className="text-xs text-slate-500">
            Local development link: <Link className="break-all font-medium text-brand-600 hover:underline" to={`/reset-password?token=${encodeURIComponent(devToken)}`}>Open reset link</Link>
          </p>
        )}
        <div><label className="label">Email address or Student ID</label><input className="input" placeholder="PUIT/23210060 or you@university.edu.gh" value={identifier} onChange={(e) => setIdentifier(e.target.value)} required /></div>
        <button className="btn-primary w-full" disabled={busy}>{busy ? "Sending…" : "Request reset link"}</button>
        <Link to="/login" className="block text-center text-sm font-medium text-brand-600 hover:underline">Back to sign in</Link>
      </form>
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const token = params.get("token") || "";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    if (!passwordPolicyReady(password)) {
      setError("Choose a password that meets all the requirements below.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      await api("/auth/reset-password", { method: "POST", body: JSON.stringify({ token, password }) });
      setDone(true);
      setTimeout(() => navigate("/login", { replace: true }), 1400);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Choose a new password" subtitle="Choose a strong password you have not used elsewhere. All existing sessions will be signed out.">
      {error && <ErrorBox message={error} />}
      {done ? (
        <p className="text-sm text-emerald-700">Password updated. Redirecting to sign in…</p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {!token && <ErrorBox message="This reset link is missing its token. Request a new link from the forgot password page." />}
          <div><label className="label">New password</label><input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required /></div>
          <PasswordChecklist password={password} />
          <div><label className="label">Confirm new password</label><input className="input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required /></div>
          <button className="btn-primary w-full" disabled={busy || !token}>{busy ? "Updating…" : "Update password"}</button>
        </form>
      )}
    </AuthLayout>
  );
}
