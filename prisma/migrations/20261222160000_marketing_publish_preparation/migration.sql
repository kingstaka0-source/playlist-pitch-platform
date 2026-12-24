-- AlterTable
ALTER TABLE "MarketingSocialPublication" ADD COLUMN     "providerExternalId" TEXT,
ADD COLUMN     "providerVerifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "MarketingAsset" ADD COLUMN     "releasedBytes" INTEGER,
ADD COLUMN     "storageReleasedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "MarketingSocialPublishJob" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "assetKey" TEXT NOT NULL,
    "assetSha256" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "caption" TEXT NOT NULL,
    "campaignUrl" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processingAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "externalId" TEXT,
    "postUrl" TEXT,
    "errorCode" TEXT,

    CONSTRAINT "MarketingSocialPublishJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MarketingSocialPublishJob_status_createdAt_idx" ON "MarketingSocialPublishJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "MarketingSocialPublishJob_assetKey_idx" ON "MarketingSocialPublishJob"("assetKey");

-- CreateIndex
CREATE UNIQUE INDEX "MarketingSocialPublishJob_draftId_channel_key" ON "MarketingSocialPublishJob"("draftId", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "MarketingSocialPublication_channel_providerExternalId_key" ON "MarketingSocialPublication"("channel", "providerExternalId");
