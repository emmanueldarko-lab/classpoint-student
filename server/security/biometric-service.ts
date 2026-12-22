import { prisma } from "../db.js";
import { ApiError } from "../responses.js";
import { audit } from "../audit.js";
import { notify } from "../notifications.js";
import { hashToken, newToken } from "../auth.js";
import { getClientIp } from "../request.js";
import { ATTENDANCE_ACTIONS, ENROLMENT_ACTIONS, type FaceAction, type FaceEvidence } from "../../shared/biometric.js";
import { decryptBiometric, encryptBiometric } from "./crypto.js";
import { logAuthEvent } from "./auth-log.js";
import { getSettingNumber, SETTING_DEFAULTS } from "./settings.js";
import {
  buildTemplateDescriptors,
  distanceToTemplate,
  evaluateFaceEvidence,
  parseStoredTemplate,
  templateDistance,
  type StoredTemplate,
} from "./biometric.js";

export type EnrolmentMode = "REGISTRATION" | "RE_ENROLMENT";

function round(value: number, digits = 4) {
  return Number(value.toFixed(digits));
}

async function logBiometric(options: {
  userId?: string | null;
  verificationStatus: "VERIFIED" | "FAILED" | "REVIEW";
  livenessStatus: "PASSED" | "FAILED" | "NOT_CHECKED";
  matchResult?: string | null;
  similarity?: number | null;
  distance?: number | null;
  failureCategory?: string | null;
  purpose: "ENROLMENT" | "ATTENDANCE" | "REVIEW";
  sessionId?: string | null;
  request?: Request;
}) {
  try {
    await prisma.biometricVerificationLog.create({
      data: {
        userId: options.userId ?? null,
        verificationStatus: options.verificationStatus,
        livenessStatus: options.livenessStatus,
        matchResult: options.matchResult ?? null,
        similarity: options.similarity ?? null,
        distance: options.distance ?? null,
        failureCategory: options.failureCategory ?? null,
        purpose: options.purpose,
        providerReference: "LOCAL_FACE_API",
        sessionId: options.sessionId ?? null,
        ipAddress: options.request ? getClientIp(options.request) : null,
      },
    });
  } catch (error) {
    console.warn("[classpoint] could not write biometric log", error);
  }
}

export async function createBiometricChallenge(options: {
  userId?: string | null;
  purpose: "ENROLMENT" | "ATTENDANCE";
  request?: Request;
}) {
  const actions: FaceAction[] = options.purpose === "ENROLMENT" ? ENROLMENT_ACTIONS : ATTENDANCE_ACTIONS;
  const ttlSeconds = await getSettingNumber("challenge_ttl_seconds", SETTING_DEFAULTS.challenge_ttl_seconds);
  const challenge = await prisma.biometricChallenge.create({
    data: {
      userId: options.userId ?? null,
      purpose: options.purpose,
      actions: JSON.stringify(actions),
      nonce: newToken(16),
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      ipAddress: options.request ? getClientIp(options.request) : null,
    },
  });
  return { challengeId: challenge.id, nonce: challenge.nonce, actions, expiresAt: challenge.expiresAt };
}

async function consumeChallenge(challengeId: string, userId: string | null, purpose: "ENROLMENT" | "ATTENDANCE") {
  const challenge = await prisma.biometricChallenge.findUnique({ where: { id: challengeId } });
  const now = new Date();
  if (
    !challenge ||
    challenge.purpose !== purpose ||
    (challenge.userId && challenge.userId !== userId) ||
    challenge.usedAt ||
    challenge.expiresAt <= now
  ) {
    throw new ApiError(400, "The face verification session expired or was not valid. Please start again.", "CHALLENGE_INVALID");
  }
  const consumed = await prisma.biometricChallenge.updateMany({
    where: { id: challenge.id, usedAt: null },
    data: { usedAt: now },
  });
  if (consumed.count !== 1) {
    throw new ApiError(400, "The face verification session was already used. Please start again.", "CHALLENGE_INVALID");
  }
  let actions: FaceAction[] = [];
  try {
    actions = JSON.parse(challenge.actions);
  } catch {
    actions = [];
  }
  if (!Array.isArray(actions) || !actions.length) {
    throw new ApiError(400, "The face verification session was not valid. Please start again.", "CHALLENGE_INVALID");
  }
  return { challenge, actions };
}

