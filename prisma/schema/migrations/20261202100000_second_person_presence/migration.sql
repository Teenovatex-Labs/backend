-- Additive safeguarding fields for second-person presence confirmation (#130).
ALTER TABLE "class_sessions"
ADD COLUMN "second_person_confirmed_at" TIMESTAMP(3),
ADD COLUMN "second_person_confirmed_by" TEXT,
ADD COLUMN "presence_flagged_at" TIMESTAMP(3);

CREATE INDEX "class_sessions_second_person_id_starts_at_idx"
ON "class_sessions"("second_person_id", "starts_at");

CREATE INDEX "class_sessions_second_person_confirmed_at_ends_at_idx"
ON "class_sessions"("second_person_confirmed_at", "ends_at");
