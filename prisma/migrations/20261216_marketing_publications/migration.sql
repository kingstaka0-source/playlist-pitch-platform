-- CreateTable
CREATE TABLE "MarketingPublication" (
    "draftId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "headline" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "publishedBy" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "unpublishedBy" TEXT,
    "unpublishedAt" TIMESTAMP(3),

    CONSTRAINT "MarketingPublication_pkey" PRIMARY KEY ("draftId")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketingPublication_slug_key" ON "MarketingPublication"("slug");

-- CreateIndex
CREATE INDEX "MarketingPublication_unpublishedAt_publishedAt_idx" ON "MarketingPublication"("unpublishedAt", "publishedAt");

-- AddForeignKey
ALTER TABLE "MarketingPublication" ADD CONSTRAINT "MarketingPublication_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "MarketingDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
