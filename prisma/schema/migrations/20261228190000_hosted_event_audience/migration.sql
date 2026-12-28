ALTER TABLE "hosted_events" ADD COLUMN "audience" TEXT NOT NULL DEFAULT 'global';
ALTER TABLE "hosted_events" ADD CONSTRAINT "hosted_events_audience_check" CHECK ("audience" IN ('global', 'teenovators'));
