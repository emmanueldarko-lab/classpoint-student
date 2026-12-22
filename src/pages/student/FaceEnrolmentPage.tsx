import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, LifeBuoy, ScanFace, ShieldCheck } from "lucide-react";
import { api, ApiClientError } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { formatDate, formatTime } from "../../lib/format";
import { EmptyState, ErrorBox, PageHeader, Spinner } from "../../components/common/Ui";
import { FaceCapture, type FaceEnrolmentResponse } from "../../components/biometric/FaceCapture";

interface BiometricStatus {
  enrolled: boolean;
  enrolmentStatus: string;
  provider: string | null;
  enrolledAt: string | null;
  lastVerifiedAt: string | null;
  consentAt: string | null;
  emailVerified: boolean;
  pendingReview: boolean;
  pendingReason: string | null;
}

export function FaceEnrolmentPage() {
  const { user, refresh } = useAuth();
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: ["biometric-status"], queryFn: () => api<BiometricStatus>("/biometric/status") });
  const [consent, setConsent] = useState(false);
  const [showCapture, setShowCapture] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [recoveryReason, setRecoveryReason] = useState("");
  const [recoveryBusy, setRecoveryBusy] = useState(false);

  const enrolled = status.data?.enrolled ?? user?.faceEnrolled ?? false;
  const pending = status.data?.pendingReview ?? false;
  const pendingReason = status.data?.pendingReason || "";

  const handleResult = async (result: FaceEnrolmentResponse) => {
    setError("");
    if (result.status === "ACTIVE") {
      setMessage(result.message || "Face enrolment completed successfully.");
      setShowCapture(false);
      setConsent(false);
    } else {
      setMessage(result.message || "Your face capture was submitted for administrator review.");
      setShowCapture(false);
      setConsent(false);
    }
    await refresh();
    await queryClient.invalidateQueries();
  };

  const submitRecovery = async () => {
    setError("");
    setMessage("");
    setRecoveryBusy(true);
    try {
      const response = await api<{ message: string }>("/biometric/recovery-request", {
        method: "POST",
        body: JSON.stringify({ reason: recoveryReason.trim() }),
      });
      setMessage(response.message);
      setRecoveryReason("");
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Could not send your request.");
    } finally {
      setRecoveryBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Face ID & identity verification"
        subtitle="Your face confirms that you — and nobody else — are marking your attendance."
        actions={<Link to="/privacy" target="_blank" rel="noreferrer" className="btn-secondary btn-sm"><ShieldCheck size={15} /> Privacy notice</Link>}
      />

      {error && <div className="mb-4"><ErrorBox message={error} /></div>}
      {message && <div className="mb-5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{message}</div>}

      {status.isLoading ? <Spinner /> : (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="card-pad">
            <h2 className="section-title mb-4">Enrolment status</h2>
            {enrolled ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
                <p className="flex items-center gap-2 font-bold"><CheckCircle2 size={17} /> Face ID is active</p>
                <p className="mt-1">Your encrypted face template is stored securely and used only to verify your identity at attendance.</p>
                <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-emerald-800">
                  <div><dt className="font-semibold uppercase tracking-wide">Enrolled</dt><dd>{status.data?.enrolledAt ? `${formatDate(status.data.enrolledAt)} ${formatTime(status.data.enrolledAt)}` : "—"}</dd></div>
                  <div><dt className="font-semibold uppercase tracking-wide">Last verified</dt><dd>{status.data?.lastVerifiedAt ? `${formatDate(status.data.lastVerifiedAt)} ${formatTime(status.data.lastVerifiedAt)}` : "Not yet used"}</dd></div>
                  <div><dt className="font-semibold uppercase tracking-wide">Consent recorded</dt><dd>{status.data?.consentAt ? formatDate(status.data.consentAt) : "—"}</dd></div>
                  <div><dt className="font-semibold uppercase tracking-wide">Processing</dt><dd>On-device · encrypted template</dd></div>
                </dl>
              </div>
            ) : (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <p className="flex items-center gap-2 font-bold"><AlertTriangle size={17} /> Face ID is not set up yet</p>
                <p className="mt-1">Enrol your face once. You will need it every time you mark attendance, so nobody can mark attendance for you with your password alone.</p>
              </div>
            )}

            {pending && (
              <div className="mt-3 rounded-lg border border-brand-200 bg-brand-50 p-4 text-sm text-brand-900">
                <p className="font-semibold">Waiting for administrator approval</p>
                <p className="mt-1">
                  {pendingReason === "RE_ENROLMENT"
                    ? "Your new face capture is awaiting approval. Your previous face reference stays active until an administrator approves the change."
                    : pendingReason === "RECOVERY"
                      ? "Your recovery request is with the university administrator. If it is approved, your old face reference is reset and you can enrol your face again here."
                      : "Your face capture is awaiting a manual review. This is not a fraud flag; you will be notified once it is checked."}
                </p>
              </div>
            )}

            {!enrolled && !pending && (
              <div className="mt-5 space-y-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                  <p className="text-sm font-semibold text-slate-800">Biometric consent</p>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    <li>Short live frames from your camera are analysed on your device; you will blink twice, turn your head to the right and look straight at the camera.</li>
                    <li>Only an encrypted mathematical template is stored — never photos or videos.</li>
                    <li>Your template is used only to verify your identity for attendance. Processing follows the Ghana Data Protection Act 2012 (Act 843).</li>
                    <li>You can ask for re-enrolment or an assisted verification alternative at any time.</li>
                  </ul>
                  <label className="mt-3 flex items-start gap-2 text-xs text-slate-700">
                    <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                    <span>I give my explicit consent to CLASSPOINT processing my facial biometric data for identity verification.</span>
                  </label>
                </div>
                {consent && !showCapture && (
                  <button type="button" className="btn-primary" onClick={() => { setShowCapture(true); setMessage(""); }}>
                    <ScanFace size={16} /> Start face enrolment
                  </button>
                )}
                {showCapture && (
                  <FaceCapture
                    purpose="ENROLMENT"
                    consent
                    title="Enrol your face"
                    description="Follow the three actions on screen: blink twice, turn your head to the right, then look straight at the camera."
                    startLabel="Start face enrolment"
                    onResult={(value) => void handleResult(value as FaceEnrolmentResponse)}
                    onCancel={() => setShowCapture(false)}
                  />
                )}
              </div>
            )}

            {enrolled && !pending && (
              <div className="mt-5 space-y-3">
                {!showCapture ? (
                  <>
                    <p className="muted text-sm">
                      Need to update your face reference (for example after a significant appearance change)? Re-enrolment requires administrator approval and re-runs duplicate identity checks. Your current template stays active until the change is approved.
                    </p>
                    <button type="button" className="btn-secondary" onClick={() => { setShowCapture(true); setMessage(""); }}>
                      <ScanFace size={16} /> Request face re-enrolment
                    </button>
                  </>
                ) : (
                  <div className="space-y-3">
                    <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                      <span>I consent to replacing my face reference. I understand an administrator must approve the change before it becomes active.</span>
                    </label>
                    {consent && (
                      <FaceCapture
                        purpose="ENROLMENT"
                        consent
                        title="Re-enrol your face"
                        description="Follow the three actions on screen. Your new capture will be reviewed by an administrator."
                        startLabel="Start re-enrolment"
                        onResult={(value) => void handleResult(value as FaceEnrolmentResponse)}
                        onCancel={() => setShowCapture(false)}
                      />
                    )}
                    {!consent && <button type="button" className="btn-secondary btn-sm" onClick={() => setShowCapture(false)}>Cancel</button>}
                  </div>
                )}
              </div>
            )}
          </section>

          <div className="space-y-6">
            <section className="card-pad">
              <h2 className="section-title mb-3 flex items-center gap-2"><LifeBuoy size={17} className="text-brand-600" /> Cannot verify your face?</h2>
              <p className="muted text-sm">
                If your face cannot be verified (for example due to an injury, lighting or camera problems), send a recovery request to the university administrator.
                A failed face check never suspends your account. Your course representative can also record an authorised assisted attendance for you.
              </p>
              <div className="mt-4 space-y-3">
                <div>
                  <label className="label">What is the problem?</label>
                  <textarea
                    className="input min-h-24"
                    value={recoveryReason}
                    onChange={(e) => setRecoveryReason(e.target.value)}
                    placeholder="Describe what happened so the administrator can help."
                    minLength={5}
                    maxLength={500}
                  />
                </div>
                <button type="button" className="btn-secondary" disabled={recoveryReason.trim().length < 5 || recoveryBusy} onClick={() => void submitRecovery()}>
                  {recoveryBusy ? "Sending…" : "Send recovery request"}
                </button>
              </div>
            </section>

            <section className="card-pad">
              <h2 className="section-title mb-3 flex items-center gap-2"><ShieldCheck size={17} className="text-brand-600" /> How your biometric data is protected</h2>
              <ul className="muted list-disc space-y-2 pl-5 text-sm">
                <li>Face capture runs on your device; raw images and videos are never stored or uploaded.</li>
                <li>Only an encrypted mathematical face template is kept, and it cannot be retrieved through any public API.</li>
                <li>Your face is only ever compared 1:1 with the template enrolled on your own account.</li>
                <li>Every enrolment and verification attempt is recorded in an audit log reviewed by authorised staff.</li>
                <li>We follow the Ghana Data Protection Act 2012 (Act 843). Read the <Link to="/privacy" target="_blank" rel="noreferrer" className="font-semibold text-brand-600 hover:underline">privacy notice</Link>.</li>
              </ul>
            </section>
          </div>
        </div>
      )}

      {!status.isLoading && !status.data && !enrolled && (
        <EmptyState title="Status unavailable" message="Refresh the page to try loading your face enrolment status again." />
      )}
    </>
  );
}
