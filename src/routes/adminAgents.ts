import { listSocialCampaigns, parseSocialQuery, recordSocialPublication, recordSocialMetrics } from "../services/socialCampaigns";
import { publicationAttribution, saveFramework } from "../services/campaignAttribution";
import { getSystemHealth } from "../services/systemHealth";
import { getAcquisitionFunnel } from "../services/acquisitionFunnel";
import { getCuratorIntelligence } from "../services/curatorIntelligence";
import { getRevenueIntelligence } from "../services/revenueIntelligence";
import { getFounderPreparation } from "../services/agents/commercialPreparation";
import { createMarketingPublication } from "../services/agents/marketingPublication";
import { getMarketingSeoOverview } from "../services/agents/marketingSeo";
import { getBusinessGrowthOverview, parseGrowthMonthCount } from "../services/businessGrowth";
import { raw as marketingRawBody } from "express";
import {
    createMarketingAssetService
} from "../services/agents/marketingAssetService";
import {
    MARKETING_FILE_LIMIT_BYTES
} from "../services/agents/marketingMediaCatalog";
import { createMarketingReview } from "../services/agents/marketingReview";
import { createMarketingMetaRuntime } from "../services/agents/marketingMetaRuntime";
import { createLeadVerification } from "../services/agents/leadVerification";
import { createCuratorRecruiter } from "../services/agents/curatorRecruiter";
import { createArtistRecruiter } from "../services/agents/artistRecruiter";
import { Router, Request, Response } from "express";
import { prisma } from "../db";
import { requireAdmin } from "../auth/requireAdmin";
import { assertSafeAgentDatabase } from "../services/agents/agentDatabaseGuard";
import { createAgentMemory } from "../services/agents/agentMemory";
import { createCommercialRelationships } from "../services/agents/commercialRelationships";
import { createSalesManager } from "../services/agents/salesManager";

const router = Router();

const memory = createAgentMemory(prisma);
const commercial = createCommercialRelationships(prisma);
const sales = createSalesManager(prisma);

const marketingPublisher = createMarketingMetaRuntime(prisma, assertSafeAgentDatabase);

// Narrow capability URL for a PROCESSING, founder-approved Instagram image.
// This sole route is outside requireAdmin because Meta's media crawler cannot sign in.
router.get("/meta-publish-media/:jobId/:expiry/:signature", async (req,res) => {
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    try {
        const image=await marketingPublisher.getImage(req.params.jobId,req.params.expiry,req.params.signature);
        return res.type("image/jpeg").send(image);
    } catch { return res.status(404).end(); }
});

router.use(requireAdmin);

router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
});

router.get("/business/revenue", async (_req, res) => {
    try {
        return res.json(await getRevenueIntelligence());
    } catch {
        return res.status(503).json({ ok: false, error: "REVENUE_INTELLIGENCE_UNAVAILABLE" });
    }
});

router.get("/business/curators", async (_req, res) => {
    try {
        return res.json(await getCuratorIntelligence(prisma));
    } catch {
        return res.status(503).json({ ok: false, error: "CURATOR_INTELLIGENCE_UNAVAILABLE" });
    }
});

router.get("/business/acquisition", async (_req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const founderId = process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
    if (!founderId || !hasMarketingFounderAccess(res)) {
        return res.status(403).json({ error: "FOUNDER_ACCESS_REQUIRED" });
    }
    try {
        return res.json(await getAcquisitionFunnel(prisma, founderId));
    } catch {
        return res.status(503).json({ ok: false, error: "ACQUISITION_FUNNEL_UNAVAILABLE" });
    }
});

router.get("/system/health", async (_req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (!hasMarketingFounderAccess(res)) {
        return res.status(403).json({ error: "FOUNDER_ACCESS_REQUIRED" });
    }
    try {
        return res.json(await getSystemHealth(prisma));
    } catch {
        return res.status(503).json({ ok: false, error: "SYSTEM_HEALTH_UNAVAILABLE" });
    }
});

router.get("/access", (_req, res) => {
    return res.json({
        ok: true,
        role: "admin"
    });
});

router.use("/agents", (_req, res, next) => {
    try {
        assertSafeAgentDatabase();
        next();
    } catch {
        return res.status(503).json({
            error: "AGENT_ACCESS_DISABLED"
        });
    }
});

function handleError(res: Response, error: unknown) {
    const message = error instanceof Error
        ? error.message
        : "UNKNOWN_ERROR";

    const knownErrors: Record<string, number> = {
        AGENT_LEAD_NOT_FOUND: 404,
        BRAVE_RESEARCH_ONLY: 409,
        INVALID_AGENT_LEAD: 400,
        INVALID_LEAD_TYPE: 400,
        INVALID_SOURCE_URL: 400,
        AGENT_SOURCE_NOT_ALLOWED: 400,
        INVALID_COMMERCIAL_NOTE: 400,
        INVALID_COMMERCIAL_DATE: 400,
        INVALID_COMMERCIAL_TRANSITION: 409,
        FOLLOW_UP_NOT_DUE: 409
    };

    if (knownErrors[message]) {
        return res.status(knownErrors[message]).json({
            error: message
        });
    }

    console.error("ADMIN_AGENTS_ERROR", message);

    return res.status(500).json({
        error: "ADMIN_AGENT_OPERATION_FAILED"
    });
}

