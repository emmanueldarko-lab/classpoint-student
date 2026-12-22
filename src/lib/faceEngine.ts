// On-device face capture engine.
//
// Detection, landmark analysis and 128-d descriptors run entirely in the
// browser with @vladmandic/face-api (loaded lazily so the main bundle stays
// small). The server issues the action sequence, re-evaluates every sample
// (pose, blink, motion, framing, quality) and only stores encrypted templates.
import type {
  FaceAction,
  FaceEvidence,
  FaceSample,
} from "../../shared/biometric";

type FaceApiModule = typeof import("@vladmandic/face-api/dist/face-api.esm.js");

/** Server-side quality/pose limits, mirrored here so the capture UI only
 *  submits frames the server will accept. */
export const FACE_LIMITS = {
  straightYaw: 0.17,
  straightPitch: 0.24,
  minFaceWidth: 0.18,
  centerX: [0.32, 0.68] as const,
  centerY: [0.28, 0.72] as const,
  brightness: [35, 238] as const,
  minSharpness: 15,
  turnReach: 0.25, // client margin above the server's 0.22 rad requirement
  turnReturn: 0.15,
  // Eye-openness thresholds on the normalised scale (0 closed, 1 open).
  // Deliberately sensitive: a small/partial blink drops the score to <= 0.5.
  eyeOpen: 0.65,
  eyeClosed: 0.5,
  eyeWide: 0.75,
};

export const MODEL_URI = "/models/face";

let faceApiPromise: Promise<FaceApiModule> | null = null;

/** Loads the face-api bundle and the three model files once per page. */
export function loadFaceApi(): Promise<FaceApiModule> {
  if (!faceApiPromise) {
    faceApiPromise = (async () => {
      const mod = (await import("@vladmandic/face-api/dist/face-api.esm.js")) as unknown as FaceApiModule & { default?: FaceApiModule };
      const faceapi = ((mod as { default?: FaceApiModule }).default?.nets ? mod.default : mod) as FaceApiModule;
      const tf = faceapi.tf as unknown as { setBackend(name: string): Promise<boolean>; ready(): Promise<void> };
      // setBackend resolves false (rather than throwing) when a backend is
      // unavailable, so check the result before falling back to CPU.
      let webgl = false;
      try {
        webgl = await tf.setBackend("webgl");
      } catch {
        webgl = false;
      }
      if (!webgl) {
        try {
          await tf.setBackend("cpu");
        } catch {
          /* tfjs picks its own default backend */
        }
      }
      await tf.ready();
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URI),
        faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URI),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URI),
      ]);
      return faceapi;
    })().catch((error) => {
      faceApiPromise = null;
      throw error;
    });
  }
  return faceApiPromise;
}

export interface FrameMetrics {
  /** Head yaw in radians, display space (positive = nose points to the right of the preview). */
  yaw: number;
  /** Head pitch in radians (positive = looking down). */
  pitch: number;
  /** Normalised eye openness 0 (closed) .. 1 (open). */
  eyeOpen: number;
  /** Raw eye aspect ratio (for diagnostics). */
  ear: number;
  faceWidth: number;
  centerX: number;
  centerY: number;
  brightness: number;
  sharpness: number;
  frameHash: string;
}

export interface FrameResult {
  faceDetected: boolean;
  metrics: FrameMetrics | null;
  /** Face is large enough, centred, well lit and sharp (pose not checked). */
  qualityOk: boolean;
  /** qualityOk plus a straight, level head pose. */
  straightOk: boolean;
  /** Human-readable guidance for the current frame. */
  hint: string;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits: number) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function eyeCentre(points: Array<{ x: number; y: number }>, indexes: number[]) {
  let x = 0;
  let y = 0;
  for (const i of indexes) {
    x += points[i].x;
    y += points[i].y;
  }
  return { x: x / indexes.length, y: y / indexes.length };
}

