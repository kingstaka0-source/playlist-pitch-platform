-- CreateTable
CREATE TABLE "MarketingSeoSnapshot" (
    "weekKey" TEXT NOT NULL,
    "startDate" TEXT NOT NULL,
    "endDate" TEXT NOT NULL,
    "previousStartDate" TEXT NOT NULL,
    "previousEndDate" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "searchRequests" INTEGER NOT NULL DEFAULT 0,
    "oauthRequests" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "data" JSONB,

    CONSTRAINT "MarketingSeoSnapshot_pkey" PRIMARY KEY ("weekKey")
);

-- CreateIndex
CREATE INDEX "MarketingSeoSnapshot_status_weekKey_idx" ON "MarketingSeoSnapshot"("status", "weekKey");
