-- CreateTable
CREATE TABLE "MarketingDraft" (
    "id" TEXT NOT NULL,
    "generationKey" TEXT NOT NULL,
    "planDate" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "caption" TEXT NOT NULL,
    "hashtags" TEXT[],
    "callToAction" TEXT NOT NULL,
    "destinationUrl" TEXT NOT NULL,
    "assetKey" TEXT,
    "articleBody" TEXT,
    "materialStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "reviewedBy" TEXT,
    "reviewNote" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketingDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketingDraft_generationKey_key" ON "MarketingDraft"("generationKey");

-- CreateIndex
CREATE INDEX "MarketingDraft_status_createdAt_idx" ON "MarketingDraft"("status", "createdAt");

-- CreateIndex
CREATE INDEX "MarketingDraft_audience_planDate_idx" ON "MarketingDraft"("audience", "planDate");
