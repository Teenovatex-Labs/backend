CREATE TYPE "PartnerKind" AS ENUM ('investor', 'grant_maker', 'sponsor', 'other');

CREATE TABLE "partner_profiles" (
    "user_id" TEXT NOT NULL,
    "organization" TEXT NOT NULL DEFAULT 'Unspecified',
    "kind" "PartnerKind" NOT NULL DEFAULT 'other',
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partner_profiles_pkey" PRIMARY KEY ("user_id")
);

ALTER TABLE "partner_profiles"
ADD CONSTRAINT "partner_profiles_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "partner_profiles" ("user_id", "updated_at")
SELECT "id", CURRENT_TIMESTAMP FROM "users" WHERE "role" = 'partner'
ON CONFLICT ("user_id") DO NOTHING;
