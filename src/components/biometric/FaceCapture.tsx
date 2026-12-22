import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, RefreshCw, ShieldCheck, X } from "lucide-react";
import { api, ApiClientError } from "../../lib/api";
import {
  FaceCaptureError,
  FaceTracker,
  loadFaceApi,
  runGuidedCapture,
  startCamera,
  stopCamera,
  type CaptureProgress,
  type FaceApiModule,
} from "../../lib/faceEngine";
import { FACE_ACTION_LABELS, type FaceAction, type FaceEvidence } from "../../../shared/biometric";
import type { SessionUser } from "../../../shared/types";

export interface FaceEnrolmentResponse {
  status: "ACTIVE" | "PENDING_REVIEW";
  message?: string;
  next?: string;
  user?: SessionUser;
}

export interface FaceVerificationResponse {
  verificationToken: string;
  expiresAt: string;
  similarity: number;
  matchDistance: number;
  livenessScore: number;
}

interface ChallengeResponse {
  challengeId: string;
  nonce: string;
  actions: FaceAction[];
  expiresAt: string;
}

type Phase = "idle" | "preparing" | "capturing" | "submitting" | "done" | "error";

interface FaceCaptureProps {
  purpose: "ENROLMENT" | "ATTENDANCE";
  /** Registration token for first-time enrolment during sign-up. */
  registrationToken?: string;
  /** Attendance session for face verification at attendance time. */
  sessionId?: string;
  /** Biometric consent (required for enrolment). */
  consent?: boolean;
  onResult: (result: FaceEnrolmentResponse | FaceVerificationResponse) => void;
  onCancel?: () => void;
  onError?: (message: string) => void;
  startLabel?: string;
  title?: string;
  description?: string;
}

const ACTION_HINTS: Record<FaceAction, string> = {
  BLINK_TWICE: "Look at the camera and blink twice naturally.",
  BLINK_ONCE: "Look at the camera and blink once naturally.",
  TURN_RIGHT: "Turn your head to the right, then face the camera again.",
  LOOK_STRAIGHT: "Look straight at the camera and hold still.",
};

