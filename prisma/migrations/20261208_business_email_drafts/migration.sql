BEGIN;

-- CreateTable
CREATE TABLE "BusinessEmailDraft" (
    "id" TEXT NOT NULL,
    "leadId" TEXT,
    "recipient" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "kind" TEXT NOT NULL DEFAULT 'COMPOSE',
    "replyToMessageId" TEXT,
    "replyToMailboxUid" BIGINT,
    "replyToUidValidity" TEXT,
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,
    "messageId" TEXT,
    "sendStartedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BusinessEmailDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BusinessEmailDraft_messageId_key" ON "BusinessEmailDraft"("messageId");

-- CreateIndex
CREATE INDEX "BusinessEmailDraft_status_updatedAt_idx" ON "BusinessEmailDraft"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "BusinessEmailDraft_leadId_createdAt_idx" ON "BusinessEmailDraft"("leadId", "createdAt");

-- CreateIndex
CREATE INDEX "BusinessEmailDraft_recipient_idx" ON "BusinessEmailDraft"("recipient");

-- AddForeignKey
ALTER TABLE "BusinessEmailDraft" ADD CONSTRAINT "BusinessEmailDraft_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "AgentLead"("id") ON DELETE SET NULL ON UPDATE CASCADE;


COMMIT;
