-- CreateEnum
CREATE TYPE "HostedEventStatus" AS ENUM ('draft', 'published', 'cancelled');

-- CreateEnum
CREATE TYPE "EventOrganizerRole" AS ENUM ('cohost', 'checkin');

-- CreateEnum
CREATE TYPE "EventGuestStatus" AS ENUM ('invited', 'pending', 'approved', 'waitlisted', 'declined', 'cancelled');

-- CreateEnum
CREATE TYPE "EventSignerType" AS ENUM ('guest', 'guardian_if_minor');

-- CreateEnum
CREATE TYPE "EventSignatureStatus" AS ENUM ('sent', 'viewed', 'signed', 'declined', 'voided');

-- CreateEnum
CREATE TYPE "EventCampaignStatus" AS ENUM ('scheduled', 'done', 'cancelled');

-- CreateEnum
CREATE TYPE "EventMailStatus" AS ENUM ('queued', 'sending', 'sent', 'failed');

-- CreateTable
CREATE TABLE "hosted_events" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3),
    "timezone" TEXT NOT NULL DEFAULT 'Africa/Lagos',
    "location" TEXT,
    "hide_location" BOOLEAN NOT NULL DEFAULT true,
    "cover_url" TEXT,
    "capacity" INTEGER,
    "status" "HostedEventStatus" NOT NULL DEFAULT 'draft',
    "listed" BOOLEAN NOT NULL DEFAULT true,
    "registration_open" BOOLEAN NOT NULL DEFAULT true,
    "approval_required" BOOLEAN NOT NULL DEFAULT false,
    "waitlist_enabled" BOOLEAN NOT NULL DEFAULT true,
    "questions" JSONB NOT NULL DEFAULT '[]',
    "auto_reminders" BOOLEAN NOT NULL DEFAULT true,
    "sign_reminder_days" INTEGER NOT NULL DEFAULT 3,
    "feedback_email" BOOLEAN NOT NULL DEFAULT true,
    "show_guests" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hosted_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_organizers" (
    "event_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" "EventOrganizerRole" NOT NULL DEFAULT 'cohost',
    "added_by" TEXT,
    "listed" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_organizers_pkey" PRIMARY KEY ("event_id","user_id")
);

-- CreateTable
CREATE TABLE "event_guests" (
    "id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "user_id" TEXT,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "is_minor" BOOLEAN NOT NULL DEFAULT false,
    "guardian_name" TEXT,
    "guardian_email" TEXT,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "show_name" BOOLEAN NOT NULL DEFAULT false,
    "status" "EventGuestStatus" NOT NULL DEFAULT 'pending',
    "code" TEXT NOT NULL,
    "checked_in_at" TIMESTAMP(3),
    "checked_in_by" TEXT,
    "feedback_rating" INTEGER,
    "feedback_text" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "event_guests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_documents" (
    "id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "signer" "EventSignerType" NOT NULL DEFAULT 'guardian_if_minor',
    "required" BOOLEAN NOT NULL DEFAULT true,
    "fields" JSONB NOT NULL DEFAULT '[]',
    "page_count" INTEGER NOT NULL,
    "file" BYTEA NOT NULL,
    "sha256" TEXT NOT NULL,
    "sent_at" TIMESTAMP(3),
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_signatures" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "guest_id" TEXT NOT NULL,
    "signer_name" TEXT NOT NULL,
    "signer_email" TEXT NOT NULL,
    "status" "EventSignatureStatus" NOT NULL DEFAULT 'sent',
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "viewed_at" TIMESTAMP(3),
    "signed_at" TIMESTAMP(3),
    "declined_at" TIMESTAMP(3),
    "decline_reason" TEXT,
    "reminded_at" TIMESTAMP(3),
    "signed_name" TEXT,
    "ip" TEXT,
    "user_agent" TEXT,
    "signed_file" BYTEA,
    "signed_sha256" TEXT,

    CONSTRAINT "event_signatures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_campaigns" (
    "id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "next_send_at" TIMESTAMP(3) NOT NULL,
    "repeat_days" INTEGER,
    "repeat_until" TIMESTAMP(3),
    "runs" INTEGER NOT NULL DEFAULT 0,
    "status" "EventCampaignStatus" NOT NULL DEFAULT 'scheduled',
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_mail" (
    "id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "campaign_id" TEXT,
    "to" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "status" "EventMailStatus" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimed_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_mail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_opt_outs" (
    "email" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_opt_outs_pkey" PRIMARY KEY ("email")
);

-- CreateIndex
CREATE UNIQUE INDEX "hosted_events_slug_key" ON "hosted_events"("slug");

-- CreateIndex
CREATE INDEX "hosted_events_status_starts_at_idx" ON "hosted_events"("status", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "event_guests_code_key" ON "event_guests"("code");

-- CreateIndex
CREATE INDEX "event_guests_event_id_status_idx" ON "event_guests"("event_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "event_guests_event_id_email_key" ON "event_guests"("event_id", "email");

-- CreateIndex
CREATE INDEX "event_documents_event_id_idx" ON "event_documents"("event_id");

-- CreateIndex
CREATE INDEX "event_signatures_status_idx" ON "event_signatures"("status");

-- CreateIndex
CREATE UNIQUE INDEX "event_signatures_document_id_guest_id_key" ON "event_signatures"("document_id", "guest_id");

-- CreateIndex
CREATE INDEX "event_campaigns_status_next_send_at_idx" ON "event_campaigns"("status", "next_send_at");

-- CreateIndex
CREATE UNIQUE INDEX "event_mail_dedupe_key_key" ON "event_mail"("dedupe_key");

-- CreateIndex
CREATE INDEX "event_mail_status_created_at_idx" ON "event_mail"("status", "created_at");

-- AddForeignKey
ALTER TABLE "event_organizers" ADD CONSTRAINT "event_organizers_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "hosted_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_organizers" ADD CONSTRAINT "event_organizers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_guests" ADD CONSTRAINT "event_guests_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "hosted_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_guests" ADD CONSTRAINT "event_guests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_documents" ADD CONSTRAINT "event_documents_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "hosted_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_signatures" ADD CONSTRAINT "event_signatures_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "event_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_signatures" ADD CONSTRAINT "event_signatures_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "event_guests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_campaigns" ADD CONSTRAINT "event_campaigns_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "hosted_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_mail" ADD CONSTRAINT "event_mail_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "hosted_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_mail" ADD CONSTRAINT "event_mail_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "event_campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