/** Eye aspect ratio from the 6 landmark points of one eye. */
function eyeAspectRatio(points: Array<{ x: number; y: number }>, indexes: number[]) {
  const [p1, p2, p3, p4, p5, p6] = indexes.map((i) => points[i]);
  const horizontal = distance(p1, p4);
  if (horizontal <= 0.0001) return 0.3;
  const vertical = distance(p2, p6) + distance(p3, p5);
  return vertical / (2 * horizontal);
}

const LEFT_EYE = [36, 37, 38, 39, 40, 41];
const RIGHT_EYE = [42, 43, 44, 45, 46, 47];

export function euclideanDistance(a: number[], b: number[]) {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

function fnv1a(bytes: Uint8ClampedArray) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Stateful per-capture analyser. Keeps the adaptive eye-openness baseline and
 * reusable offscreen canvases, and never stores any image data.
 */
export class FaceTracker {
  private readonly faceapi: FaceApiModule;
  private readonly video: HTMLVideoElement;
  private readonly mirror: boolean;
  private readonly cropCanvas: HTMLCanvasElement;
  private readonly cropCtx: CanvasRenderingContext2D;
  private readonly hashCanvas: HTMLCanvasElement;
  private readonly hashCtx: CanvasRenderingContext2D;
  /** Adaptive open-eye reference (0 until the first frame). */
  private eyeOpenRef = 0;
  /** Landmark detection task of the last frame; the descriptor is computed lazily. */
  private lastTask: { withFaceDescriptor(): Promise<{ descriptor?: Float32Array } | undefined> } | null = null;

  constructor(faceapi: FaceApiModule, video: HTMLVideoElement, options: { mirror?: boolean } = {}) {
    this.faceapi = faceapi;
    this.video = video;
    this.mirror = options.mirror !== false;
    this.cropCanvas = document.createElement("canvas");
    this.cropCanvas.width = 128;
    this.cropCanvas.height = 128;
    this.cropCtx = this.cropCanvas.getContext("2d", { willReadFrequently: true })!;
    this.hashCanvas = document.createElement("canvas");
    this.hashCanvas.width = 24;
    this.hashCanvas.height = 18;
    this.hashCtx = this.hashCanvas.getContext("2d", { willReadFrequently: true })!;
  }

  reset() {
    this.eyeOpenRef = 0;
    this.lastTask = null;
  }

  /** Active TensorFlow.js backend ("webgl" or "cpu"), for diagnostics. */
  get backend(): string {
    const tf = this.faceapi.tf as unknown as { getBackend?: () => string };
    try {
      return tf.getBackend?.() || "";
    } catch {
      return "";
    }
  }

  /**
   * Analyses one live frame: face box, landmarks, pose and eye openness.
   * Only the lightweight detector + landmark models run here so the loop stays
   * fast enough to catch a natural blink; the 128-d descriptor is computed on
   * demand with descriptor() for the few frames that are kept as evidence.
   */
  async analyze(): Promise<FrameResult> {
    const video = this.video;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh || video.readyState < 2) {
      return { faceDetected: false, metrics: null, qualityOk: false, straightOk: false, hint: "Starting camera…" };
    }

    const { faceapi } = this;
    const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 256, scoreThreshold: 0.35 });
    let task: { withFaceDescriptor(): Promise<{ descriptor?: Float32Array } | undefined> } | null = null;
    let detection: any;
    try {
      task = faceapi.detectSingleFace(video, options).withFaceLandmarks() as unknown as typeof task;
      detection = await task;
    } catch {
      detection = undefined;
      task = null;
    }

    if (!detection || !detection.landmarks) {
      this.lastTask = null;
      return { faceDetected: false, metrics: null, qualityOk: false, straightOk: false, hint: "Keep your whole face inside the oval." };
    }

    const points: Array<{ x: number; y: number }> = detection.landmarks.positions.map((p: { x: number; y: number }) => ({ x: p.x, y: p.y }));
    const box = detection.detection?.box || { x: 0, y: 0, width: 0, height: 0 };
    if (points.length < 68 || box.width <= 0) {
      this.lastTask = null;
      return { faceDetected: false, metrics: null, qualityOk: false, straightOk: false, hint: "Keep your whole face inside the oval." };
    }
    this.lastTask = task;

    // --- Pose from landmarks -------------------------------------------------
    const leftEye = eyeCentre(points, LEFT_EYE);
    const rightEye = eyeCentre(points, RIGHT_EYE);
    const eyeMid = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };
    const eyeDist = Math.max(1, distance(leftEye, rightEye));
    const nose = points[30];
    const dx = nose.x - eyeMid.x;
    // Mirror the horizontal axis when the preview is mirrored so that the
    // sign of yaw matches what the student sees on screen.
    const yawRaw = Math.atan2(dx, eyeDist * 0.85);
    const yaw = clamp(this.mirror ? -yawRaw : yawRaw, -1.3, 1.3);
    // Positive pitch = looking down (nose tip approaches the eye line).
    const noseDrop = (nose.y - eyeMid.y) / eyeDist;
    const pitch = clamp(Math.atan2(0.78 - noseDrop, 1) * 0.9, -0.9, 0.9);

    // --- Eye openness (adaptive baseline) ------------------------------------
    // The baseline converges within a few open-eye frames and only drifts down
    // slowly afterwards, so a blink never drags the reference down with it.
    const ear = (eyeAspectRatio(points, LEFT_EYE) + eyeAspectRatio(points, RIGHT_EYE)) / 2;
    if (this.eyeOpenRef <= 0) this.eyeOpenRef = clamp(ear, 0.16, 0.55);
    else if (ear > this.eyeOpenRef) this.eyeOpenRef = clamp(this.eyeOpenRef * 0.6 + ear * 0.4, 0.16, 0.55);
    else this.eyeOpenRef = clamp(this.eyeOpenRef * 0.995 + ear * 0.005, 0.16, 0.55);
    const closedRef = this.eyeOpenRef * 0.72;
    const eyeOpen = clamp((ear - closedRef) / Math.max(0.03, this.eyeOpenRef - closedRef), 0, 1);

    // --- Framing -------------------------------------------------------------
    const faceWidth = box.width / vw;
    const rawCenterX = (box.x + box.width / 2) / vw;
    const centerX = this.mirror ? 1 - rawCenterX : rawCenterX;
    const centerY = (box.y + box.height / 2) / vh;

    // --- Brightness, sharpness and frame hash (face crop + tiny frame) -------
    const pad = 0.25;
    const sx = clamp(box.x - box.width * pad, 0, vw - 1);
    const sy = clamp(box.y - box.height * pad, 0, vh - 1);
    const sw = clamp(box.width * (1 + pad * 2), 1, vw - sx);
    const sh = clamp(box.height * (1 + pad * 2), 1, vh - sy);
    this.cropCtx.drawImage(video, sx, sy, sw, sh, 0, 0, 128, 128);
    const pixels = this.cropCtx.getImageData(0, 0, 128, 128).data;
    const gray = new Float32Array(128 * 128);
    let sum = 0;
    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
      const g = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      gray[p] = g;
      sum += g;
    }
    const brightness = sum / gray.length;
    let lapSum = 0;
    let lapSq = 0;
    let lapCount = 0;
    for (let y = 1; y < 127; y++) {
      for (let x = 1; x < 127; x++) {
        const idx = y * 128 + x;
        const lap = 4 * gray[idx] - gray[idx - 1] - gray[idx + 1] - gray[idx - 128] - gray[idx + 128];
        lapSum += lap;
        lapSq += lap * lap;
        lapCount++;
      }
    }
    const lapMean = lapSum / Math.max(1, lapCount);
    const sharpness = lapSq / Math.max(1, lapCount) - lapMean * lapMean;

    this.hashCtx.drawImage(video, 0, 0, 24, 18);
    const hashPixels = this.hashCtx.getImageData(0, 0, 24, 18).data;
    const hashGray = new Uint8ClampedArray(24 * 18);
    for (let i = 0, p = 0; i < hashPixels.length; i += 4, p++) {
      hashGray[p] = 0.299 * hashPixels[i] + 0.587 * hashPixels[i + 1] + 0.114 * hashPixels[i + 2];
    }
    const frameHash = fnv1a(hashGray);

    const metrics: FrameMetrics = {
      yaw: round(yaw, 4),
      pitch: round(pitch, 4),
      eyeOpen: round(eyeOpen, 4),
      ear: round(ear, 4),
      faceWidth: round(faceWidth, 4),
      centerX: round(centerX, 4),
      centerY: round(centerY, 4),
      brightness: round(brightness, 1),
      sharpness: round(sharpness, 1),
      frameHash,
    };

    const sizeOk = faceWidth >= FACE_LIMITS.minFaceWidth;
    const centred = centerX >= FACE_LIMITS.centerX[0] && centerX <= FACE_LIMITS.centerX[1]
      && centerY >= FACE_LIMITS.centerY[0] && centerY <= FACE_LIMITS.centerY[1];
    const lit = brightness >= FACE_LIMITS.brightness[0] && brightness <= FACE_LIMITS.brightness[1];
    const sharp = sharpness >= FACE_LIMITS.minSharpness;
    const poseOk = Math.abs(yaw) <= FACE_LIMITS.straightYaw && Math.abs(pitch) <= FACE_LIMITS.straightPitch;
    const qualityOk = sizeOk && centred && lit && sharp;
    const straightOk = qualityOk && poseOk;

    let hint = "Hold still.";
    if (!sizeOk) hint = "Move a little closer to the camera so your face fills more of the oval.";
    else if (!centred) hint = "Centre your face inside the oval.";
    else if (!lit) hint = brightness < FACE_LIMITS.brightness[0] ? "The lighting is too dim. Move to a brighter place or face a light." : "The lighting is too bright. Avoid strong light behind you.";
    else if (!sharp) hint = "The image is blurry. Hold the device steady and keep the camera clean.";
    else if (!poseOk) hint = "Look straight at the camera with your head level.";

    return { faceDetected: true, metrics, qualityOk, straightOk, hint };
  }

  /**
   * Computes the 128-d face descriptor for the most recently analysed frame.
   * This runs the heavier recognition model, so it is only called for frames
   * that are actually kept as evidence.
   */
  async descriptor(): Promise<number[] | null> {
    if (!this.lastTask) return null;
    try {
      const full = await this.lastTask.withFaceDescriptor();
      if (!full?.descriptor || full.descriptor.length !== 128) return null;
      const values = Array.from(full.descriptor, (n) => round(Number(n) || 0, 5));
      return values.length === 128 && values.every((n) => Number.isFinite(n)) ? values : null;
    } catch {
      return null;
    }
  }
}