function pagination(req: Request) {
    const page = Number(req.query.page ?? 1);

    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) {
        return null;
    }

    return {
        page,
        take: 50,
        skip: (page - 1) * 50
    };
}

router.get("/agents/overview", async (_req, res) => {
    try {
        const [
            overview,
            waitingReview,
            failedTasks,
            failedRuns,
            latestRun,
            totals
        ] = await Promise.all([
            memory.getOverview(),
            prisma.agentTask.count({
                where: { status: "WAITING_REVIEW" }
            }),
            prisma.agentTask.count({
                where: { status: "FAILED" }
            }),
            prisma.agentRun.count({
                where: { status: "FAILED" }
            }),
            prisma.agentRun.findFirst({
                orderBy: { startedAt: "desc" }
            }),
            prisma.agentRun.aggregate({
                _sum: {
                    apiRequests: true,
                    candidatesFound: true,
                    candidatesVerified: true,
                    databaseWrites: true,
                    emailsSent: true,
                    estimatedCostUsd: true
                }
            })
        ]);

        return res.json({
            ok: true,
            overview,
            waitingReview,
            failedTasks,
            failedRuns,
            latestRun,
            totals: totals._sum,
            automaticOutreach: false
        });
    } catch (error) {
        return handleError(res, error);
    }
});

router.get("/agents/preparation", async (_req, res) => {
    const founderId = process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
    if (!founderId || res.locals.adminUserId !== founderId) {
        return res.status(403).json({ error: "FOUNDER_ACCESS_REQUIRED" });
    }
    try {
        return res.json({ ok: true, ...(await getFounderPreparation(prisma)) });
    } catch (error) {
        return handleError(res, error);
    }
});

router.get("/agents/leads", async (req, res) => {
    try {
        const paging = pagination(req);

        if (!paging) {
            return res.status(400).json({
                error: "INVALID_PAGE"
            });
        }

        const search = typeof req.query.q === "string"
            ? req.query.q.trim().slice(0, 200)
            : "";

        const scope = req.query.scope;
        if (scope !== undefined && !["all", "commercial", "research"].includes(String(scope))) {
            return res.status(400).json({ error: "INVALID_LEAD_SCOPE" });
        }
        const where = {
            ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
            ...(scope === "commercial" ? { sourceType: { in: ["MANUAL", "FIRST_PARTY"] } } :
                scope === "research" ? { sourceType: "BRAVE_STORAGE_RIGHTS" } : {})
        };

        const [leads, total] = await Promise.all([
            prisma.agentLead.findMany({
                where,
                orderBy: [
                    { updatedAt: "desc" },
                    { id: "desc" }
                ],
                take: paging.take,
                skip: paging.skip
            }),
            prisma.agentLead.count({ where })
        ]);

        return res.json({
            ok: true,
            leads,
            total,
            page: paging.page,
            pageSize: paging.take
        });
    } catch (error) {
        return handleError(res, error);
    }
});

router.get("/agents/tasks", async (req, res) => {
    try {
        const paging = pagination(req);

        if (!paging) {
            return res.status(400).json({
                error: "INVALID_PAGE"
            });
        }

        const where = {
            status: {
                in: ["PENDING", "RUNNING", "WAITING_REVIEW"]
            },
            ...(req.query.followups === "true" ? {
                taskType: "REVIEW_COMMERCIAL_FOLLOW_UP"
            } : {})
        };

        const [tasks, total] = await Promise.all([
            prisma.agentTask.findMany({
                where,
                orderBy: [
                    { runAt: "asc" },
                    { id: "asc" }
                ],
                take: paging.take,
                skip: paging.skip,
                include: {
                    lead: {
                        select: {
                            id: true,
                            name: true,
                            leadType: true,
                            status: true
                        }
                    }
                }
            }),
            prisma.agentTask.count({ where })
        ]);

        return res.json({
            ok: true,
            tasks,
            total,
            page: paging.page,
            pageSize: paging.take
        });
    } catch (error) {
        return handleError(res, error);
    }
});

router.get("/agents/runs", async (req, res) => {
    try {
        const paging = pagination(req);

        if (!paging) {
            return res.status(400).json({
                error: "INVALID_PAGE"
            });
        }

        const [runs, total] = await Promise.all([
            prisma.agentRun.findMany({
                orderBy: [
                    { startedAt: "desc" },
                    { id: "desc" }
                ],
                take: paging.take,
                skip: paging.skip
            }),
            prisma.agentRun.count()
        ]);

        return res.json({
            ok: true,
            runs,
            total,
            page: paging.page,
            pageSize: paging.take
        });
    } catch (error) {
        return handleError(res, error);
    }
});

