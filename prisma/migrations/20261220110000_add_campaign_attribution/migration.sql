CREATE TABLE "MarketingCampaignVisit" (
    "tokenHash" TEXT NOT NULL,
    "publicationId" TEXT NOT NULL,
    "consentedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "accountHash" TEXT,
    "registeredAt" TIMESTAMP(3),
    CONSTRAINT "MarketingCampaignVisit_pkey" PRIMARY KEY ("tokenHash")
);

CREATE UNIQUE INDEX "MarketingCampaignVisit_accountHash_key" ON "MarketingCampaignVisit"("accountHash");
CREATE INDEX "MarketingCampaignVisit_publicationId_consentedAt_idx" ON "MarketingCampaignVisit"("publicationId", "consentedAt");
CREATE INDEX "MarketingCampaignVisit_expiresAt_idx" ON "MarketingCampaignVisit"("expiresAt");

CREATE TABLE "MarketingCampaignFramework" (
    "publicationId" TEXT NOT NULL,
    "annualMessage" TEXT NOT NULL,
    "quarterlySpotlight" TEXT NOT NULL,
    "weeklyFormat" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MarketingCampaignFramework_pkey" PRIMARY KEY ("publicationId")
);
