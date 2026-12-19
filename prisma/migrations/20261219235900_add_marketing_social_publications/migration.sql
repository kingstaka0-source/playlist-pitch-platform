BEGIN;
-- Additive, founder-only manual social publication evidence and latest reported metrics.
CREATE TABLE "MarketingSocialPublication" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "audience" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "assetKey" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "campaignUrl" TEXT NOT NULL,
    "postUrl" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "recordedBy" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reach" INTEGER,
    "linkClicks" INTEGER,
    "metricsRecordedAt" TIMESTAMP(3),
    "metricsRecordedBy" TEXT,
    CONSTRAINT "MarketingSocialPublication_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MarketingSocialPublication_channel_check" CHECK ("channel" IN ('FACEBOOK', 'INSTAGRAM')),
    CONSTRAINT "MarketingSocialPublication_revision_check" CHECK ("sourceRevision" > 0),
    CONSTRAINT "MarketingSocialPublication_metrics_check" CHECK (("reach" IS NULL OR "reach" >= 0) AND ("linkClicks" IS NULL OR "linkClicks" >= 0))
);
CREATE UNIQUE INDEX "MarketingSocialPublication_postUrl_key" ON "MarketingSocialPublication"("postUrl");
CREATE UNIQUE INDEX "MarketingSocialPublication_draftId_channel_key" ON "MarketingSocialPublication"("draftId", "channel");
CREATE INDEX "MarketingSocialPublication_recordedAt_idx" ON "MarketingSocialPublication"("recordedAt");
COMMIT;
