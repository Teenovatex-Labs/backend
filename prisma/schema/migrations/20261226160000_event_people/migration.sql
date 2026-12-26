-- AlterTable
ALTER TABLE "event_mail" ALTER COLUMN "event_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "event_people" (
    "email" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "is_minor" BOOLEAN NOT NULL DEFAULT false,
    "guardian_name" TEXT,
    "guardian_email" TEXT,
    "past_visits" INTEGER NOT NULL DEFAULT 0,
    "first_seen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_people_pkey" PRIMARY KEY ("email")
);

-- CreateIndex
CREATE INDEX "event_people_last_seen_idx" ON "event_people"("last_seen");


-- Everyone already on a guest list, using their most recent details.
INSERT INTO "event_people" ("email", "full_name", "is_minor", "guardian_name", "guardian_email", "first_seen", "last_seen")
SELECT DISTINCT ON (g."email") g."email", g."full_name", g."is_minor", g."guardian_name", g."guardian_email",
       (SELECT MIN(x."created_at") FROM "event_guests" x WHERE x."email" = g."email"), g."created_at"
FROM "event_guests" g
ORDER BY g."email", g."created_at" DESC
ON CONFLICT ("email") DO NOTHING;