export function FaceCapture({
  purpose,
  registrationToken,
  sessionId,
  consent,
  onResult,
  onCancel,
  onError,
  startLabel,
  title,
  description,
}: FaceCaptureProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const abortRef = useRef(false);
  const mountedRef = useRef(true);
  const faceapiRef = useRef<FaceApiModule | null>(null);

  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState<CaptureProgress | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current = true;
      stopCamera(streamRef.current, videoRef.current);
      streamRef.current = null;
    };
  }, []);

  const cleanupCamera = useCallback(() => {
    abortRef.current = true;
    stopCamera(streamRef.current, videoRef.current);
    streamRef.current = null;
  }, []);

  const start = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    abortRef.current = false;
    setError("");
    setProgress(null);
    setPhase("preparing");
    try {
      if (!faceapiRef.current) faceapiRef.current = await loadFaceApi();
      if (abortRef.current) return;
      const stream = await startCamera(video);
      streamRef.current = stream;
      if (abortRef.current) {
        stopCamera(stream, video);
        streamRef.current = null;
        return;
      }

      const challenge = await api<ChallengeResponse>("/biometric/challenge", {
        method: "POST",
        body: JSON.stringify({
          purpose,
          ...(registrationToken ? { registrationToken } : {}),
          ...(sessionId ? { sessionId } : {}),
        }),
      });
      if (abortRef.current) return;

      const tracker = new FaceTracker(faceapiRef.current, video, { mirror: true });
      setPhase("capturing");
      let evidence: FaceEvidence;
      try {
        evidence = await runGuidedCapture(tracker, challenge.actions, {
          onProgress: (value) => {
            if (mountedRef.current) setProgress(value);
          },
          shouldAbort: () => abortRef.current,
          minDurationMs: purpose === "ENROLMENT" ? 3800 : 1500,
        });
      } catch (captureError) {
        if (captureError instanceof FaceCaptureError && captureError.code === "ABORTED") return;
        throw captureError;
      }

      if (abortRef.current) return;
      setPhase("submitting");

      let result: FaceEnrolmentResponse | FaceVerificationResponse;
      if (purpose === "ENROLMENT") {
        result = await api<FaceEnrolmentResponse>("/biometric/enrol", {
          method: "POST",
          body: JSON.stringify({
            ...(registrationToken ? { registrationToken } : {}),
            challengeId: challenge.challengeId,
            consent: consent !== false,
            ...evidence,
          }),
        });
      } else {
        result = await api<FaceVerificationResponse>("/biometric/verify", {
          method: "POST",
          body: JSON.stringify({ challengeId: challenge.challengeId, sessionId, ...evidence }),
        });
      }
      if (!mountedRef.current) return;
      cleanupCamera();
      setPhase("done");
      onResult(result);
    } catch (caught) {
      if (!mountedRef.current) return;
      cleanupCamera();
      let message = "Face capture failed. Please try again.";
      if (caught instanceof ApiClientError) {
        message = caught.message;
        if (caught.code === "FACE_MISMATCH") {
          message = `${caught.message} If this keeps happening, use the account recovery option on your Face ID page.`;
        }
      } else if (caught instanceof FaceCaptureError) {
        message = caught.message;
      } else if (caught instanceof Error && caught.message) {
        message = caught.message.includes("fetch") || caught.message.includes("import")
          ? "The face verification component could not be loaded. Check your connection and try again."
          : caught.message;
      }
      setError(message);
      setPhase("error");
      onError?.(message);
    }
  }, [purpose, registrationToken, sessionId, consent, onResult, onError, cleanupCamera]);

  const cancel = () => {
    abortRef.current = true;
    cleanupCamera();
    setPhase("idle");
    setProgress(null);
    onCancel?.();
  };

  const retry = () => {
    setAttempt((value) => value + 1);
    void start();
  };

  const busy = phase === "preparing" || phase === "capturing" || phase === "submitting";
  const actions = progress?.actions || [];
  const activeAction = progress?.action;
  const heading = title || (purpose === "ENROLMENT" ? "Face enrolment" : "Face verification");
  const intro = description || (purpose === "ENROLMENT"
    ? "Your camera is used only for this check. We store an encrypted mathematical face template, never photos or videos."
    : "Look at the camera and follow the on-screen actions to prove it is really you before your location is checked.");

  return (
    <div className="space-y-4" data-attempt={attempt}>
      <div>
        <h3 className="text-base font-bold text-slate-900">{heading}</h3>
        <p className="muted mt-1 text-sm">{intro}</p>
      </div>

      <div className="relative mx-auto aspect-[4/3] w-full max-w-md overflow-hidden rounded-2xl bg-slate-900">
        <video
          ref={videoRef}
          className={`h-full w-full object-cover transition-opacity ${phase === "idle" || phase === "error" ? "opacity-0" : "opacity-100"}`}
          style={{ transform: "scaleX(-1)" }}
          playsInline
          muted
        />

        {/* Face guide oval */}
        {(phase === "capturing" || phase === "preparing") && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className={`h-[76%] w-[54%] rounded-[50%] border-2 ${progress?.faceDetected ? "border-emerald-400" : "border-white/80"} shadow-[0_0_0_9999px_rgba(15,23,42,0.35)]`} />
          </div>
        )}

        {phase === "idle" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-white">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white/10"><Camera size={26} /></div>
            <p className="text-sm text-slate-200">Your camera preview appears here. Nothing is recorded or uploaded.</p>
          </div>
        )}

        {phase === "preparing" && (
          <div className="absolute inset-x-0 bottom-0 bg-slate-900/70 px-4 py-3 text-center text-sm text-white">
            Starting camera and loading the face engine…
          </div>
        )}

        {phase === "capturing" && (
          <div className="absolute inset-x-0 bottom-0 space-y-2 bg-slate-900/75 px-4 py-3 text-white">
            <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-200">
              <span>{activeAction ? FACE_ACTION_LABELS[activeAction] : "Get ready"}</span>
              <span>{actions.length ? `Step ${Math.min(actions.length, (progress?.actionIndex ?? 0) + 1)} of ${actions.length}` : ""}</span>
            </div>
            <p className="text-sm">{progress?.hint || (activeAction ? ACTION_HINTS[activeAction] : "Centre your face in the oval.")}</p>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
              <div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${Math.round((progress?.actionProgress ?? 0) * 100)}%` }} />
            </div>
            {phase === "capturing" && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                <span>
                  {activeAction === "BLINK_TWICE" || activeAction === "BLINK_ONCE"
                    ? `Blinks ${progress?.blinksDone ?? 0}/${progress?.blinksNeeded ?? (activeAction === "BLINK_TWICE" ? 2 : 1)} · Eyes ${Math.round((progress?.eyeOpen ?? 0) * 100)}%`
                    : activeAction === "TURN_RIGHT"
                      ? `Turn ${(progress?.yaw ?? 0).toFixed(2)} rad ${progress?.turnReached ? "✓ now face forward" : "→ right"}`
                      : activeAction === "LOOK_STRAIGHT"
                        ? `Straight frames ${progress?.straightCollected ?? 0}/5`
                        : ""}
                </span>
                <span>{progress?.fps ? `${progress.fps} fps` : ""}</span>
              </div>
            )}
          </div>
        )}

        {phase === "submitting" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-900/75 text-white">
            <RefreshCw size={26} className="animate-spin" />
            <p className="text-sm">Checking your face securely…</p>
          </div>
        )}

        {phase === "done" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-emerald-600/90 text-white">
            <CheckCircle2 size={30} />
            <p className="text-sm font-semibold">Face captured</p>
          </div>
        )}
      </div>

      {phase === "error" && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700" role="alert">
          <p className="font-semibold">Face check not completed</p>
          <p className="mt-1">{error}</p>
        </div>
      )}

      {phase === "capturing" && actions.length > 0 && (
        <ol className="flex flex-wrap items-center justify-center gap-2 text-xs">
          {actions.map((action, index) => {
            const done = index < (progress?.actionIndex ?? 0);
            const current = index === (progress?.actionIndex ?? 0);
            return (
              <li
                key={action}
                className={`flex items-center gap-1.5 rounded-full px-3 py-1 font-medium ${done ? "bg-emerald-50 text-emerald-700" : current ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-500"}`}
              >
                {done ? <CheckCircle2 size={13} /> : <span className="text-[10px] font-bold">{index + 1}</span>}
                {FACE_ACTION_LABELS[action]}
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-wrap items-center justify-center gap-2">
        {phase === "idle" && (
          <button type="button" className="btn-primary" onClick={() => void start()}>
            <Camera size={16} /> {startLabel || (purpose === "ENROLMENT" ? "Start face enrolment" : "Start face verification")}
          </button>
        )}
        {(phase === "error" || phase === "done") && (
          <button type="button" className="btn-primary" onClick={retry}>
            <RefreshCw size={16} /> Try again
          </button>
        )}
        {busy && (
          <button type="button" className="btn-secondary" onClick={cancel}>
            <X size={16} /> Cancel
          </button>
        )}
        {!busy && phase !== "done" && onCancel && (
          <button type="button" className="btn-secondary" onClick={cancel}>
            Close
          </button>
        )}
      </div>

      <p className="flex items-center justify-center gap-1.5 text-center text-xs text-slate-500">
        <ShieldCheck size={13} /> Liveness check: blink and head movement · 1:1 match against your enrolled face · encrypted template
      </p>
    </div>
  );
}