router.get("/agents/leads/:id", async (req, res) => {
    try {
        const id = String(req.params.id);

        const lead = await prisma.agentLead.findUnique({
            where: { id },
            include: {
                tasks: {
                    orderBy: { createdAt: "desc" },
                    take: 50
                }
            }
        });

        if (!lead) {
            return res.status(404).json({
                error: "AGENT_LEAD_NOT_FOUND"
            });
        }

        return res.json({
            ok: true,
            lead,
            recommendation: await sales.reviewLead(id)
        });
    } catch (error) {
        return handleError(res, error);
    }
});

router.post("/agents/leads", async (req, res) => {
    try {
        const {
            name,
            leadType,
            sourceUrl,
            priority,
            sourceConfirmed,
            relationshipSource = "INDEPENDENT_ONLINE_RESEARCH",
            relationshipNote = "",
            artistQualification,
            curatorQualification
        } = req.body ?? {};

        if (
            typeof name !== "string" ||
            !name.trim() ||
            name.length > 200 ||
            (sourceUrl !== undefined &&
                (typeof sourceUrl !== "string" ||
                    sourceUrl.length > 500)) ||
            typeof relationshipNote !== "string" ||
            relationshipNote.length > 2000 ||
            ![
                "EXISTING_PERSONAL_RELATIONSHIP",
                "PREVIOUS_COLLABORATION",
                "DIRECT_BUSINESS_CORRESPONDENCE",
                "REFERRAL_OR_INTRODUCTION",
                "MUSIC_INDUSTRY_EVENT",
                "INDEPENDENT_ONLINE_RESEARCH"
            ].includes(relationshipSource) ||
            sourceConfirmed !== true ||
            !["CURATOR", "ARTIST", "PARTNER"].includes(leadType) ||
            !["HIGH", "MEDIUM", "LOW"].includes(priority)
        ) {
            return res.status(400).json({
                error: "INVALID_LEAD_INPUT"
            });
        }

        const onlineResearch =
            relationshipSource === "INDEPENDENT_ONLINE_RESEARCH";

        if (!onlineResearch && !relationshipNote.trim()) {
            return res.status(400).json({
                error: "RELATIONSHIP_NOTE_REQUIRED"
            });
        }

        let normalizedUrl: string | undefined;

        if (sourceUrl?.trim()) {
            try {
                const url = new URL(sourceUrl.trim());

                if (
                    url.protocol !== "https:" ||
                    url.username ||
                    url.password
                ) {
                    throw new Error("INVALID_SOURCE_URL");
                }

                url.hash = "";
                url.search = "";
                normalizedUrl = url.href;
            } catch {
                return res.status(400).json({
                    error: "INVALID_SOURCE_URL"
                });
            }
        }

        if (onlineResearch && !normalizedUrl) {
            return res.status(400).json({
                error: "INVALID_SOURCE_URL"
            });
        }

        const sourceType = onlineResearch
            ? "MANUAL" as const
            : "FIRST_PARTY" as const;

        const normalizedName = name.trim()
            .normalize("NFKC")
            .replace(/\s+/g, " ")
            .toLowerCase();

        const identityKey = normalizedUrl
            ? normalizedUrl.replace(/\/$/, "")
            : "relationship:" + normalizedName;

        const relationshipEvidence = {
            source: relationshipSource,
            note: relationshipNote.trim(),
            storageConfirmed: true,
            recordedBy: String(res.locals.adminUserId),
            recordedAt: new Date().toISOString()
        };

        const existing = await prisma.agentLead.findFirst({
            where: {
                leadType,
                sourceType: {
                    not: "BRAVE_STORAGE_RIGHTS"
                },
                OR: [
                    {
                        name: {
                            equals: name.trim(),
                            mode: "insensitive"
                        }
                    },
                    {
                        identityKey:
                            leadType.toLowerCase() + ":" +
                            identityKey.toLowerCase()
                    }
                ]
            },
            select: { id: true }
        });

        if (existing) {
            return res.status(409).json({
                error: "LEAD_ALREADY_EXISTS",
                leadId: existing.id
            });
        }

        if (
            leadType === "ARTIST" &&
            artistQualification !== undefined
        ) {
            const qualificationKeys = [
                "independent",
                "activeRelease",
                "seekingPromotion",
                "professionalPresence"
            ];

            if (
                !artistQualification ||
                typeof artistQualification !== "object" ||
                Array.isArray(artistQualification) ||
                !qualificationKeys.every(
                    key => typeof artistQualification[key] === "boolean"
                )
            ) {
                return res.status(400).json({
                    error: "INVALID_ARTIST_QUALIFICATION"
                });
            }

            const recruiter = createArtistRecruiter(prisma);

            const result = await recruiter.registerCandidate({
                name,
                sourceType,
                sourceUrl: normalizedUrl,
                identityKey,
                relationshipEvidence,
                independent: artistQualification.independent,
                activeRelease: artistQualification.activeRelease,
                seekingPromotion: artistQualification.seekingPromotion,
                professionalPresence: artistQualification.professionalPresence
            });

            return res.json({
                ok: true,
                lead: result.lead,
                assessment: result.assessment,
                outreachAllowed: false,
                emailsSent: 0
            });
        }

        if (
            leadType === "CURATOR" &&
            curatorQualification !== undefined
        ) {
            const qualificationKeys = [
                "activePlaylistCurator",
                "acceptsSubmissions",
                "relevantGenres",
                "professionalPresence"
            ];

            if (
                !curatorQualification ||
                typeof curatorQualification !== "object" ||
                Array.isArray(curatorQualification) ||
                !qualificationKeys.every(
                    key => typeof curatorQualification[key] === "boolean"
                )
            ) {
                return res.status(400).json({
                    error: "INVALID_CURATOR_QUALIFICATION"
                });
            }

            const recruiter = createCuratorRecruiter(prisma);

            const result = await recruiter.registerCandidate({
                name,
                sourceType,
                sourceUrl: normalizedUrl,
                identityKey,
                relationshipEvidence,
                activePlaylistCurator: curatorQualification.activePlaylistCurator,
                acceptsSubmissions: curatorQualification.acceptsSubmissions,
                relevantGenres: curatorQualification.relevantGenres,
                professionalPresence: curatorQualification.professionalPresence
            });

            return res.json({
                ok: true,
                lead: result.lead,
                assessment: result.assessment,
                outreachAllowed: false,
                emailsSent: 0
            });
        }

        const lead = await memory.registerLead({
            name,
            leadType,
            sourceType,
            sourceUrl: normalizedUrl,
            identityKey,
            priority,
            evidence: {
                relationship: relationshipEvidence
            }
        });

        return res.json({
            ok: true,
            lead,
            emailsSent: 0
        });
    } catch (error) {
        return handleError(res, error);
    }
});

