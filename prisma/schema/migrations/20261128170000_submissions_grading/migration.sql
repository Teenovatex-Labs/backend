CREATE TYPE "SubmissionStatus" AS ENUM ('submitted', 'returned');

CREATE TABLE "submissions" (
    "id" TEXT NOT NULL,
    "assignment_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "text" TEXT,
    "link" TEXT,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "is_late" BOOLEAN NOT NULL DEFAULT false,
    "status" "SubmissionStatus" NOT NULL DEFAULT 'submitted',
    CONSTRAINT "submissions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "grades" (
    "submission_id" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "feedback" TEXT NOT NULL,
    "graded_by" TEXT NOT NULL,
    "graded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "grades_pkey" PRIMARY KEY ("submission_id")
);

CREATE UNIQUE INDEX "submissions_assignment_id_user_id_key" ON "submissions"("assignment_id", "user_id");
CREATE INDEX "submissions_assignment_id_status_submitted_at_idx" ON "submissions"("assignment_id", "status", "submitted_at");
CREATE INDEX "grades_graded_by_graded_at_idx" ON "grades"("graded_by", "graded_at");

ALTER TABLE "submissions"
ADD CONSTRAINT "submissions_assignment_id_fkey"
FOREIGN KEY ("assignment_id") REFERENCES "assignments"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "submissions"
ADD CONSTRAINT "submissions_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "grades"
ADD CONSTRAINT "grades_submission_id_fkey"
FOREIGN KEY ("submission_id") REFERENCES "submissions"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "grades"
ADD CONSTRAINT "grades_graded_by_fkey"
FOREIGN KEY ("graded_by") REFERENCES "users"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
