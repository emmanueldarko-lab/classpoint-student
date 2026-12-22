import {
  FACE_DESCRIPTOR_LENGTH,
  type FaceAction,
  type FaceEvidence,
  type FaceSample,
} from "../../shared/biometric.js";

export type BiometricPurpose = "ENROLMENT" | "ATTENDANCE" | "REVIEW";

export interface LivenessResult {
  passed: boolean;
  /** 0..1 overall liveness/quality score. */
  score: number;
  failureCode?: "INVALID_EVIDENCE" | "LIVENESS_FAILED" | "FACE_NOT_VISIBLE";
  failureReason?: string;
  /** Descriptors from well-framed straight-facing samples. */
  goodDescriptors: number[][];
  /** Median descriptor used as the primary template vector. */
  primaryDescriptor: number[] | null;
  qualityScore: number;
  motionRatio: number;
  blinkCount: number;
  maxYaw: number;
}

const RULES = {
  minSamples: 3,
  minDurationEnrol: 3500,
  minDurationAttendance: 1200,
  maxDuration: 90000,
  minUniqueFrameRatio: 0.6,
  // Blink thresholds on the normalised eye-openness scale (0 closed, 1 open).
  // Deliberately sensitive so a small/partial blink still registers; the
  // browser normalises openness against the student's own open-eye baseline.
  eyeClosed: 0.5,
  eyeOpen: 0.65,
  // Head-turn thresholds (radians).
  turnReach: 0.22,
  turnStart: 0.1,
  turnReturn: 0.18,
  // Straight-facing pose limits.
  straightYaw: 0.17,
  straightPitch: 0.24,
  minFaceWidth: 0.18,
  centerXRange: [0.32, 0.68] as const,
  centerYRange: [0.28, 0.72] as const,
  brightnessRange: [35, 238] as const,
  minSharpness: 15,
  // Descriptor consistency (euclidean distance between 128-d vectors).
  maxCrossSampleDistance: 0.55,
} as const;

export function euclideanDistance(a: number[], b: number[]) {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function averageDescriptors(list: number[][]): number[] {
  const out = new Array(FACE_DESCRIPTOR_LENGTH).fill(0);
  if (!list.length) return out;
  for (const d of list) {
    for (let i = 0; i < FACE_DESCRIPTOR_LENGTH; i++) out[i] += d[i] || 0;
  }
  return out.map((v) => v / list.length);
}

/** Distance from one descriptor to the closest descriptor in a template. */
export function distanceToTemplate(descriptor: number[], template: number[][]) {
  let best = Number.POSITIVE_INFINITY;
  for (const enrolled of template) {
    const d = euclideanDistance(descriptor, enrolled);
    if (d < best) best = d;
  }
  return best;
}

/** Minimum pairwise distance between two descriptor sets. */
export function templateDistance(a: number[][], b: number[][]) {
  let best = Number.POSITIVE_INFINITY;
  for (const left of a) {
    for (const right of b) {
      const d = euclideanDistance(left, right);
      if (d < best) best = d;
    }
  }
  return best;
}

export function isValidDescriptor(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === FACE_DESCRIPTOR_LENGTH &&
    value.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 5)
  );
}

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