async function loadActiveTemplate(userId: string): Promise<StoredTemplate | null> {
  const profile = await prisma.biometricProfile.findUnique({ where: { userId } });
  if (!profile || profile.enrolmentStatus !== "ACTIVE") return null;
  const decrypted = decryptBiometric<StoredTemplate>(profile.encryptedBiometricTemplate);
  return parseStoredTemplate(decrypted);
}

async function findClosestOtherProfile(userId: string, descriptors: number[][]) {
  const profiles = await prisma.biometricProfile.findMany({
    where: { enrolmentStatus: "ACTIVE", userId: { not: userId } },
    select: { id: true, userId: true, encryptedBiometricTemplate: true },
  });
  let closest: { profileId: string; userId: string; distance: number } | null = null;
  for (const profile of profiles) {
    const template = parseStoredTemplate(decryptBiometric<StoredTemplate>(profile.encryptedBiometricTemplate));
    if (!template) continue;
    const distance = templateDistance(descriptors, template.descriptors);
    if (!closest || distance < closest.distance) {
      closest = { profileId: profile.id, userId: profile.userId, distance };
    }
  }
  return closest;
}

/**
 * Enrols (or re-enrols) a student's face.
 *  - REGISTRATION: first enrolment during sign-up; activates the account when clear.
 *  - RE_ENROLMENT: requires authorised review before replacing the stored template.
 * Duplicate faces are rejected (confident match) or routed to manual review
 * (uncertain match) without disclosing the existing account.
 */