export interface CaptureProgress {
  action: FaceAction;
  actionIndex: number;
  actions: FaceAction[];
  hint: string;
  faceDetected: boolean;
  /** 0..1 progress for the current action. */
  actionProgress: number;
  blinksDone?: number;
  blinksNeeded?: number;
  turnReached?: boolean;
  straightCollected?: number;
  straightNeeded?: number;
  durationMs: number;
  /** Live diagnostics shown under the hint so students can see their actions register. */
  eyeOpen?: number;
  yaw?: number;
  fps?: number;
}

export class FaceCaptureError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface GuidedCaptureOptions {
  onProgress?: (progress: CaptureProgress) => void;
  shouldAbort?: () => boolean;
  /** Minimum capture duration enforced by the server. */
  minDurationMs?: number;
  /** Maximum total capture duration before giving up. */
  maxDurationMs?: number;
  /** Maximum time allowed for a single action. */
  actionTimeoutMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs the server-issued action sequence on live video frames and returns the
 * evidence payload. Throws FaceCaptureError with a student-friendly message
 * when the actions could not be confirmed.
 */
export async function runGuidedCapture(tracker: FaceTracker, actions: FaceAction[], options: GuidedCaptureOptions = {}): Promise<FaceEvidence> {
  const {
    onProgress,
    shouldAbort,
    minDurationMs = 1200,
    maxDurationMs = 90000,
    actionTimeoutMs = 25000,
  } = options;

  const startedAt = performance.now();
  const samples: FaceSample[] = [];
  const blinkSeries: number[] = [];
  const yawSeries: number[] = [];

  let actionIndex = 0;
  let actionStartedAt = startedAt;
  let blinkState: "open" | "closed" | "unknown" = "unknown";
  let blinks = 0;
  let sawWideOpen = false;
  let closedFrames = 0;
  let minClosedOpen = 1;
  let turnPhase: "wait-start" | "turning" | "returned" = "wait-start";
  let returnCount = 0;
  let maxYaw = 0;
  let minYaw = Number.POSITIVE_INFINITY;
  let straightCount = 0;
  let straightRef: number[] | null = null;
  let lastStraightAt = 0;
  let lastSampleHash = "";
  let duplicateSkips = 0;
  let blinkSamples = 0;
  let turnSamples = 0;
  let lastProgressSent = 0;
  let fps = 0;
  let fpsFrames = 0;
  let fpsWindowStart = startedAt;
  let lastEyeOpen: number | undefined;
  let lastYaw: number | undefined;

  const emit = (action: FaceAction, hint: string, faceDetected: boolean, actionProgress: number, extra: Partial<CaptureProgress> = {}) => {
    const now = performance.now();
    if (now - lastProgressSent < 70 && actionProgress < 1) return;
    lastProgressSent = now;
    onProgress?.({
      action,
      actionIndex,
      actions,
      hint,
      faceDetected,
      actionProgress: clamp(actionProgress, 0, 1),
      durationMs: Math.round(now - startedAt),
      fps,
      ...extra,
    });
  };

  const pushSample = (action: FaceAction, metrics: FrameMetrics, descriptor: number[], t: number) => {
    samples.push({
      action,
      descriptor,
      yaw: metrics.yaw,
      pitch: metrics.pitch,
      eyeOpen: metrics.eyeOpen,
      faceWidth: metrics.faceWidth,
      centerX: metrics.centerX,
      centerY: metrics.centerY,
      brightness: metrics.brightness,
      sharpness: metrics.sharpness,
      frameHash: metrics.frameHash,
      t: round(t, 0),
    });
    lastSampleHash = metrics.frameHash;
  };

  /** Computes the descriptor for this frame and stores it as evidence. */
  const addSample = async (action: FaceAction, metrics: FrameMetrics, t: number): Promise<number[] | null> => {
    const descriptor = await tracker.descriptor();
    if (!descriptor) return null;
    pushSample(action, metrics, descriptor, t);
    return descriptor;
  };

  const addStraightSample = async (action: FaceAction, metrics: FrameMetrics, now: number): Promise<boolean> => {
    const descriptor = await addSample(action, metrics, now - startedAt);
    if (!descriptor) return false;
    straightRef = descriptor;
    lastStraightAt = now;
    duplicateSkips = 0;
    return true;
  };

  while (true) {
    if (shouldAbort?.()) throw new FaceCaptureError("ABORTED", "Face capture was cancelled.");
    const now = performance.now();
    const elapsed = now - startedAt;
    if (elapsed > maxDurationMs) {
      throw new FaceCaptureError("TIMEOUT", "The face check took too long. Find a well-lit spot, keep your face inside the oval and try again.");
    }

    const frame = await tracker.analyze();
    const m = frame.metrics;
    const visible = frame.faceDetected && Boolean(m);
    const visibleEnough = visible && m!.faceWidth >= 0.13 && m!.brightness >= 20 && m!.brightness <= 250;

    fpsFrames++;
    if (now - fpsWindowStart >= 500) {
      fps = Math.round((fpsFrames * 1000) / (now - fpsWindowStart));
      fpsFrames = 0;
      fpsWindowStart = now;
    }
    if (m) {
      lastEyeOpen = m.eyeOpen;
      lastYaw = m.yaw;
    }

    // ---- Padding phase: hold until the server's minimum duration -----------
    if (actionIndex >= actions.length) {
      if (elapsed >= minDurationMs) break;
      if (visible && frame.straightOk && m && m.frameHash !== lastSampleHash && now - lastStraightAt >= 100 && straightCount < 8) {
        if (await addStraightSample("LOOK_STRAIGHT", m, performance.now())) straightCount++;
      }
      emit("LOOK_STRAIGHT", "Almost done — hold still and keep looking at the camera.", visible, 1, { straightCollected: straightCount, straightNeeded: 3, eyeOpen: lastEyeOpen, fps });
      await sleep(15);
      continue;
    }

    const action = actions[actionIndex];
    const actionElapsed = now - actionStartedAt;
    if (actionElapsed > actionTimeoutMs) {
      const timedOutAction = action;
      if (timedOutAction === "TURN_RIGHT") {
        throw new FaceCaptureError("TIMEOUT", "We could not confirm the head turn. Turn your head to the right until the bar fills, then face the camera again.");
      }
      if (timedOutAction === "BLINK_TWICE" || timedOutAction === "BLINK_ONCE") {
        throw new FaceCaptureError("TIMEOUT", timedOutAction === "BLINK_TWICE"
          ? "We could not confirm two blinks. Look at the camera and blink twice naturally."
          : "We could not confirm a blink. Look at the camera and blink once naturally.");
      }
      throw new FaceCaptureError("TIMEOUT", "We could not see your face clearly. Move into a well-lit place and keep your whole face inside the oval.");
    }

    // ---- BLINK actions -------------------------------------------------------
    if (action === "BLINK_TWICE" || action === "BLINK_ONCE") {
      const needed = action === "BLINK_TWICE" ? 2 : 1;
      const minSeries = action === "BLINK_TWICE" ? 12 : 8;
      if (!visibleEnough) {
        emit(action, "Keep your whole face inside the oval so we can see your eyes.", false, 0, { blinksDone: blinks, blinksNeeded: needed, fps });
        await sleep(20);
        continue;
      }
      const eyeOpen = m!.eyeOpen;
      blinkSeries.push(eyeOpen);
      if (eyeOpen >= FACE_LIMITS.eyeWide) sawWideOpen = true;
      if (sawWideOpen) {
        if (eyeOpen >= FACE_LIMITS.eyeOpen) {
          // A blink counts when the eyes stayed closed for at least two
          // frames (a small/partial blink at normal frame rates) or dipped
          // clearly in a single frame (low frame rates / quick blinks).
          if (blinkState === "closed" && (closedFrames >= 2 || minClosedOpen <= 0.4)) blinks += 1;
          blinkState = "open";
          closedFrames = 0;
          minClosedOpen = 1;
        } else if (eyeOpen <= FACE_LIMITS.eyeClosed) {
          if (blinkState !== "closed") {
            blinkState = "closed";
            closedFrames = 0;
            minClosedOpen = 1;
          }
          closedFrames += 1;
          minClosedOpen = Math.min(minClosedOpen, eyeOpen);
        }
      }
      // Keep a few straight-facing evidence frames with descriptors, but skip
      // the heavier recognition model while the eyes are closing/closed so
      // blink tracking runs at the full camera frame rate.
      const openNow = eyeOpen >= FACE_LIMITS.eyeOpen;
      if (openNow && frame.straightOk && m!.frameHash !== lastSampleHash && now - lastStraightAt >= 90 && blinkSamples < 8) {
        if (await addStraightSample(action, m!, performance.now())) blinkSamples++;
      } else if (openNow && blinkSamples === 0 && frame.qualityOk && m!.frameHash !== lastSampleHash) {
        if (await addStraightSample(action, m!, performance.now())) blinkSamples++;
      }
      const done = sawWideOpen && blinks >= needed && blinkState === "open" && blinkSeries.length >= minSeries;
      const hint = sawWideOpen && blinkState === "closed"
        ? "Now open your eyes."
        : !sawWideOpen
          ? "Look straight at the camera with your eyes open."
          : needed === 2
            ? (blinks === 0 ? "Blink twice — even a small blink counts." : "One more blink — nice and natural.")
            : "Blink once — even a small blink counts.";
      emit(action, hint, true, blinks / needed, { blinksDone: blinks, blinksNeeded: needed, eyeOpen, fps });
      if (done) {
        if (blinkSamples === 0) {
          const added = await addSample(action, m!, performance.now() - startedAt);
          if (!added) {
            await sleep(15);
            continue;
          }
          blinkSamples = 1;
        }
        actionIndex++;
        actionStartedAt = performance.now();
        emit(actions[actionIndex] || action, "", true, 0);
      }
      await sleep(15);
      continue;
    }

    // ---- TURN_RIGHT ------------------------------------------------------------
    if (action === "TURN_RIGHT") {
      if (!visibleEnough) {
        emit(action, "Keep your whole face inside the oval.", false, turnPhase === "returned" ? 0.8 : turnPhase === "turning" ? 0.5 : 0, { turnReached: turnPhase !== "wait-start", yaw: lastYaw, fps });
        await sleep(20);
        continue;
      }
      const yaw = m!.yaw;
      if (turnPhase === "wait-start") {
        if (Math.abs(yaw) <= 0.1) {
          yawSeries.push(yaw);
          maxYaw = Math.max(maxYaw, yaw);
          minYaw = Math.min(minYaw, yaw);
          turnPhase = "turning";
          if (frame.straightOk && m!.frameHash !== lastSampleHash && now - lastStraightAt >= 90) {
            await addStraightSample(action, m!, performance.now());
          }
        }
        emit(action, "Face the camera first, then turn your head to the right.", true, 0.05, { turnReached: false, yaw, fps });
        await sleep(15);
        continue;
      }
      yawSeries.push(yaw);
      maxYaw = Math.max(maxYaw, yaw);
      minYaw = Math.min(minYaw, yaw);

      if (turnPhase === "turning") {
        // Mid-turn sample: keep the descriptor close to the straight reference
        // so the whole evidence set stays consistent.
        if (yaw >= 0.1 && yaw <= 0.4 && frame.qualityOk && m!.frameHash !== lastSampleHash && turnSamples < 4) {
          const descriptor = await tracker.descriptor();
          if (descriptor && (!straightRef || euclideanDistance(descriptor, straightRef) <= 0.45)) {
            pushSample(action, m!, descriptor, performance.now() - startedAt);
            turnSamples++;
          }
        }
        // The server also requires a swing of at least 0.18 rad from the
        // starting pose, so require a little more than that here.
        if (maxYaw >= FACE_LIMITS.turnReach && maxYaw - minYaw >= 0.2) {
          turnPhase = "returned";
          returnCount = 0;
        }
        const progress = clamp(maxYaw / FACE_LIMITS.turnReach, 0, 1) * 0.8;
        emit(action, yaw < 0.08 ? "Start turning your head to the right — nose towards the arrow." : "Keep turning — nose towards the arrow on the right.", true, progress, { turnReached: maxYaw >= FACE_LIMITS.turnReach, yaw, fps });
        await sleep(15);
        continue;
      }

      // turnPhase === "returned": wait until the student faces the camera again.
      if (yaw <= FACE_LIMITS.turnReturn) returnCount++;
      else returnCount = 0;
      if (turnSamples === 0 && yaw >= 0.08 && yaw <= 0.35 && frame.qualityOk) {
        const descriptor = await tracker.descriptor();
        if (descriptor && (!straightRef || euclideanDistance(descriptor, straightRef) <= 0.45)) {
          pushSample(action, m!, descriptor, performance.now() - startedAt);
          turnSamples++;
        }
      }
      const returned = returnCount >= 3 && yawSeries.length >= 8;
      emit(action, "Now face the camera again.", true, returned ? 1 : 0.85, { turnReached: true, yaw, fps });
      if (returned) {
        if (turnSamples === 0) {
          // Always include at least one TURN_RIGHT sample.
          const descriptor = await tracker.descriptor();
          if (!descriptor) {
            await sleep(15);
            continue;
          }
          pushSample(action, m!, descriptor, performance.now() - startedAt);
          turnSamples++;
        }
        actionIndex++;
        actionStartedAt = performance.now();
        straightCount = 0;
        lastStraightAt = 0;
      }
      await sleep(15);
      continue;
    }

    // ---- LOOK_STRAIGHT -----------------------------------------------------------
    if (action === "LOOK_STRAIGHT") {
      if (!visible) {
        emit(action, "Keep your whole face inside the oval.", false, straightCount / 5, { straightCollected: straightCount, straightNeeded: 3 });
        await sleep(30);
        continue;
      }
      const straight = frame.straightOk && m!.frameHash !== lastSampleHash && now - lastStraightAt >= 110;
      if (straight && straightCount < 8) {
        if (await addStraightSample(action, m!, performance.now())) straightCount++;
      } else if (frame.straightOk) {
        duplicateSkips++;
        // If the sensor produces identical frames, still accept a few samples:
        // the blink and turn frames already prove live motion.
        if (duplicateSkips >= 4 && straightCount < 5 && now - lastStraightAt >= 110) {
          if (await addStraightSample(action, m!, performance.now())) straightCount++;
        }
      }
      const done = straightCount >= 5 && performance.now() - actionStartedAt >= 550;
      emit(action, frame.hint === "Hold still." ? "Look straight at the camera." : frame.hint, true, straightCount / 5, { straightCollected: straightCount, straightNeeded: 3, eyeOpen: lastEyeOpen, yaw: lastYaw, fps });
      if (done) {
        actionIndex++;
        actionStartedAt = performance.now();
      }
      await sleep(15);
      continue;
    }

    // Unknown action: skip defensively.
    actionIndex++;
    actionStartedAt = now;
  }

  if (samples.length < 3) {
    throw new FaceCaptureError("INVALID_EVIDENCE", "The face capture was incomplete. Please try again.");
  }

  return {
    samples,
    blinkSeries: blinkSeries.slice(-1500),
    yawSeries: yawSeries.slice(-1500),
    durationMs: Math.round(performance.now() - startedAt),
  };
}

/** Opens the front camera and returns the stream plus the video element binding. */
export async function startCamera(video: HTMLVideoElement): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new FaceCaptureError("CAMERA_UNSUPPORTED", "This browser does not support camera capture. Use a modern browser over a secure connection (HTTPS).");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: "user",
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 24 },
      },
    });
  } catch (error) {
    const name = (error as { name?: string })?.name || "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      throw new FaceCaptureError("CAMERA_PERMISSION", "Camera permission is required for face verification. Allow camera access in your browser settings and try again.");
    }
    if (name === "NotFoundError" || name === "OverconstrainedError") {
      throw new FaceCaptureError("CAMERA_NOT_FOUND", "No camera was found on this device. Connect a camera and try again.");
    }
    if (name === "NotReadableError") {
      throw new FaceCaptureError("CAMERA_BUSY", "Your camera is being used by another app. Close it and try again.");
    }
    throw new FaceCaptureError("CAMERA_FAILED", "Your camera could not be started. Check your device settings and try again.");
  }
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  try {
    await video.play();
  } catch {
    /* some browsers resolve play() late; the stream still renders */
  }
  // Wait until the first real frame is available.
  const deadline = Date.now() + 8000;
  while ((!video.videoWidth || video.readyState < 2) && Date.now() < deadline) {
    await sleep(60);
  }
  if (!video.videoWidth) {
    stream.getTracks().forEach((track) => track.stop());
    throw new FaceCaptureError("CAMERA_FAILED", "The camera did not start in time. Close other apps using the camera and try again.");
  }
  return stream;
}

export function stopCamera(stream: MediaStream | null, video?: HTMLVideoElement | null) {
  if (stream) stream.getTracks().forEach((track) => track.stop());
  if (video) {
    try {
      video.pause();
    } catch {
      /* ignore */
    }
    video.srcObject = null;
  }
}

export type { FaceApiModule, FaceAction, FaceEvidence, FaceSample };
