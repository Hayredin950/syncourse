-- Owner-editable premium prices.
--
-- Additive only: a missing row means "charge the shipped default", so the API
-- works before and after this runs, and deleting a row is a clean reset.
CREATE TABLE IF NOT EXISTS "PlanPricing" (
    "planId" TEXT NOT NULL,
    "priceEtb" INTEGER NOT NULL,
    "priceUsd" DOUBLE PRECISION NOT NULL,
    "weeklyEtb" INTEGER NOT NULL,
    "isBestValue" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,
    CONSTRAINT "PlanPricing_pkey" PRIMARY KEY ("planId")
);
