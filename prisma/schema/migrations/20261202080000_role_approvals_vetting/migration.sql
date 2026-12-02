-- CreateEnum
CREATE TYPE "RoleApprovalTarget" AS ENUM ('tutor', 'partner');

-- CreateEnum
CREATE TYPE "RoleApprovalStatus" AS ENUM ('pending', 'first_approved', 'approved', 'rejected');

-- CreateTable
CREATE TABLE "role_approval_requests" (
    "id" TEXT NOT NULL,
    "target_role" "RoleApprovalTarget" NOT NULL,
    "status" "RoleApprovalStatus" NOT NULL DEFAULT 'pending',
    "user_id" TEXT,
    "invitation_id" TEXT,
    "requested_by" TEXT,
    "first_approved_by" TEXT,
    "first_approved_at" TIMESTAMP(3),
    "second_approved_by" TEXT,
    "second_approved_at" TIMESTAMP(3),
    "rejected_by" TEXT,
    "rejected_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "applied_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "role_approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_vetting_checks" (
    "id" TEXT NOT NULL,
    "approval_id" TEXT NOT NULL,
    "photo_id_type" TEXT NOT NULL,
    "photo_id_checked_at" TIMESTAMP(3) NOT NULL,
    "photo_id_checked_by" TEXT NOT NULL,
    "references" JSONB NOT NULL,
    "code_of_conduct_accepted" BOOLEAN NOT NULL,
    "code_of_conduct_at" TIMESTAMP(3) NOT NULL,
    "police_clearance_checked" BOOLEAN NOT NULL DEFAULT false,
    "police_clearance_checked_at" TIMESTAMP(3),
    "police_clearance_note" TEXT,
    "recorded_by" TEXT NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "role_vetting_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "role_approval_requests_invitation_id_key" ON "role_approval_requests"("invitation_id");

-- CreateIndex
CREATE INDEX "role_approval_requests_target_role_status_idx" ON "role_approval_requests"("target_role", "status");

-- CreateIndex
CREATE INDEX "role_approval_requests_user_id_target_role_idx" ON "role_approval_requests"("user_id", "target_role");

-- Prevent concurrent duplicate open approval requests for the same user and role.
CREATE UNIQUE INDEX "role_approval_requests_active_user_role_key"
ON "role_approval_requests"("user_id", "target_role")
WHERE "user_id" IS NOT NULL AND "status" IN ('pending', 'first_approved');

-- CreateIndex
CREATE UNIQUE INDEX "role_vetting_checks_approval_id_key" ON "role_vetting_checks"("approval_id");

-- AddForeignKey
ALTER TABLE "role_approval_requests"
ADD CONSTRAINT "role_approval_requests_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_approval_requests"
ADD CONSTRAINT "role_approval_requests_invitation_id_fkey"
FOREIGN KEY ("invitation_id") REFERENCES "invitations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_vetting_checks"
ADD CONSTRAINT "role_vetting_checks_approval_id_fkey"
FOREIGN KEY ("approval_id") REFERENCES "role_approval_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