router.post("/agents/leads/:id/action", async (req, res) => {
    try {
        const {
            action,
            note,
            occurredAt,
            confirmed
        } = req.body ?? {};

        const actions = [
            "CONTACTED",
            "FOLLOW_UP_DUE",
            "FOLLOW_UP_SENT",
            "REPLIED",
            "CONVERTED",
            "NOT_INTERESTED",
            "DO_NOT_CONTACT"
        ];

        if (
            !actions.includes(action) ||
            typeof note !== "string" ||
            !note.trim() ||
            note.length > 2000 ||
            confirmed !== true ||
            (occurredAt !== undefined &&
                typeof occurredAt !== "string")
        ) {
            return res.status(400).json({
                error: "INVALID_COMMERCIAL_INPUT"
            });
        }

        const result = await commercial.recordAction({
            leadId: String(req.params.id),
            action,
            note,
            occurredAt: occurredAt
                ? new Date(occurredAt)
                : undefined
        });

        return res.json({
            ok: true,
            result
        });
    } catch (error) {
        return handleError(res, error);
    }
});

router.post("/agents/leads/:id/verification", async (req, res) => {
    try {
        const founderId =
            process.env.BUSINESS_MAIL_FOUNDER_USER_ID;

        if (
            !founderId ||
            res.locals.adminUserId !== founderId
        ) {
            return res.status(403).json({
                error: "FOUNDER_ACCESS_REQUIRED"
            });
        }

        const { step, note, confirmed } = req.body ?? {};

        if (
            ![
                "IDENTITY",
                "CONTACT",
                "PERMISSION",
                "FOUNDER_APPROVAL",
                "REVOKE",
                "REJECT"
            ].includes(step) ||
            typeof note !== "string" ||
            !note.trim() ||
            note.length > 2000 ||
            confirmed !== true
        ) {
            return res.status(400).json({
                error: "INVALID_VERIFICATION_INPUT"
            });
        }

        const verification = createLeadVerification(prisma);

        const result = await verification.recordVerification({
            leadId: String(req.params.id),
            step,
            note,
            confirmed,
            reviewerId: res.locals.adminUserId
        });

        return res.json({
            ok: true,
            ...result
        });

    } catch (error) {
        const message = error instanceof Error
            ? error.message
            : "UNKNOWN_ERROR";

        if (message === "INVALID_VERIFICATION_INPUT") {
            return res.status(400).json({
                error: message
            });
        }

        if ([
            "VERIFICATION_STATUS_NOT_ALLOWED",
            "VERIFICATION_PREREQUISITE_REQUIRED",
            "VERIFICATION_ALREADY_RECORDED",
            "INVALID_EXISTING_EVIDENCE",
            "INVALID_VERIFICATION_HISTORY"
        ].includes(message)) {
            return res.status(409).json({
                error: message
            });
        }

        if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "P2034"
        ) {
            return res.status(409).json({
                error: "VERIFICATION_CONFLICT_RETRY"
            });
        }

        return handleError(res, error);
    }
});


