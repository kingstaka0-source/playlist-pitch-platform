-- Additive: old jobs retain their existing status and have no diagnostics.
ALTER TABLE "MarketingSocialPublishJob" ADD COLUMN "providerDiagnostics" JSONB;
