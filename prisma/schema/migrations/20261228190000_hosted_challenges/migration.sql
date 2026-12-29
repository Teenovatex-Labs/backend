CREATE TYPE "HostedEventKind" AS ENUM ('event', 'challenge');
ALTER TABLE "hosted_events" ADD COLUMN "kind" "HostedEventKind" NOT NULL DEFAULT 'event', ADD COLUMN "challenge_brief" TEXT, ADD COLUMN "challenge_images" JSONB NOT NULL DEFAULT '[]', ADD COLUMN "challenge_rules" TEXT, ADD COLUMN "judging_criteria" TEXT, ADD COLUMN "prizes" TEXT, ADD COLUMN "submission_guide" TEXT, ADD COLUMN "submission_link" TEXT, ADD COLUMN "submission_mode" TEXT NOT NULL DEFAULT 'internal', ADD COLUMN "submission_deadline" TIMESTAMP(3), ADD COLUMN "launch_prompt" TEXT, ADD COLUMN "launch_locked" BOOLEAN NOT NULL DEFAULT TRUE, ADD COLUMN "require_repo" BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN "require_demo" BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN "allow_resubmission" BOOLEAN NOT NULL DEFAULT TRUE, ADD COLUMN "max_team_size" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "event_guests" ADD COLUMN "launch_code" TEXT, ADD COLUMN "launched_at" TIMESTAMP(3);
CREATE UNIQUE INDEX "event_guests_launch_code_key" ON "event_guests"("launch_code");
CREATE TABLE "challenge_submissions" (
  "id" TEXT NOT NULL,
  "guest_id" TEXT NOT NULL,
  "event_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "project_url" TEXT NOT NULL,
  "repo_url" TEXT,
  "demo_url" TEXT,
  "proof" TEXT NOT NULL,
  "teammates" JSONB NOT NULL DEFAULT '[]',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "challenge_submissions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "challenge_submissions_guest_id_key" ON "challenge_submissions"("guest_id");
CREATE INDEX "challenge_submissions_event_id_created_at_idx" ON "challenge_submissions"("event_id", "created_at");
ALTER TABLE "challenge_submissions" ADD CONSTRAINT "challenge_submissions_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "event_guests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "challenge_submissions" ADD CONSTRAINT "challenge_submissions_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "hosted_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
