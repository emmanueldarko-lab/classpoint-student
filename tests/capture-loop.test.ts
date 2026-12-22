import { describe, expect, it } from "vitest";
import { FACE_LIMITS, runGuidedCapture, type FaceTracker, type FrameMetrics, type FrameResult } from "../src/lib/faceEngine";
import { evaluateFaceEvidence } from "../server/security/biometric";
import type { FaceAction } from "../shared/biometric";

/**
 * Drives runGuidedCapture with a scripted "webcam": each entry is one analysed
 * frame (30 fps). No real camera or ML model is involved — this verifies the
 * capture state machine and that the evidence it produces satisfies the
 * server-side liveness rules.
 */

function personDescriptor(seed = 3): number[] {
  const out: number[] = [];
  for (let i = 0; i < 128; i++) {
    const x = Math.sin((seed + 1) * 12.9898 + (i + 1) * 78.233) * 43758.5453;
    out.push(Number(((x - Math.floor(x)) * 2 - 1).toFixed(5)));
  }
  return out;
}

interface ScriptFrame {
  eyeOpen?: number;
  yaw?: number;
}

class ScriptedTracker {
  private index = 0;
  private readonly frames: ScriptFrame[];
  private readonly descriptorValues: number[];
  framesAnalysed = 0;

  constructor(frames: ScriptFrame[]) {
    this.frames = frames;
    this.descriptorValues = personDescriptor();
  }

  async analyze(): Promise<FrameResult> {
    const script = this.frames[Math.min(this.index, this.frames.length - 1)];
    this.index++;
    this.framesAnalysed++;
    const yaw = script.yaw ?? 0;
    const eyeOpen = script.eyeOpen ?? 1;
    const metrics: FrameMetrics = {
      yaw,
      pitch: 0,
      eyeOpen,
      ear: 0.1 + eyeOpen * 0.2,
      faceWidth: 0.42,
      centerX: 0.5,
      centerY: 0.5,
      brightness: 140,
      sharpness: 120,
      frameHash: `h${this.framesAnalysed.toString(16).padStart(6, "0")}`,
    };
    const qualityOk = true;
    const straightOk = qualityOk && Math.abs(yaw) <= FACE_LIMITS.straightYaw;
    return { faceDetected: true, metrics, qualityOk, straightOk, hint: "Hold still." };
  }

  async descriptor(): Promise<number[]> {
    return this.descriptorValues;
  }
}

function scriptFor(actions: FaceAction[]): ScriptFrame[] {
  const frames: ScriptFrame[] = [];
  for (const action of actions) {
    if (action === "BLINK_TWICE" || action === "BLINK_ONCE") {
      const blinks = action === "BLINK_TWICE" ? 2 : 1;
      frames.push({ eyeOpen: 1 }, { eyeOpen: 1 }, { eyeOpen: 1 });
      for (let b = 0; b < blinks; b++) {
        // A natural blink: closed for ~100 ms (3 frames at 30 fps), then open.
        frames.push({ eyeOpen: 0.15 }, { eyeOpen: 0.05 }, { eyeOpen: 0.2 });
        for (let i = 0; i < 6; i++) frames.push({ eyeOpen: 1 });
      }
    } else if (action === "TURN_RIGHT") {
      // Face the camera, swing to the right, hold, then face forward again.
      for (let i = 0; i < 5; i++) frames.push({ yaw: 0 });
      for (let i = 1; i <= 8; i++) frames.push({ yaw: 0.28 * (i / 8) });
      frames.push({ yaw: 0.28 }, { yaw: 0.27 });
      for (let i = 8; i >= 1; i--) frames.push({ yaw: 0.28 * (i / 8) });
      for (let i = 0; i < 8; i++) frames.push({ yaw: 0 });
    } else {
      for (let i = 0; i < 10; i++) frames.push({ yaw: 0 });
    }
  }
  return frames;
}

describe("guided face capture loop", () => {
  it("completes blink twice, turn right and look straight, and the evidence passes server liveness checks", async () => {
    const actions: FaceAction[] = ["BLINK_TWICE", "TURN_RIGHT", "LOOK_STRAIGHT"];
    const tracker = new ScriptedTracker(scriptFor(actions));
    const progress: Array<{ action: FaceAction; blinksDone?: number; turnReached?: boolean; yaw?: number }> = [];
    const evidence = await runGuidedCapture(tracker as unknown as FaceTracker, actions, {
      minDurationMs: 3800,
      onProgress: (p) => progress.push({ action: p.action, blinksDone: p.blinksDone, turnReached: p.turnReached, yaw: p.yaw }),
    });

    expect(evidence.blinkSeries.filter((v) => v <= 0.45).length).toBeGreaterThanOrEqual(2);
    expect(evidence.yawSeries.length).toBeGreaterThanOrEqual(8);
    expect(evidence.samples.length).toBeGreaterThanOrEqual(5);
    // The progress UI reports live values so students see their actions register.
    expect(progress.some((p) => p.blinksDone === 1)).toBe(true);
    expect(progress.some((p) => p.action === "TURN_RIGHT" && p.turnReached === true)).toBe(true);
    expect(progress.some((p) => p.action === "TURN_RIGHT" && typeof p.yaw === "number" && p.yaw > 0.2)).toBe(true);

    const result = evaluateFaceEvidence("ENROLMENT", actions, evidence);
    expect(result.failureReason).toBeUndefined();
    expect(result.passed).toBe(true);
    expect(result.blinkCount).toBe(2);
    expect(result.maxYaw).toBeGreaterThanOrEqual(0.22);
    expect(result.goodDescriptors.length).toBeGreaterThanOrEqual(3);
  });

  it("captures a single blink for attendance verification", async () => {
    const actions: FaceAction[] = ["BLINK_ONCE", "LOOK_STRAIGHT"];
    const tracker = new ScriptedTracker(scriptFor(actions));
    const evidence = await runGuidedCapture(tracker as unknown as FaceTracker, actions, { minDurationMs: 1500 });
    const result = evaluateFaceEvidence("ATTENDANCE", actions, evidence);
    expect(result.failureReason).toBeUndefined();
    expect(result.passed).toBe(true);
    expect(result.blinkCount).toBe(1);
  });

  it("counts a small partial blink and a quick single-frame blink", async () => {
    const actions: FaceAction[] = ["BLINK_TWICE", "LOOK_STRAIGHT"];
    const frames: ScriptFrame[] = [
      { eyeOpen: 1 }, { eyeOpen: 1 }, { eyeOpen: 1 },
      // Small/partial blink: openness only dips to ~0.46 for two frames.
      { eyeOpen: 0.47 }, { eyeOpen: 0.46 },
      { eyeOpen: 0.9 }, { eyeOpen: 1 }, { eyeOpen: 1 },
      // Quick blink seen in a single frame (low frame-rate webcam).
      { eyeOpen: 0.38 },
      { eyeOpen: 0.95 }, { eyeOpen: 1 }, { eyeOpen: 1 },
    ];
    const tracker = new ScriptedTracker(frames);
    const evidence = await runGuidedCapture(tracker as unknown as FaceTracker, actions, { minDurationMs: 1500 });
    expect(evidence.blinkSeries.filter((v) => v <= 0.5).length).toBeGreaterThanOrEqual(3);
    const result = evaluateFaceEvidence("ATTENDANCE", actions, evidence);
    expect(result.failureReason).toBeUndefined();
    expect(result.passed).toBe(true);
    expect(result.blinkCount).toBe(2);
  });
});
