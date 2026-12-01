CREATE TYPE "AssignmentStatus" AS ENUM ('draft', 'published', 'closed');

CREATE TABLE "assignments" (
    "id" TEXT NOT NULL,
    "class_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "instructions" TEXT NOT NULL,
    "due_at" TIMESTAMP(3),
    "max_points" INTEGER NOT NULL,
    "status" "AssignmentStatus" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "assignments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "assignment_resources" (
    "id" TEXT NOT NULL,
    "assignment_id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    CONSTRAINT "assignment_resources_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "assignments_class_id_status_due_at_idx" ON "assignments"("class_id", "status", "due_at");
CREATE INDEX "assignment_resources_assignment_id_idx" ON "assignment_resources"("assignment_id");

ALTER TABLE "assignments"
ADD CONSTRAINT "assignments_class_id_fkey"
FOREIGN KEY ("class_id") REFERENCES "classes"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "assignment_resources"
ADD CONSTRAINT "assignment_resources_assignment_id_fkey"
FOREIGN KEY ("assignment_id") REFERENCES "assignments"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
