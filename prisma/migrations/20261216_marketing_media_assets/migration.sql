-- CreateTable
CREATE TABLE "MarketingAsset" (
    "key" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "registeredBy" TEXT NOT NULL,
    "rightsConfirmedAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketingAsset_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "MarketingAsset_audience_contentType_idx" ON "MarketingAsset"("audience", "contentType");
