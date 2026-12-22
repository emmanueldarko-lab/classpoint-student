// Shared between the browser capture engine and the server-side evaluator.
export const FACE_ACTIONS = {
  BLINK_TWICE: "BLINK_TWICE",
  BLINK_ONCE: "BLINK_ONCE",
  TURN_RIGHT: "TURN_RIGHT",
  LOOK_STRAIGHT: "LOOK_STRAIGHT",
} as const;

export type FaceAction = keyof typeof FACE_ACTIONS;

/** The three guided actions required for first-time facial enrolment. */
export const ENROLMENT_ACTIONS: FaceAction[] = ["BLINK_TWICE", "TURN_RIGHT", "LOOK_STRAIGHT"];

/** Attendance verification is quicker: blink once, then look at the camera. */
export const ATTENDANCE_ACTIONS: FaceAction[] = ["BLINK_ONCE", "LOOK_STRAIGHT"];

export const FACE_DESCRIPTOR_LENGTH = 128;

export interface FaceSample {
  action: FaceAction;
  /** 128-d face descriptor computed from the aligned face crop. */
  descriptor: number[];
  /** Head yaw estimate in radians; positive means the nose points to the right of the image. */
  yaw: number;
  /** Head pitch estimate in radians; positive means looking down. */
  pitch: number;
  /** Eye openness 0 (closed) .. 1 (wide open), averaged over both eyes. */
  eyeOpen: number;
  /** Face box width divided by frame width (0..1). */
  faceWidth: number;
  /** Face centre X in the frame (0..1). */
  centerX: number;
  /** Face centre Y in the frame (0..1). */
  centerY: number;
  /** Mean luminance 0..255. */
  brightness: number;
  /** Variance of the Laplacian (blur measure); higher is sharper. */
  sharpness: number;
  /** Short hash of a downscaled frame, used to prove frames are distinct. */
  frameHash: string;
  /** Milliseconds since capture started. */
  t: number;
}

export interface FaceEvidence {
  samples: FaceSample[];
  /** Eye-openness samples collected during the blink phase. */
  blinkSeries?: number[];
  /** Yaw samples collected during the head-turn phase. */
  yawSeries?: number[];
  /** Total duration of the capture in milliseconds. */
  durationMs: number;
}

export const FACE_ACTION_LABELS: Record<FaceAction, string> = {
  BLINK_TWICE: "Blink twice",
  BLINK_ONCE: "Blink once",
  TURN_RIGHT: "Turn your head to the right",
  LOOK_STRAIGHT: "Look directly at the camera",
};