export async function enrolFace(options: {
  user: { id: string; accountStatus: string; emailVerifiedAt: Date | null };
  challengeId: string;
  evidence: FaceEvidence;
  mode: EnrolmentMode;
  request?: Request;
}) {
  const { user, mode, evidence, request } = options;
  const { actions } = await consumeChallenge(options.challengeId, user.id, "ENROLMENT");

  const result = evaluateFaceEvidence(mode === "REGISTRATION" ? "ENROLMENT" : "REVIEW", actions, evidence);
  if (!result.passed || !result.primaryDescriptor || !result.goodDescriptors.length) {
    await logBiometric({
      userId: user.id,
      verificationStatus: "FAILED",
      livenessStatus: result.failureCode === "LIVENESS_FAILED" || result.failureCode === "INVALID_EVIDENCE" ? "FAILED" : "PASSED",
      matchResult: "NOT_CHECKED",
      failureCategory: result.failureCode || "LIVENESS_FAILED",
      purpose: "ENROLMENT",
      request,
    });
    await audit(user.id, "BIOMETRIC_ENROLMENT_FAILED", "biometric_profile", user.id, {
      stage: mode,
      failureCode: result.failureCode,
      motionRatio: round(result.motionRatio, 2),
      blinkCount: result.blinkCount,
    });
    throw new ApiError(422, result.failureReason || "We could not verify a live face. Please try again.", result.failureCode || "LIVENESS_FAILED");
  }

  const descriptors = buildTemplateDescriptors(result.goodDescriptors);
  const template: StoredTemplate = { version: 1, descriptors, createdAt: new Date().toISOString() };
  const encryptedTemplate = encryptBiometric(template);

  const duplicateThreshold = await getSettingNumber("face_duplicate_threshold", SETTING_DEFAULTS.face_duplicate_threshold);
  const reviewThreshold = await getSettingNumber("face_review_threshold", SETTING_DEFAULTS.face_review_threshold);
  const closest = await findClosestOtherProfile(user.id, descriptors);

  if (closest && closest.distance <= duplicateThreshold) {
    await logBiometric({
      userId: user.id,
      verificationStatus: "FAILED",
      livenessStatus: "PASSED",
      matchResult: "DUPLICATE",
      distance: round(closest.distance),
      similarity: round(Math.max(0, 1 - closest.distance)),
      failureCategory: "DUPLICATE_FACE",
      purpose: "ENROLMENT",
      request,
    });
    await audit(user.id, "BIOMETRIC_DUPLICATE_REJECTED", "biometric_profile", user.id, {
      stage: mode,
      distance: round(closest.distance),
    });
    await logAuthEvent({
      userId: user.id,
      eventType: "BIOMETRIC_ENROLMENT",
      status: "FAILURE",
      failureCategory: "DUPLICATE_FACE",
      request,
    });
    throw new ApiError(
      409,
      mode === "REGISTRATION"
        ? "Registration failed. This facial identity has already been registered by another user."
        : "This facial identity is already linked to another student account. Contact your university administrator if you believe this is a mistake.",
      "FACE_ALREADY_REGISTERED",
    );
  }

  const needsReview = mode === "RE_ENROLMENT" || (closest !== null && closest.distance <= reviewThreshold);
  if (needsReview) {
    // Replace any earlier pending request from this user.
    await prisma.biometricEnrolmentRequest.updateMany({
      where: { userId: user.id, status: "PENDING" },
      data: { status: "SUPERSEDED", reviewedAt: new Date(), reviewNote: "Replaced by a newer face capture." },
    });
    const review = await prisma.biometricEnrolmentRequest.create({
      data: {
        userId: user.id,
        reason: mode === "RE_ENROLMENT" ? "RE_ENROLMENT" : "DUPLICATE_UNCERTAIN",
        encryptedTemplate,
        descriptorCount: descriptors.length,
        qualityScore: round(result.qualityScore, 3),
        livenessScore: round(result.score, 3),
        closestDistance: closest ? round(closest.distance) : null,
      },
    });
    await logBiometric({
      userId: user.id,
      verificationStatus: "REVIEW",
      livenessStatus: "PASSED",
      matchResult: mode === "RE_ENROLMENT" ? "RE_ENROLMENT" : "POSSIBLE_DUPLICATE",
      distance: closest ? round(closest.distance) : null,
      purpose: "ENROLMENT",
      request,
    });
    await audit(user.id, "BIOMETRIC_ENROLMENT_REVIEW", "biometric_enrolment_request", review.id, {
      stage: mode,
      reason: review.reason,
      closestDistance: closest ? round(closest.distance) : null,
    });
    await logAuthEvent({ userId: user.id, eventType: "BIOMETRIC_ENROLMENT", status: "INFO", failureCategory: "PENDING_REVIEW", request });
    return { status: "PENDING_REVIEW" as const, requestId: review.id };
  }

  const now = new Date();
  await prisma.$transaction([
    prisma.biometricProfile.upsert({
      where: { userId: user.id },
      create: {
        userId: user.id,
        provider: "LOCAL",
        providerIdentityReference: `local:${user.id}`,
        encryptedBiometricTemplate: encryptedTemplate,
        enrolmentStatus: "ACTIVE",
        qualityScore: round(result.qualityScore, 3),
        livenessScore: round(result.score, 3),
        descriptorCount: descriptors.length,
        enrolledAt: now,
      },
      update: {
        encryptedBiometricTemplate: encryptedTemplate,
        enrolmentStatus: "ACTIVE",
        qualityScore: round(result.qualityScore, 3),
        livenessScore: round(result.score, 3),
        descriptorCount: descriptors.length,
        enrolledAt: now,
        revokedAt: null,
      },
    }),
    prisma.user.update({
      where: { id: user.id },
      data: {
        accountStatus: "ACTIVE",
        biometricConsentAt: now,
        registrationTokenHash: null,
        registrationExpiresAt: null,
      },
    }),
    // A successful (re-)enrolment fulfils any open recovery request.
    prisma.biometricEnrolmentRequest.updateMany({
      where: { userId: user.id, status: "PENDING", reason: "RECOVERY" },
      data: { status: "APPROVED", reviewedAt: now, reviewNote: "Completed: the student re-enrolled their face." },
    }),
  ]);

  await logBiometric({
    userId: user.id,
    verificationStatus: "VERIFIED",
    livenessStatus: "PASSED",
    matchResult: "ENROLLED",
    purpose: "ENROLMENT",
    request,
  });
  await audit(user.id, "BIOMETRIC_ENROLLED", "biometric_profile", user.id, {
    stage: mode,
    descriptors: descriptors.length,
    qualityScore: round(result.qualityScore, 3),
    livenessScore: round(result.score, 3),
  });
  await logAuthEvent({ userId: user.id, eventType: "BIOMETRIC_ENROLMENT", status: "SUCCESS", request });
  return { status: "ACTIVE" as const };
}

