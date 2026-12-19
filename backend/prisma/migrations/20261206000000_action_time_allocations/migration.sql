ALTER TABLE "action_history" ADD COLUMN "familyTimeBlocks" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "yearly_time_allocations" (
    "playerId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "items" JSONB NOT NULL,
    CONSTRAINT "yearly_time_allocations_pkey" PRIMARY KEY ("playerId", "year"),
    CONSTRAINT "yearly_time_allocations_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "players"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
