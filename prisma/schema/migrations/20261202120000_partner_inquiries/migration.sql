CREATE TYPE "PartnerInquiryKind" AS ENUM ('grant', 'sponsorship', 'investment', 'other');
CREATE TYPE "PartnerInquiryStatus" AS ENUM ('new', 'contacted', 'closed');

CREATE TABLE "partner_inquiries" (
    "id" TEXT NOT NULL,
    "partner_id" TEXT,
    "email" TEXT,
    "name" TEXT,
    "source_topic" TEXT,
    "kind" "PartnerInquiryKind" NOT NULL,
    "message" TEXT NOT NULL,
    "intended_amount_usd" TEXT,
    "status" "PartnerInquiryStatus" NOT NULL DEFAULT 'new',
    "handled_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partner_inquiries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "partner_inquiries_contact_ck" CHECK (
        ("partner_id" IS NOT NULL AND "email" IS NULL)
        OR ("partner_id" IS NULL AND "email" IS NOT NULL)
    ),
    CONSTRAINT "partner_inquiries_source_topic_ck" CHECK (
        "source_topic" IS NULL OR "source_topic" IN ('partner', 'sponsor', 'donate')
    )
);

CREATE INDEX "partner_inquiries_status_created_at_idx" ON "partner_inquiries"("status", "created_at");
CREATE INDEX "partner_inquiries_partner_id_idx" ON "partner_inquiries"("partner_id");

ALTER TABLE "partner_inquiries"
ADD CONSTRAINT "partner_inquiries_partner_id_fkey"
FOREIGN KEY ("partner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "partner_inquiries"
ADD CONSTRAINT "partner_inquiries_handled_by_fkey"
FOREIGN KEY ("handled_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
