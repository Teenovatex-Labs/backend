ALTER TABLE "projects"
ADD COLUMN "showcase_opt_in" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "showcase_opted_in_at" TIMESTAMP(3),
ADD COLUMN "showcase_opted_in_by" TEXT;

CREATE INDEX "projects_hidden_showcase_opt_in_showcase_opted_in_at_idx"
ON "projects"("hidden", "showcase_opt_in", "showcase_opted_in_at");
