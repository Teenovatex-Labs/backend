-- Add one optional group conversation per class without changing existing conversations.
ALTER TABLE "conversations" ADD COLUMN "class_id" TEXT;

CREATE UNIQUE INDEX "conversations_class_id_key" ON "conversations"("class_id");

ALTER TABLE "conversations"
ADD CONSTRAINT "conversations_class_id_fkey"
FOREIGN KEY ("class_id") REFERENCES "classes"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

-- Existing open classes need their chat available immediately after deployment.
INSERT INTO "conversations" ("id", "class_id", "created_at", "updated_at")
SELECT gen_random_uuid()::TEXT, "classes"."id", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "classes"
WHERE "classes"."status" = 'open'::"ClassStatus"
ON CONFLICT ("class_id") DO NOTHING;

INSERT INTO "conversation_members" ("conversation_id", "user_id", "last_read_at")
SELECT "conversations"."id", "participants"."user_id", CURRENT_TIMESTAMP
FROM "conversations"
JOIN "classes" ON "classes"."id" = "conversations"."class_id"
CROSS JOIN LATERAL (
  SELECT "classes"."tutor_id" AS "user_id"
  UNION
  SELECT "enrollments"."user_id"
  FROM "enrollments"
  WHERE "enrollments"."class_id" = "classes"."id"
    AND "enrollments"."status" = 'active'::"EnrollmentStatus"
) AS "participants"
WHERE "classes"."status" = 'open'::"ClassStatus"
ON CONFLICT ("conversation_id", "user_id") DO NOTHING;
