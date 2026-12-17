BEGIN;
-- CreateTable
CREATE TABLE "BusinessLifecycleTracking" (
    "id" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clerkFirstVerifiedAt" TIMESTAMP(3),
    "clerkLastVerifiedAt" TIMESTAMP(3),

    CONSTRAINT "BusinessLifecycleTracking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BusinessRoleState" (
    "role" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "linked" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BusinessRoleState_pkey" PRIMARY KEY ("role","profileId")
);

-- CreateTable
CREATE TABLE "BusinessLifecycleEvent" (
    "id" BIGSERIAL NOT NULL,
    "role" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BusinessLifecycleEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BusinessLifecycleEvent_occurredAt_role_kind_idx" ON "BusinessLifecycleEvent"("occurredAt", "role", "kind");

-- CreateIndex
CREATE INDEX "BusinessLifecycleEvent_role_profileId_idx" ON "BusinessLifecycleEvent"("role", "profileId");

-- lifecycle-statement
SET LOCAL lock_timeout = '10s';
-- lifecycle-statement
LOCK TABLE "Artist", "Curator", "Submission" IN SHARE ROW EXCLUSIVE MODE;
-- lifecycle-statement
-- Baseline is deliberately NOT a registration event. This marks coverage start.
INSERT INTO "BusinessLifecycleTracking" ("id", "startedAt")
VALUES ('v1', timezone('UTC', clock_timestamp()));
-- lifecycle-statement
INSERT INTO "BusinessRoleState" ("role", "profileId", "linked", "updatedAt")
SELECT 'ARTIST', "id", true, timezone('UTC', now()) FROM "Artist" WHERE "clerkUserId" IS NOT NULL
UNION ALL
SELECT 'CURATOR', "id", true, timezone('UTC', now()) FROM "Curator" WHERE "clerkUserId" IS NOT NULL;
-- lifecycle-statement
-- Caller and DB triggers serialize transitions via the corresponding role row.
-- No customer identities, emails, music content, or subscription references stored.
CREATE FUNCTION tr_business_role_transition(p_role text, p_profile text, p_linked boolean, p_source text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
    changed integer;
    observed_at timestamp(3) := timezone('UTC', clock_timestamp());
BEGIN
    IF p_role NOT IN ('ARTIST', 'CURATOR') OR p_source NOT IN ('DATABASE', 'CLERK_VERIFIED') THEN
        RAISE EXCEPTION 'Invalid business role transition';
    END IF;
    IF p_linked THEN
        INSERT INTO "BusinessRoleState" ("role", "profileId", "linked", "updatedAt")
        VALUES (p_role, p_profile, true, observed_at)
        ON CONFLICT ("role", "profileId") DO UPDATE SET "linked" = true, "updatedAt" = observed_at
        WHERE NOT "BusinessRoleState"."linked";
    ELSE
        UPDATE "BusinessRoleState" SET "linked" = false, "updatedAt" = observed_at
        WHERE "role" = p_role AND "profileId" = p_profile AND "linked";
    END IF;
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed > 0 THEN
        INSERT INTO "BusinessLifecycleEvent" ("role", "profileId", "kind", "source", "occurredAt")
        VALUES (p_role, p_profile, CASE WHEN p_linked THEN 'ROLE_LINKED' ELSE 'ROLE_LEFT' END, p_source, observed_at);
        RETURN true;
    END IF;
    RETURN false;
END;
$$;
-- lifecycle-statement
CREATE FUNCTION tr_business_role_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    profile_role text := TG_ARGV[0];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."clerkUserId" IS NOT NULL THEN
            PERFORM tr_business_role_transition(profile_role, NEW."id", true, 'DATABASE');
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF OLD."clerkUserId" IS NOT NULL THEN
            PERFORM tr_business_role_transition(profile_role, OLD."id", false, 'DATABASE');
        END IF;
        RETURN OLD;
    END IF;
    IF OLD."clerkUserId" IS DISTINCT FROM NEW."clerkUserId" THEN
        IF OLD."clerkUserId" IS NOT NULL THEN
            PERFORM tr_business_role_transition(profile_role, OLD."id", false, 'DATABASE');
        END IF;
        IF NEW."clerkUserId" IS NOT NULL THEN
            PERFORM tr_business_role_transition(profile_role, NEW."id", true, 'DATABASE');
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
-- lifecycle-statement
CREATE TRIGGER tr_business_role_link_artist AFTER INSERT OR UPDATE OF "clerkUserId" OR DELETE ON "Artist"
FOR EACH ROW EXECUTE FUNCTION tr_business_role_link('ARTIST');
-- lifecycle-statement
CREATE TRIGGER tr_business_role_link_curator AFTER INSERT OR UPDATE OF "clerkUserId" OR DELETE ON "Curator"
FOR EACH ROW EXECUTE FUNCTION tr_business_role_link('CURATOR');
-- lifecycle-statement
CREATE FUNCTION tr_business_review_activity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."reviewedAt" IS NOT NULL AND NEW."reviewedAt" IS DISTINCT FROM OLD."reviewedAt"
        AND EXISTS (SELECT 1 FROM "BusinessRoleState" WHERE "role" = 'CURATOR'
                    AND "profileId" = NEW."curatorId" AND "linked") THEN
        INSERT INTO "BusinessLifecycleEvent" ("role", "profileId", "kind", "source", "occurredAt")
        VALUES ('CURATOR', NEW."curatorId", 'CURATOR_REVIEWED', 'DATABASE', timezone('UTC', clock_timestamp()));
    END IF;
    RETURN NEW;
END;
$$;
-- lifecycle-statement
CREATE TRIGGER tr_business_review_activity AFTER UPDATE OF "reviewedAt" ON "Submission"
FOR EACH ROW EXECUTE FUNCTION tr_business_review_activity();
-- lifecycle-statement
-- These are local database status changes, NOT confirmed payment events.
CREATE FUNCTION tr_business_subscription_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    observed_at timestamp(3) := timezone('UTC', clock_timestamp());
BEGIN
    IF NEW."clerkUserId" IS NULL OR NOT EXISTS (
        SELECT 1 FROM "BusinessRoleState" WHERE "role" = 'ARTIST' AND "profileId" = NEW."id" AND "linked"
    ) OR (OLD."stripeSubscriptionId" IS NULL AND NEW."stripeSubscriptionId" IS NULL) THEN
        RETURN NEW;
    END IF;
    IF NEW."subscriptionStatus"::text = 'CANCELED' AND OLD."subscriptionStatus"::text <> 'CANCELED' THEN
        INSERT INTO "BusinessLifecycleEvent" ("role", "profileId", "kind", "source", "occurredAt")
        VALUES ('ARTIST', NEW."id", 'SUBSCRIPTION_CANCELED', 'DB_SUBSCRIPTION', observed_at);
    END IF;
    IF NEW."cancelAtPeriodEnd" AND NOT OLD."cancelAtPeriodEnd" THEN
        INSERT INTO "BusinessLifecycleEvent" ("role", "profileId", "kind", "source", "occurredAt")
        VALUES ('ARTIST', NEW."id", 'CANCEL_SCHEDULED', 'DB_SUBSCRIPTION', observed_at);
    END IF;
    IF OLD."subscriptionStatus"::text = 'TRIALING' AND NEW."subscriptionStatus"::text = 'ACTIVE'
       AND NEW."stripeSubscriptionId" IS NOT NULL AND NEW."stripeSubscriptionId" = OLD."stripeSubscriptionId" THEN
        INSERT INTO "BusinessLifecycleEvent" ("role", "profileId", "kind", "source", "occurredAt")
        VALUES ('ARTIST', NEW."id", 'TRIAL_TO_ACTIVE', 'DB_SUBSCRIPTION', observed_at);
    END IF;
    RETURN NEW;
END;
$$;
-- lifecycle-statement
CREATE TRIGGER tr_business_subscription_state AFTER UPDATE OF "subscriptionStatus", "cancelAtPeriodEnd", "stripeSubscriptionId" ON "Artist"
FOR EACH ROW EXECUTE FUNCTION tr_business_subscription_state();
COMMIT;