const marketingReview = createMarketingReview(prisma);


function hasMarketingFounderAccess(res: Response) {
    const founderId = process.env.BUSINESS_MAIL_FOUNDER_USER_ID;

    return (
        typeof res.locals.adminUserId === "string" &&
        !!founderId &&
        res.locals.adminUserId === founderId
    );
}

function handleMarketingError(res: Response, error: unknown) {
    const message = error instanceof Error
        ? error.message
        : "UNKNOWN_ERROR";

    const errors: Record<string, number> = {
        MARKETING_DRAFT_NOT_FOUND: 404,
        INVALID_MARKETING_CONTENT: 400,
        INVALID_MARKETING_HASHTAGS: 400,
        INVALID_MARKETING_REVISION: 400,
        INVALID_MARKETING_DECISION: 400,
        INVALID_MARKETING_STATE: 409,
        MARKETING_REVISION_CONFLICT: 409,
        MARKETING_CONTENT_NOT_READY: 409,
        MARKETING_MEDIA_UNKNOWN: 400,
        MARKETING_MEDIA_INVALID: 400,
        MARKETING_MEDIA_RIGHTS_REQUIRED: 400,
        MARKETING_MEDIA_NOT_FOUND: 404,
        MARKETING_MEDIA_TOO_LARGE: 413,
        MARKETING_MEDIA_CAPACITY: 409,
        MARKETING_MEDIA_IMMUTABLE: 409,
        MARKETING_MEDIA_REVOKED: 409,
        MARKETING_MEDIA_ARCHIVED: 409,
        SOCIAL_PUBLISH_DISABLED: 409,
        INVALID_SOCIAL_PUBLISH_DECISION: 400,
        SOCIAL_PUBLISH_ALREADY_EXISTS: 409,
        SOCIAL_PUBLISH_INTENT_EXISTS: 409,
        SOCIAL_PUBLISH_CAPTION_TOO_LONG: 400
    };

    if (errors[message]) {
        return res.status(errors[message]).json({
            error: message
        });
    }

    return handleError(res, error);
}

// Founder-only business aggregates. No Stripe, Clerk or Google API reads.
router.get("/business/growth", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const founderId = process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
    if (!founderId || !hasMarketingFounderAccess(res)) {
        return res.status(403).json({ error: "FOUNDER_ACCESS_REQUIRED" });
    }
    const months = parseGrowthMonthCount(req.query.months);
    if (months === null) return res.status(400).json({ error: "INVALID_MONTH_COUNT" });
    try {
        return res.json({ ok: true, ...await getBusinessGrowthOverview(prisma, months, founderId) });
    } catch {
        console.warn("BUSINESS GROWTH: Overview unavailable.");
        return res.status(503).json({ error: "BUSINESS_GROWTH_UNAVAILABLE" });
    }
});

// Founder-only historical Search Console data. This route never calls Google.
router.get("/agents/marketing/seo", async (_req, res) => {
    if (!hasMarketingFounderAccess(res)) {
        return res.status(403).json({ error: "FOUNDER_ACCESS_REQUIRED" });
    }
    res.setHeader("Cache-Control", "private, no-store");
    try {
        return res.json({ ok: true, ...await getMarketingSeoOverview(prisma) });
    } catch {
        console.warn("SEO INTELLIGENCE: Overview unavailable.");
        return res.status(503).json({ error: "SEO_OVERVIEW_UNAVAILABLE" });
    }
});

function handleSocialCampaignError(res: Response, error: unknown) {
    const message = error instanceof Error ? error.message : "";
    const known: Record<string, number> = {
        INVALID_SOCIAL_INPUT: 400, INVALID_SOCIAL_URL: 400, INVALID_SOCIAL_POST_LINK: 400,
        INVALID_SOCIAL_METRICS: 400, SOCIAL_DRAFT_NOT_FOUND: 404, SOCIAL_RECORD_NOT_FOUND: 404,
        SOCIAL_REVISION_CONFLICT: 409, SOCIAL_DRAFT_NOT_READY: 409, SOCIAL_ALREADY_RECORDED: 409, SOCIAL_PUBLISH_INTENT_EXISTS: 409,
        SOCIAL_METRICS_CONFLICT: 409
    };
    if (Object.prototype.hasOwnProperty.call(known,message)) return res.status(known[message]).json({ok:false,error:message});
    if (error && typeof error === "object" && "code" in error) {
        if (error.code === "P2002") return res.status(409).json({ok:false,error:"SOCIAL_ALREADY_RECORDED"});
        if (error.code === "P2034") return res.status(409).json({ok:false,error:"SOCIAL_CONFLICT_REFRESH"});
    }
    return res.status(503).json({ok:false,error:"SOCIAL_CAMPAIGNS_UNAVAILABLE"});
}