/**
 * One-to-one face verification for attendance. Compares the live face with the
 * template enrolled for the signed-in student and, on success, issues a
 * short-lived single-use token bound to that student and attendance session.
 */
export async function verifyFace(options: {
  user: { id: string };
  sessionId: string;
  challengeId: string;
  evidence: FaceEvidence;
  request?: Request;
}) {
  const { user, sessionId, evidence, request } = options;
  const { actions } = await consumeChallenge(options.challengeId, user.id, "ATTENDANCE");

  const template = await loadActiveTemplate(user.id);
  if (!template) {
    await logBiometric({
      userId: user.id,
      verificationStatus: "FAILED",
      livenessStatus: "NOT_CHECKED",
      matchResult: "NOT_ENROLLED",
      failureCategory: "FACE_ENROLMENT_REQUIRED",
      purpose: "ATTENDANCE",
      sessionId,
      request,
    });
    throw new ApiError(403, "Face enrolment is required before you can mark attendance. Complete face enrolment in your profile first.", "FACE_ENROLMENT_REQUIRED");
  }

  const result = evaluateFaceEvidence("ATTENDANCE", actions, evidence);
  if (!result.passed || !result.primaryDescriptor) {
    await logBiometric({
      userId: user.id,
      verificationStatus: "FAILED",
      livenessStatus: result.failureCode === "LIVENESS_FAILED" || result.failureCode === "INVALID_EVIDENCE" ? "FAILED" : "PASSED",
      matchResult: "NOT_CHECKED",
      failureCategory: result.failureCode || "LIVENESS_FAILED",
      purpose: "ATTENDANCE",
      sessionId,
      request,
    });
    await audit(user.id, "BIOMETRIC_VERIFICATION_FAILED", "attendance_session", sessionId, {
      failureCode: result.failureCode,
      livenessStatus: "FAILED",
    });
    throw new ApiError(422, result.failureReason || "We could not verify a live face. Please try again.", result.failureCode || "LIVENESS_FAILED");
  }

  const distance = distanceToTemplate(result.primaryDescriptor, template.descriptors);
  const threshold = await getSettingNumber("face_match_threshold", SETTING_DEFAULTS.face_match_threshold);
  const similarity = round(Math.max(0, 1 - distance));

  if (distance > threshold) {
    await logBiometric({
      userId: user.id,
      verificationStatus: "FAILED",
      livenessStatus: "PASSED",
      matchResult: "NO_MATCH",
      distance: round(distance),
      similarity,
      failureCategory: "FACE_MISMATCH",
      purpose: "ATTENDANCE",
      sessionId,
      request,
    });
    await audit(user.id, "BIOMETRIC_VERIFICATION_FAILED", "attendance_session", sessionId, {
      failureCode: "FACE_MISMATCH",
      distance: round(distance),
      threshold,
    });
    await logAuthEvent({ userId: user.id, eventType: "FACE_VERIFICATION", status: "FAILURE", failureCategory: "FACE_MISMATCH", request });
    // Never suspend the account for a failed match: the student may simply
    // not be positioned well, or someone else may be trying to use their account.
    throw new ApiError(
      403,
      "Face verification failed. The face seen does not match the student enrolled on this account. If someone else is trying to use your account, your attendance is protected. If you are having trouble, try again in better light or use assisted verification.",
      "FACE_MISMATCH",
      { similarity },
    );
  }

  const ttlSeconds = await getSettingNumber("face_token_ttl_seconds", SETTING_DEFAULTS.face_token_ttl_seconds);
  const token = newToken(32);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  await prisma.$transaction([
    prisma.faceVerificationToken.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        sessionId,
        similarity,
        livenessStatus: "PASSED",
        expiresAt,
      },
    }),
    prisma.biometricProfile.update({ where: { userId: user.id }, data: { lastVerifiedAt: new Date() } }),
  ]);
  await logBiometric({
    userId: user.id,
    verificationStatus: "VERIFIED",
    livenessStatus: "PASSED",
    matchResult: "MATCH",
    distance: round(distance),
    similarity,
    purpose: "ATTENDANCE",
    sessionId,
    request,
  });
  await audit(user.id, "BIOMETRIC_VERIFIED", "attendance_session", sessionId, {
    distance: round(distance),
    similarity,
    livenessScore: round(result.score, 3),
  });
  await logAuthEvent({ userId: user.id, eventType: "FACE_VERIFICATION", status: "SUCCESS", request });
  return { verificationToken: token, expiresAt, similarity, matchDistance: round(distance), livenessScore: round(result.score, 3) };
}

