-- Face verification recovery requests are stored in the same review queue as
-- enrolment reviews. They are raised before a new face capture exists, so the
-- template is optional and the student's explanation is kept alongside them.
ALTER TABLE "BiometricEnrolmentRequest" ALTER COLUMN "encryptedTemplate" DROP NOT NULL;
ALTER TABLE "BiometricEnrolmentRequest" ADD COLUMN "studentNote" TEXT;