router.get("/agents/marketing/social", async (req, res) => {
    if (!hasMarketingFounderAccess(res)) return res.status(403).json({ok:false,error:"FOUNDER_ACCESS_REQUIRED"});
    try {
        return res.json(await listSocialCampaigns(prisma,res.locals.adminUserId,parseSocialQuery(req.query)));
    } catch (error) { return handleSocialCampaignError(res,error); }
});

router.post("/agents/marketing/social/drafts/:id/record", async (req,res) => {
    if (!hasMarketingFounderAccess(res)) return res.status(403).json({ok:false,error:"FOUNDER_ACCESS_REQUIRED"});
    try {
        const record = await recordSocialPublication(prisma,res.locals.adminUserId,String(req.params.id),req.body);
        return res.status(201).json({ok:true,record,automaticPublishing:false});
    } catch (error) { return handleSocialCampaignError(res,error); }
});

router.post("/agents/marketing/social/records/:id/metrics", async (req,res) => {
    if (!hasMarketingFounderAccess(res)) return res.status(403).json({ok:false,error:"FOUNDER_ACCESS_REQUIRED"});
    try {
        const record = await recordSocialMetrics(prisma,res.locals.adminUserId,String(req.params.id),req.body);
        return res.json({ok:true,record,providerMetricsConnected:false});
    } catch (error) { return handleSocialCampaignError(res,error); }
});


router.get("/agents/marketing/social/attribution",async(req,res)=>{
    if(!hasMarketingFounderAccess(res))return res.status(403).json({error:"FOUNDER_ACCESS_REQUIRED"});
    try{return res.json(await publicationAttribution(prisma,null));}
    catch(error){return res.status(error instanceof Error&&error.message==="ATTRIBUTION_PUBLICATION_NOT_FOUND"?404:503).json({error:"ATTRIBUTION_UNAVAILABLE"});}
});
router.post("/agents/marketing/social/framework",async(req,res)=>{
    if(!hasMarketingFounderAccess(res))return res.status(403).json({error:"FOUNDER_ACCESS_REQUIRED"});
    try{return res.json({ok:true,framework:await saveFramework(prisma,null,req.body)});}
    catch(error){
        const code=error instanceof Error?error.message:"";
        return res.status(code==="INVALID_FRAMEWORK_INPUT"||code==="INVALID_ATTRIBUTION_INPUT"?400:code==="ATTRIBUTION_PUBLICATION_NOT_FOUND"?404:503).json({error:"FRAMEWORK_NOT_SAVED"});
    }
});


router.get("/agents/marketing/social/records/:id/attribution",async(req,res)=>{
    if(!hasMarketingFounderAccess(res))return res.status(403).json({error:"FOUNDER_ACCESS_REQUIRED"});
    try{return res.json(await publicationAttribution(prisma,String(req.params.id)));}
    catch(error){return res.status(error instanceof Error&&error.message==="ATTRIBUTION_PUBLICATION_NOT_FOUND"?404:503).json({error:"ATTRIBUTION_UNAVAILABLE"});}
});
router.post("/agents/marketing/social/records/:id/framework",async(req,res)=>{
    if(!hasMarketingFounderAccess(res))return res.status(403).json({error:"FOUNDER_ACCESS_REQUIRED"});
    try{return res.json({ok:true,framework:await saveFramework(prisma,String(req.params.id),req.body)});}
    catch(error){
        const code=error instanceof Error?error.message:"";
        return res.status(code==="INVALID_FRAMEWORK_INPUT"||code==="INVALID_ATTRIBUTION_INPUT"?400:code==="ATTRIBUTION_PUBLICATION_NOT_FOUND"?404:503).json({error:"FRAMEWORK_NOT_SAVED"});
    }
});

router.get("/agents/marketing/drafts", async (req, res) => {

    if (!hasMarketingFounderAccess(res)) {
        return res.status(403).json({
            error: "FOUNDER_ACCESS_REQUIRED"
        });
    }

    try {
        const paging = pagination(req);

        if (!paging) {
            return res.status(400).json({
                error: "INVALID_PAGE"
            });
        }

        const status = req.query.status;

        if (
            status !== undefined &&
            (
                typeof status !== "string" ||
                !["DRAFT", "APPROVED", "REJECTED"].includes(status)
            )
        ) {
            return res.status(400).json({
                error: "INVALID_MARKETING_STATE"
            });
        }

        const where = typeof status === "string"
            ? { status }
            : {};

        const [drafts, total] = await Promise.all([
            prisma.marketingDraft.findMany({
                where,
                orderBy: { createdAt: "desc" },
                skip: paging.skip,
                take: paging.take
            }),
            prisma.marketingDraft.count({ where })
        ]);

        return res.json({
            ok: true,
            drafts,
            total,
            page: paging.page,
            pageSize: paging.take,
            publishingAllowed: false,
            socialPublishing: await marketingPublisher.readiness(),
            socialPublishJobs: await marketingPublisher.listJobs(drafts.map(draft=>draft.id))
        });

    } catch (error) {
        return handleMarketingError(res, error);
    }
});

