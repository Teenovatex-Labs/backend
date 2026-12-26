ALTER TABLE "application_windows" ADD COLUMN "archived_at" TIMESTAMP(3);
CREATE INDEX "application_windows_archived_at_idx" ON "application_windows"("archived_at");
ALTER TABLE "applications" ADD COLUMN "decision_email_subject" TEXT,
ADD COLUMN "decision_email_body" TEXT;
ALTER TABLE "invitations" ADD COLUMN "birth_date" DATE;
