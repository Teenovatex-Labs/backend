-- CreateTable
CREATE TABLE "program_slots" (
    "id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "capacity" INTEGER NOT NULL,

    CONSTRAINT "program_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slot_bookings" (
    "slot_id" TEXT NOT NULL,
    "guest_id" TEXT NOT NULL,

    CONSTRAINT "slot_bookings_pkey" PRIMARY KEY ("slot_id","guest_id")
);

-- CreateTable
CREATE TABLE "builder_journals" (
    "guest_id" TEXT NOT NULL,
    "attempt" TEXT NOT NULL,
    "turning_point" TEXT NOT NULL,
    "fallback" TEXT NOT NULL,
    "help" TEXT NOT NULL,
    "reply" TEXT NOT NULL DEFAULT '',
    "mentor" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "builder_journals_pkey" PRIMARY KEY ("guest_id")
);

-- CreateTable
CREATE TABLE "panel_votes" (
    "submission_id" TEXT NOT NULL,
    "version" TIMESTAMP(3) NOT NULL,
    "judge" TEXT NOT NULL,
    "ratings" INTEGER[],
    "recused" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "panel_votes_pkey" PRIMARY KEY ("submission_id","version","judge")
);

-- CreateIndex
CREATE INDEX "program_slots_event_id_starts_at_idx" ON "program_slots"("event_id", "starts_at");

-- CreateIndex
CREATE INDEX "slot_bookings_guest_id_idx" ON "slot_bookings"("guest_id");

-- AddForeignKey
ALTER TABLE "program_slots" ADD CONSTRAINT "program_slots_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "hosted_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slot_bookings" ADD CONSTRAINT "slot_bookings_slot_id_fkey" FOREIGN KEY ("slot_id") REFERENCES "program_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slot_bookings" ADD CONSTRAINT "slot_bookings_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "event_guests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "builder_journals" ADD CONSTRAINT "builder_journals_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "event_guests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "panel_votes" ADD CONSTRAINT "panel_votes_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "challenge_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