router.post("/agents/marketing/drafts/:id/approve-and-publish", async (req,res) => {
    res.setHeader("Cache-Control","private, no-store");
    if (!hasMarketingFounderAccess(res)) return res.status(403).json({error:"FOUNDER_ACCESS_REQUIRED"});
    try {
        const result=await marketingPublisher.approveAndQueue(req.params.id,res.locals.adminUserId,req.body);
        return res.status(202).json({ok:true,...result,postsPublished:0});
    } catch(error) {
        if(typeof error==="object" && error!==null && "code" in error && error.code==="P2034")
            return res.status(409).json({error:"MARKETING_REVISION_CONFLICT"});
        return handleMarketingError(res,error);
    }
});

// Founder-only verification of an already published Facebook Reel. Never resend.
router.post("/agents/marketing/drafts/:id/social-jobs/:jobId/recheck", async (req,res) => {
    res.setHeader("Cache-Control","private, no-store");
    if (!hasMarketingFounderAccess(res)) return res.status(403).json({error:"FOUNDER_ACCESS_REQUIRED"});
    try {
        const result = await marketingPublisher.recheckFacebookReel(req.params.id,req.params.jobId,res.locals.adminUserId,req.body);
        return res.json({ok:true,...result});
    } catch (error) {
        const code = error instanceof Error ? error.message : "";
        if (code === "INVALID_REEL_RECHECK_INPUT") return res.status(400).json({error:code});
        if (["REEL_RECHECK_NOT_ELIGIBLE","REEL_RECHECK_ALREADY_RECORDED","REEL_RECHECK_UNCONFIRMED","REEL_RECHECK_MISMATCH","SOCIAL_PUBLISH_DISABLED"].includes(code))
            return res.status(409).json({error:code});
        if (typeof error === "object" && error !== null && "code" in error && ["P2002","P2034"].includes(String(error.code)))
            return res.status(409).json({error:"REEL_RECHECK_NOT_ELIGIBLE"});
        // No provider error payload, token, or sensitive query data leaves this route.
        return res.status(503).json({error:"REEL_RECHECK_UNAVAILABLE"});
    }
});

// Read-only at Meta. Reconcile only the media ID returned by this job's own publish request.
router.post("/agents/marketing/drafts/:id/social-jobs/:jobId/recheck-instagram", async (req,res) => {
    res.setHeader("Cache-Control","private, no-store");
    if (!hasMarketingFounderAccess(res)) return res.status(403).json({error:"FOUNDER_ACCESS_REQUIRED"});
    try {
        const result=await marketingPublisher.recheckInstagram(req.params.id,req.params.jobId,res.locals.adminUserId,req.body);
        return res.json({ok:true,...result});
    } catch(error) {
        const code=error instanceof Error?error.message:"";
        if(code==="IG_RECHECK_INVALID_INPUT")return res.status(400).json({error:code});
        if(["IG_RECHECK_NOT_ELIGIBLE","IG_RECHECK_ID_REQUIRED","IG_RECHECK_ALREADY_RECORDED","IG_RECHECK_MISMATCH","SOCIAL_PUBLISH_DISABLED"].includes(code))
            return res.status(409).json({error:code});
        if(typeof error==="object"&&error!==null&&"code" in error&&["P2002","P2034"].includes(String(error.code)))
            return res.status(409).json({error:"IG_RECHECK_NOT_ELIGIBLE"});
        return res.status(503).json({error:"IG_RECHECK_UNAVAILABLE"});
    }
});

router.post("/agents/marketing/drafts/:id/edit", async (req, res) => {

    if (!hasMarketingFounderAccess(res)) {
        return res.status(403).json({
            error: "FOUNDER_ACCESS_REQUIRED"
        });
    }

    try {
        const draft = await marketingReview.editDraft(
            req.params.id,
            res.locals.adminUserId,
            req.body ?? {}
        );

        return res.json({
            ok: true,
            draft,
            publishingAllowed: false
        });

    } catch (error) {
        return handleMarketingError(res, error);
    }
});

router.post("/agents/marketing/drafts/:id/review", async (req, res) => {

    if (!hasMarketingFounderAccess(res)) {
        return res.status(403).json({
            error: "FOUNDER_ACCESS_REQUIRED"
        });
    }

    try {
        const draft = await marketingReview.reviewDraft(
            req.params.id,
            res.locals.adminUserId,
            req.body ?? {}
        );

        return res.json({
            ok: true,
            draft,
            publishingAllowed: false,
            postsPublished: 0
        });

    } catch (error) {
        return handleMarketingError(res, error);
    }
});


const marketingAssets = createMarketingAssetService(prisma);