function finite(value: unknown, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Counts complete blink episodes (open -> closed -> open) in a sample series. */
export function countBlinks(series: number[]) {
  let state: "open" | "closed" | "unknown" = "unknown";
  let blinks = 0;
  for (const raw of series) {
    const v = clamp01(finite(raw, 0.5));
    if (v >= RULES.eyeOpen) {
      if (state === "closed") blinks += 1;
      state = "open";
    } else if (v <= RULES.eyeClosed) {
      state = "closed";
    }
  }
  return blinks;
}

function medianDescriptor(list: number[][]): number[] {
  const out = new Array(FACE_DESCRIPTOR_LENGTH).fill(0);
  for (let i = 0; i < FACE_DESCRIPTOR_LENGTH; i++) {
    const values = list.map((d) => d[i]).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    out[i] = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  }
  return out;
}

function isWellFramedStraight(sample: FaceSample) {
  return (
    Math.abs(sample.yaw) <= RULES.straightYaw &&
    Math.abs(sample.pitch) <= RULES.straightPitch &&
    sample.faceWidth >= RULES.minFaceWidth &&
    sample.centerX >= RULES.centerXRange[0] &&
    sample.centerX <= RULES.centerXRange[1] &&
    sample.centerY >= RULES.centerYRange[0] &&
    sample.centerY <= RULES.centerYRange[1] &&
    sample.brightness >= RULES.brightnessRange[0] &&
    sample.brightness <= RULES.brightnessRange[1] &&
    sample.sharpness >= RULES.minSharpness
  );
}

/**
 * Evaluates the liveness and image-quality evidence captured by the browser.
 * The challenge sequence is issued by the server, so the evidence must cover
 * every required action in order and pass pose, motion, blink and quality
 * checks before a face can be enrolled or matched.
 */
export function evaluateFaceEvidence(
  purpose: BiometricPurpose,
  requiredActions: FaceAction[],
  evidence: FaceEvidence,
): LivenessResult {
  const fail = (
    failureCode: NonNullable<LivenessResult["failureCode"]>,
    failureReason: string,
    partial: Partial<LivenessResult> = {},
  ): LivenessResult => ({
    passed: false,
    score: partial.score ?? 0,
    failureCode,
    failureReason,
    goodDescriptors: partial.goodDescriptors ?? [],
    primaryDescriptor: partial.primaryDescriptor ?? null,
    qualityScore: partial.qualityScore ?? 0,
    motionRatio: partial.motionRatio ?? 0,
    blinkCount: partial.blinkCount ?? 0,
    maxYaw: partial.maxYaw ?? 0,
  });

  const samples = Array.isArray(evidence?.samples) ? evidence.samples : [];
  const blinkSeries = Array.isArray(evidence?.blinkSeries) ? evidence.blinkSeries.map((v) => finite(v, 0.5)) : [];
  const yawSeries = Array.isArray(evidence?.yawSeries) ? evidence.yawSeries.map((v) => finite(v, 0)) : [];
  const durationMs = finite(evidence?.durationMs, 0);

  if (samples.length < RULES.minSamples) {
    return fail("INVALID_EVIDENCE", "The face capture was incomplete. Please try again.");
  }
  const minDuration = purpose === "ENROLMENT" || purpose === "REVIEW" ? RULES.minDurationEnrol : RULES.minDurationAttendance;
  if (durationMs < minDuration || durationMs > RULES.maxDuration) {
    return fail("INVALID_EVIDENCE", "The face capture timing was not valid. Please try again.");
  }
  for (const sample of samples) {
    if (!sample || !requiredActions.includes(sample.action) || !isValidDescriptor(sample.descriptor)) {
      return fail("INVALID_EVIDENCE", "The face capture data was not valid. Please try again.");
    }
  }

  // Every required action must be represented, and the first occurrence order
  // must follow the server-issued challenge sequence.
  const firstIndex = requiredActions.map((action) => samples.findIndex((s) => s.action === action));
  if (firstIndex.some((i) => i < 0)) {
    return fail("INVALID_EVIDENCE", "A required liveness action was not captured. Please try again.");
  }
  for (let i = 1; i < firstIndex.length; i++) {
    if (firstIndex[i] < firstIndex[i - 1]) {
      return fail("INVALID_EVIDENCE", "The liveness actions were captured out of order. Please try again.");
    }
  }

  const hashes = new Set(samples.map((s) => String(s.frameHash || "")).filter((h) => h.length >= 6));
  const motionRatio = hashes.size / samples.length;
  if (motionRatio < RULES.minUniqueFrameRatio || hashes.size < 3) {
    return fail("LIVENESS_FAILED", "No live movement was detected. Hold the phone steady and follow the on-screen actions.", { motionRatio });
  }

  let blinkCount = 0;
  let maxYaw = 0;
  let qualityScore = 1;

  for (const action of requiredActions) {
    if (action === "BLINK_TWICE" || action === "BLINK_ONCE") {
      const needed = action === "BLINK_TWICE" ? 2 : 1;
      const minSamplesForBlink = action === "BLINK_TWICE" ? 12 : 8;
      const values = blinkSeries.length ? blinkSeries : samples.filter((s) => s.action === action).map((s) => s.eyeOpen);
      if (values.length < minSamplesForBlink) {
        return fail("LIVENESS_FAILED", "We could not observe your blinks clearly. Keep your face in the frame and blink naturally.", { motionRatio });
      }
      const max = Math.max(...values);
      const min = Math.min(...values);
      blinkCount = countBlinks(values);
      if (max < 0.7 || min > 0.55 || blinkCount < needed) {
        return fail(
          "LIVENESS_FAILED",
          needed === 2
            ? "We could not confirm two blinks. Look at the camera and blink twice naturally."
            : "We could not confirm a blink. Look at the camera and blink once naturally.",
          { motionRatio, blinkCount },
        );
      }
      if (min > 0.35) qualityScore -= 0.1;
    }

    if (action === "TURN_RIGHT") {
      const values = yawSeries.length ? yawSeries : samples.filter((s) => s.action === action).map((s) => s.yaw);
      if (values.length < 8) {
        return fail("LIVENESS_FAILED", "We could not observe your head movement clearly. Turn your head to the right as shown.", { motionRatio });
      }
      maxYaw = Math.max(...values);
      const min = Math.min(...values);
      const tail = values.slice(-3);
      if (maxYaw < RULES.turnReach || min > RULES.turnStart || maxYaw - min < 0.18 || tail.some((v) => v > RULES.turnReturn)) {
        return fail("LIVENESS_FAILED", "We could not confirm the head turn. Turn your head to the right, then face the camera again.", { motionRatio, maxYaw });
      }
    }
  }

  const straightSamples = samples.filter((s) => s.action === "LOOK_STRAIGHT");
  const goodStraight = straightSamples.filter(isWellFramedStraight);
  const goodDescriptors = goodStraight.map((s) => s.descriptor);
  if (goodStraight.length < 3) {
    const last = straightSamples[straightSamples.length - 1];
    let hint = "Keep your whole face inside the oval, well lit and looking straight at the camera.";
    if (last) {
      if (last.faceWidth < RULES.minFaceWidth) hint = "Move a little closer to the camera so your face is larger in the frame.";
      else if (last.brightness < RULES.brightnessRange[0]) hint = "The lighting is too dim. Move to a brighter place or face a light.";
      else if (last.brightness > RULES.brightnessRange[1]) hint = "The lighting is too bright. Avoid strong light directly behind or in front of you.";
      else if (last.sharpness < RULES.minSharpness) hint = "The image is blurry. Hold the phone steady and clean the camera lens.";
      else if (Math.abs(last.yaw) > RULES.straightYaw || Math.abs(last.pitch) > RULES.straightPitch) hint = "Look straight at the camera with your head level.";
      else hint = "Centre your face in the oval and look straight at the camera.";
    }
    return fail("FACE_NOT_VISIBLE", hint, { motionRatio, blinkCount, maxYaw, qualityScore: clamp01(qualityScore) });
  }

  const primaryDescriptor = medianDescriptor(goodDescriptors);
  for (const sample of samples) {
    if (euclideanDistance(sample.descriptor, primaryDescriptor) > RULES.maxCrossSampleDistance) {
      return fail("LIVENESS_FAILED", "The face changed during verification. Make sure only one person is in the frame and try again.", {
        motionRatio, blinkCount, maxYaw,
      });
    }
  }

  const quality = clamp01(1 - Math.min(0.5, (1 - goodStraight.length / Math.max(3, straightSamples.length)) * 0.5));
  const checks: boolean[] = [motionRatio >= RULES.minUniqueFrameRatio, goodStraight.length >= 3, quality > 0.5];
  const score = clamp01(checks.filter(Boolean).length / checks.length * 0.6 + Math.min(0.4, goodStraight.length * 0.05));

  return {
    passed: true,
    score,
    goodDescriptors: goodDescriptors.slice(0, 8),
    primaryDescriptor,
    qualityScore: quality,
    motionRatio,
    blinkCount,
    maxYaw,
  };
}

/** Builds up to `limit` distinct descriptors for storage in the template. */
export function buildTemplateDescriptors(descriptors: number[][], limit = 5): number[][] {
  const unique: number[][] = [];
  for (const d of descriptors) {
    if (unique.every((existing) => euclideanDistance(existing, d) > 0.015)) unique.push(d);
    if (unique.length >= limit) break;
  }
  return unique.length ? unique : descriptors.slice(0, 1);
}

export interface StoredTemplate {
  version: 1;
  descriptors: number[][];
  createdAt: string;
}

export function parseStoredTemplate(value: unknown): StoredTemplate | null {
  if (!value || typeof value !== "object") return null;
  const template = value as Partial<StoredTemplate>;
  if (!Array.isArray(template.descriptors)) return null;
  const descriptors = template.descriptors.filter(isValidDescriptor);
  if (!descriptors.length) return null;
  return { version: 1, descriptors, createdAt: template.createdAt || new Date().toISOString() };
}