export async function requireFaceVerificationToken(options: { userId: string; sessionId: string; token: string }) {
  const record = await prisma.faceVerificationToken.findUnique({ where: { tokenHash: hashToken(options.token) } });
  if (!record) {
    throw new ApiError(403, "Verify your face before marking attendance.", "FACE_VERIFICATION_REQUIRED");
  }
  if (record.userId !== options.userId || record.sessionId !== options.sessionId) {
    throw new ApiError(403, "This face verification is not valid for this attendance session. Please verify your face again.", "FACE_TOKEN_INVALID");
  }
  if (record.usedAt) {
    throw new ApiError(409, "This face verification was already used. Please verify your face again.", "FACE_TOKEN_USED");
  }
  if (record.expiresAt <= new Date()) {
    throw new ApiError(403, "Your face verification expired. Please verify your face again.", "FACE_TOKEN_EXPIRED");
  }
  return record;
}

export async function consumeFaceVerificationToken(id: string) {
  const consumed = await prisma.faceVerificationToken.updateMany({
    where: { id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (consumed.count !== 1) {
    throw new ApiError(409, "This face verification was already used. Please verify your face again.", "FACE_TOKEN_USED");
  }
}

/** Authorised manual review of an uncertain duplicate or re-enrolment request. */
export async function reviewEnrolmentRequest(options: {
  requestId: string;
  reviewerId: string;
  decision: "APPROVE" | "REJECT";
  note?: string | null;
}) {
  const review = await prisma.biometricEnrolmentRequest.findUnique({ where: { id: options.requestId }, include: { user: true } });
  if (!review) throw new ApiError(404, "Review request not found.", "NOT_FOUND");
  if (review.status !== "PENDING") throw new ApiError(409, "This request has already been reviewed.", "ALREADY_REVIEWED");
  const now = new Date();
  const note = options.note?.trim() || null;

  if (options.decision === "REJECT") {
    await prisma.biometricEnrolmentRequest.update({
      where: { id: review.id },
      data: { status: "REJECTED", reviewedBy: options.reviewerId, reviewedAt: now, reviewNote: note },
    });
    await audit(options.reviewerId, "BIOMETRIC_REVIEW_REJECTED", "biometric_enrolment_request", review.id, { userId: review.userId, reason: review.reason });
    if (review.reason === "RECOVERY") {
      await notify(review.userId, "Recovery request not approved", "Your face verification recovery request was not approved. Contact your university administrator or ask your course representative for an assisted attendance.", "WARNING", review.id);
    } else {
      await notify(review.userId, "Face enrolment not approved", "Your face enrolment could not be approved. Please capture your face again in good lighting or contact your administrator.", "WARNING", review.id);
    }
    return { status: "REJECTED" as const };
  }

  // Recovery requests carry no new template: approving one revokes the stored
  // reference so the student can enrol a fresh face (with full duplicate checks).
  if (review.reason === "RECOVERY") {
    await prisma.$transaction([
      prisma.biometricProfile.updateMany({
        where: { userId: review.userId, enrolmentStatus: "ACTIVE" },
        data: { enrolmentStatus: "REVOKED", revokedAt: now },
      }),
      prisma.biometricEnrolmentRequest.update({
        where: { id: review.id },
        data: { status: "APPROVED", reviewedBy: options.reviewerId, reviewedAt: now, reviewNote: note },
      }),
    ]);
    await audit(options.reviewerId, "BIOMETRIC_RECOVERY_APPROVED", "biometric_enrolment_request", review.id, { userId: review.userId });
    await logBiometric({ userId: review.userId, verificationStatus: "VERIFIED", livenessStatus: "PASSED", matchResult: "RECOVERY_APPROVED", purpose: "REVIEW" });
    await notify(review.userId, "Recovery request approved", "Your face verification recovery request was approved. Your previous face reference has been reset — open Face ID to enrol your face again.", "SUCCESS", review.id);
    return { status: "APPROVED" as const };
  }

  if (!review.encryptedTemplate) throw new ApiError(500, "The stored face template could not be read.", "TEMPLATE_UNREADABLE");
  const template = parseStoredTemplate(decryptBiometric<StoredTemplate>(review.encryptedTemplate));
  if (!template) throw new ApiError(500, "The stored face template could not be read.", "TEMPLATE_UNREADABLE");
  const duplicateThreshold = await getSettingNumber("face_duplicate_threshold", SETTING_DEFAULTS.face_duplicate_threshold);
  const closest = await findClosestOtherProfile(review.userId, template.descriptors);
  if (closest && closest.distance <= duplicateThreshold) {
    await prisma.biometricEnrolmentRequest.update({
      where: { id: review.id },
      data: { status: "REJECTED", reviewedBy: options.reviewerId, reviewedAt: now, reviewNote: note || "Duplicate face detected during review." },
    });
    await audit(options.reviewerId, "BIOMETRIC_REVIEW_REJECTED", "biometric_enrolment_request", review.id, { userId: review.userId, reason: "DUPLICATE_FACE_AT_REVIEW", distance: round(closest.distance) });
    await notify(review.userId, "Face enrolment not approved", "Your face enrolment could not be approved because it matches another registered identity.", "WARNING", review.id);
    throw new ApiError(409, "This facial identity matches another enrolled student. The request cannot be approved.", "FACE_ALREADY_REGISTERED");
  }

  const encryptedTemplate = encryptBiometric(template);
  await prisma.$transaction([
    prisma.biometricProfile.upsert({
      where: { userId: review.userId },
      create: {
        userId: review.userId,
        provider: "LOCAL",
        providerIdentityReference: `local:${review.userId}`,
        encryptedBiometricTemplate: encryptedTemplate,
        enrolmentStatus: "ACTIVE",
        qualityScore: review.qualityScore,
        livenessScore: review.livenessScore,
        descriptorCount: template.descriptors.length,
        enrolledAt: now,
      },
      update: {
        encryptedBiometricTemplate: encryptedTemplate,
        enrolmentStatus: "ACTIVE",
        qualityScore: review.qualityScore,
        livenessScore: review.livenessScore,
        descriptorCount: template.descriptors.length,
        enrolledAt: now,
        revokedAt: null,
      },
    }),
    prisma.user.update({
      where: { id: review.userId },
      data: {
        accountStatus: "ACTIVE",
        biometricConsentAt: review.user.biometricConsentAt ?? now,
        registrationTokenHash: null,
        registrationExpiresAt: null,
      },
    }),
    prisma.biometricEnrolmentRequest.update({
      where: { id: review.id },
      data: { status: "APPROVED", reviewedBy: options.reviewerId, reviewedAt: now, reviewNote: note },
    }),
  ]);
  await logBiometric({ userId: review.userId, verificationStatus: "VERIFIED", livenessStatus: "PASSED", matchResult: "REVIEW_APPROVED", purpose: "REVIEW" });
  await audit(options.reviewerId, "BIOMETRIC_REVIEW_APPROVED", "biometric_enrolment_request", review.id, { userId: review.userId, reason: review.reason });
  await notify(review.userId, "Face enrolment approved", "Your face enrolment was approved. You can now mark attendance with face verification.", "SUCCESS", review.id);
  return { status: "APPROVED" as const };
}
