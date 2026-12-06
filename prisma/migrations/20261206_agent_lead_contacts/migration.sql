BEGIN;

CREATE TABLE "AgentLeadContact" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "displayName" TEXT,
    "sourceType" TEXT NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentLeadContact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AgentLeadContact_leadId_email_key"
ON "AgentLeadContact"("leadId", "email");

CREATE INDEX "AgentLeadContact_email_active_idx"
ON "AgentLeadContact"("email", "active");

ALTER TABLE "AgentLeadContact"
ADD CONSTRAINT "AgentLeadContact_leadId_fkey"
FOREIGN KEY ("leadId")
REFERENCES "AgentLead"("id")
ON DELETE CASCADE
ON UPDATE CASCADE;

ALTER TABLE "AgentTask"
ADD COLUMN "mailboxMessageKey" TEXT;

CREATE UNIQUE INDEX "AgentTask_mailboxMessageKey_key"
ON "AgentTask"("mailboxMessageKey");

COMMIT;