router.get("/agents/marketing/assets", async (_req, res) => {

    if (!hasMarketingFounderAccess(res)) {
        return res.status(403).json({
            error: "FOUNDER_ACCESS_REQUIRED"
        });
    }

    try {
        return res.json({
            ok: true,
            ...await marketingAssets.listAssets()
        });
    } catch (error) {
        return handleMarketingError(res, error);
    }
});

router.post(
    "/agents/marketing/assets/:key",
    (req, res, next) => {

        if (!hasMarketingFounderAccess(res)) {
            return res.status(403).json({
                error: "FOUNDER_ACCESS_REQUIRED"
            });
        }

        if (req.query.rightsConfirmed !== "true") {
            return res.status(400).json({
                error: "MARKETING_MEDIA_RIGHTS_REQUIRED"
            });
        }

        if (!req.is("application/octet-stream")) {
            return res.status(400).json({
                error: "MARKETING_MEDIA_INVALID"
            });
        }

        next();
    },
    marketingRawBody({
        type: "application/octet-stream",
        limit: MARKETING_FILE_LIMIT_BYTES
    }),
    async (req, res) => {

        try {
            const result = await marketingAssets.registerAsset(
                req.params.key,
                req.body,
                res.locals.adminUserId,
                true
            );

            return res.json({
                ok: true,
                ...result
            });
        } catch (error) {
            return handleMarketingError(res, error);
        }
    }
);

router.get(
    "/agents/marketing/assets/:key/preview",
    async (req, res) => {

        if (!hasMarketingFounderAccess(res)) {
            return res.status(403).json({
                error: "FOUNDER_ACCESS_REQUIRED"
            });
        }

        try {
            const asset = await marketingAssets.getPreview(
                req.params.key
            );

            res.setHeader("Cache-Control", "private, no-store");
            res.setHeader("X-Content-Type-Options", "nosniff");
            res.setHeader("Content-Disposition", "inline");

            return res
                .type(asset.mimeType)
                .send(Buffer.from(asset.content));

        } catch (error) {
            return handleMarketingError(res, error);
        }
    }
);

router.post(
    "/agents/marketing/assets/:key/revoke",
    async (req, res) => {

        if (!hasMarketingFounderAccess(res)) {
            return res.status(403).json({
                error: "FOUNDER_ACCESS_REQUIRED"
            });
        }

        if (req.body?.confirmed !== true) {
            return res.status(400).json({
                error: "INVALID_MARKETING_DECISION"
            });
        }

        try {
            return res.json({
                ok: true,
                ...await marketingAssets.revokeAsset(
                    req.params.key,
                    res.locals.adminUserId
                ),
                publishingAllowed: false
            });

        } catch (error) {
            return handleMarketingError(res, error);
        }
    }
);


const marketingPublication = createMarketingPublication(prisma);

function handlePublicationError(res: Response, error: unknown) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    const errors: Record<string, number> = {
        INVALID_PUBLICATION_DECISION: 400,
        MARKETING_DRAFT_NOT_FOUND: 404,
        MARKETING_REVISION_CONFLICT: 409,
        MARKETING_ARTICLE_NOT_APPROVED: 409,
        MARKETING_ARTICLE_ALREADY_PUBLISHED: 409,
        MARKETING_ARTICLE_NOT_PUBLISHED: 409
    };
    if (Object.prototype.hasOwnProperty.call(errors, message)) {
        return res.status(errors[message]).json({ error: message });
    }
    return handleMarketingError(res, error);
}

router.get("/agents/marketing/publications", async (_req, res) => {
    if (!hasMarketingFounderAccess(res)) {
        return res.status(403).json({ error: "FOUNDER_ACCESS_REQUIRED" });
    }
    try {
        return res.json({
            ok: true,
            publications: await marketingPublication.listAdmin(),
            automaticPublishing: false
        });
    } catch (error) {
        return handlePublicationError(res, error);
    }
});

router.post("/agents/marketing/drafts/:id/publish", async (req, res) => {
    if (!hasMarketingFounderAccess(res)) {
        return res.status(403).json({ error: "FOUNDER_ACCESS_REQUIRED" });
    }
    try {
        return res.json({
            ok: true,
            ...await marketingPublication.publish(
                String(req.params.id), res.locals.adminUserId, req.body ?? {}
            ),
            automaticPublishing: false
        });
    } catch (error) {
        return handlePublicationError(res, error);
    }
});

router.post("/agents/marketing/drafts/:id/unpublish", async (req, res) => {
    if (!hasMarketingFounderAccess(res)) {
        return res.status(403).json({ error: "FOUNDER_ACCESS_REQUIRED" });
    }
    try {
        return res.json({
            ok: true,
            ...await marketingPublication.unpublish(
                String(req.params.id), res.locals.adminUserId, req.body ?? {}
            ),
            automaticPublishing: false
        });
    } catch (error) {
        return handlePublicationError(res, error);
    }
});

export default router;
