ALTER TABLE "marriage_compatibility"
  ADD COLUMN "divorceWarningDeadlineYear" INTEGER,
  ADD COLUMN "lastScoreLowFactors" JSONB NOT NULL DEFAULT '[]';