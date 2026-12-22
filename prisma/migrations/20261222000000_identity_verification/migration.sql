-- AlterTable
ALTER TABLE "AttendanceRecord" ADD COLUMN     "faceMatchDistance" DOUBLE PRECISION,
ADD COLUMN     "faceVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "livenessStatus" TEXT;

-- AlterTable
ALTER TABLE "AuthSession" ADD COLUMN     "deviceInfo" TEXT,
ADD COLUMN     "ipAddress" TEXT,
ADD COLUMN     "lastUsedAt" TIMESTAMP(3),
ADD COLUMN     "renewedAt" TIMESTAMP(3),
ADD COLUMN     "revokedReason" TEXT,
ADD COLUMN     "sessionIdentifier" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "biometricConsentAt" TIMESTAMP(3),
ADD COLUMN     "consentAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "emailVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "failedLoginAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastLoginAt" TIMESTAMP(3),
ADD COLUMN     "lockedUntil" TIMESTAMP(3),
ADD COLUMN     "mfaEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mfaSecret" TEXT,
ADD COLUMN     "passwordChangedAt" TIMESTAMP(3),
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "registrationExpiresAt" TIMESTAMP(3),
ADD COLUMN     "registrationTokenHash" TEXT;

-- CreateTable
CREATE TABLE "StudentRegistryEntry" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "email" TEXT,
    "programme" TEXT,
    "level" TEXT,
    "departmentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudentRegistryEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailVerificationCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "purpose" TEXT NOT NULL DEFAULT 'REGISTRATION',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailVerificationCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BiometricProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'LOCAL',
    "providerIdentityReference" TEXT,
    "encryptedBiometricTemplate" TEXT NOT NULL,
    "templateVersion" INTEGER NOT NULL DEFAULT 1,
    "enrolmentStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "qualityScore" DOUBLE PRECISION,
    "livenessScore" DOUBLE PRECISION,
    "descriptorCount" INTEGER NOT NULL DEFAULT 1,
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastVerifiedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BiometricProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BiometricVerificationLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "verificationStatus" TEXT NOT NULL,
    "livenessStatus" TEXT NOT NULL,
    "matchResult" TEXT,
    "similarity" DOUBLE PRECISION,
    "distance" DOUBLE PRECISION,
    "failureCategory" TEXT,
    "purpose" TEXT NOT NULL DEFAULT 'ATTENDANCE',
    "providerReference" TEXT,
    "sessionId" TEXT,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BiometricVerificationLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthenticationLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "identifier" TEXT,
    "eventType" TEXT NOT NULL,
    "eventStatus" TEXT NOT NULL,
    "failureCategory" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthenticationLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BiometricChallenge" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "purpose" TEXT NOT NULL,
    "actions" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BiometricChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FaceVerificationToken" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "similarity" DOUBLE PRECISION,
    "livenessStatus" TEXT NOT NULL DEFAULT 'PASSED',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FaceVerificationToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BiometricEnrolmentRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT 'DUPLICATE_UNCERTAIN',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "encryptedTemplate" TEXT NOT NULL,
    "descriptorCount" INTEGER NOT NULL DEFAULT 1,
    "qualityScore" DOUBLE PRECISION,
    "livenessScore" DOUBLE PRECISION,
    "closestDistance" DOUBLE PRECISION,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BiometricEnrolmentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MfaChallenge" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MfaChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StudentRegistryEntry_studentId_key" ON "StudentRegistryEntry"("studentId");

-- CreateIndex
CREATE INDEX "StudentRegistryEntry_status_idx" ON "StudentRegistryEntry"("status");

-- CreateIndex
CREATE INDEX "EmailVerificationCode_userId_purpose_idx" ON "EmailVerificationCode"("userId", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "BiometricProfile_userId_key" ON "BiometricProfile"("userId");

-- CreateIndex
CREATE INDEX "BiometricProfile_enrolmentStatus_idx" ON "BiometricProfile"("enrolmentStatus");

-- CreateIndex
CREATE INDEX "BiometricVerificationLog_userId_createdAt_idx" ON "BiometricVerificationLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "BiometricVerificationLog_verificationStatus_idx" ON "BiometricVerificationLog"("verificationStatus");

-- CreateIndex
CREATE INDEX "AuthenticationLog_userId_createdAt_idx" ON "AuthenticationLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuthenticationLog_eventType_createdAt_idx" ON "AuthenticationLog"("eventType", "createdAt");

-- CreateIndex
CREATE INDEX "BiometricChallenge_userId_idx" ON "BiometricChallenge"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "FaceVerificationToken_tokenHash_key" ON "FaceVerificationToken"("tokenHash");

-- CreateIndex
CREATE INDEX "FaceVerificationToken_userId_sessionId_idx" ON "FaceVerificationToken"("userId", "sessionId");

-- CreateIndex
CREATE INDEX "BiometricEnrolmentRequest_status_idx" ON "BiometricEnrolmentRequest"("status");

-- CreateIndex
CREATE UNIQUE INDEX "MfaChallenge_tokenHash_key" ON "MfaChallenge"("tokenHash");

-- CreateIndex
CREATE INDEX "MfaChallenge_userId_idx" ON "MfaChallenge"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "User_registrationTokenHash_key" ON "User"("registrationTokenHash");

-- CreateIndex
CREATE INDEX "User_accountStatus_idx" ON "User"("accountStatus");

-- AddForeignKey
ALTER TABLE "EmailVerificationCode" ADD CONSTRAINT "EmailVerificationCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BiometricProfile" ADD CONSTRAINT "BiometricProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BiometricVerificationLog" ADD CONSTRAINT "BiometricVerificationLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthenticationLog" ADD CONSTRAINT "AuthenticationLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BiometricChallenge" ADD CONSTRAINT "BiometricChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FaceVerificationToken" ADD CONSTRAINT "FaceVerificationToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BiometricEnrolmentRequest" ADD CONSTRAINT "BiometricEnrolmentRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MfaChallenge" ADD CONSTRAINT "MfaChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

