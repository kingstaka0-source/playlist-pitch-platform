import type { PrismaClient } from "@prisma/client";

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const adminSelect = {
    draftId: true, slug: true, sourceRevision: true,
    publishedAt: true, unpublishedAt: true
} as const;

const summarySelect = {
    slug: true, headline: true, description: true,
    audience: true, publishedAt: true
} as const;

const publicWhere = {
    unpublishedAt: null,
    draft: { is: { status: "APPROVED", contentType: "SEO_ARTICLE" } }
} as const;

function validateDecision(input: { revision?: unknown; confirmed?: unknown }): number {
    if (
        input.confirmed !== true ||
        typeof input.revision !== "number" ||
        !Number.isSafeInteger(input.revision) ||
        input.revision < 1 ||
        input.revision >= 2147483647
    ) {
        throw new Error("INVALID_PUBLICATION_DECISION");
    }
    return input.revision;
}

export function createMarketingPublication(prisma: PrismaClient) {
    async function publish(id: string, founderId: string, input: {
        revision?: unknown; confirmed?: unknown
    }) {
        const revision = validateDecision(input);

        return prisma.$transaction(async tx => {
            const draft = await tx.marketingDraft.findUnique({ where: { id } });
            if (!draft) throw new Error("MARKETING_DRAFT_NOT_FOUND");
            if (draft.revision !== revision) throw new Error("MARKETING_REVISION_CONFLICT");

            const body = draft.articleBody?.trim() ?? "";
            const headline = draft.headline.trim();
            const description = draft.caption.trim().slice(0, 160).trim();
            const slug = draft.generationKey.startsWith("seo:")
                ? draft.generationKey.slice(4)
                : "";

            if (
                draft.contentType !== "SEO_ARTICLE" ||
                draft.status !== "APPROVED" ||
                draft.materialStatus !== "READY" ||
                !draft.approvedAt ||
                draft.reviewedBy !== founderId ||
                !["ARTIST", "CURATOR"].includes(draft.audience) ||
                body.length < 250 || body.length > 20000 ||
                !headline || headline.length > 200 || !description ||
                slug.length > 80 || !slugPattern.test(slug)
            ) throw new Error("MARKETING_ARTICLE_NOT_APPROVED");

            const existing = await tx.marketingPublication.findUnique({
                where: { draftId: id }, select: adminSelect
            });
            if (existing && existing.unpublishedAt === null) {
                throw new Error("MARKETING_ARTICLE_ALREADY_PUBLISHED");
            }

            // Serialize publication against edits, rejects and other publish requests.
            const changed = await tx.marketingDraft.updateMany({
                where: { id, revision, status: "APPROVED" },
                data: { revision: { increment: 1 } }
            });
            if (changed.count !== 1) throw new Error("MARKETING_REVISION_CONFLICT");

            const snapshot = {
                slug,
                sourceRevision: revision,
                headline,
                description,
                body,
                audience: draft.audience,
                publishedBy: founderId,
                publishedAt: new Date(),
                unpublishedBy: null,
                unpublishedAt: null
            };

            const publication = await tx.marketingPublication.upsert({
                where: { draftId: id },
                create: { draftId: id, ...snapshot },
                update: snapshot,
                select: adminSelect
            });
            return { publication, revision: revision + 1 };
        });
    }

    async function unpublish(id: string, founderId: string, input: {
        revision?: unknown; confirmed?: unknown
    }) {
        const revision = validateDecision(input);
        return prisma.$transaction(async tx => {
            const draft = await tx.marketingDraft.findUnique({ where: { id } });
            if (!draft) throw new Error("MARKETING_DRAFT_NOT_FOUND");
            if (draft.revision !== revision) throw new Error("MARKETING_REVISION_CONFLICT");
            const publication = await tx.marketingPublication.findUnique({
                where: { draftId: id }, select: adminSelect
            });
            if (!publication || publication.unpublishedAt) {
                throw new Error("MARKETING_ARTICLE_NOT_PUBLISHED");
            }
            const changed = await tx.marketingDraft.updateMany({
                where: { id, revision },
                data: { revision: { increment: 1 } }
            });
            if (changed.count !== 1) throw new Error("MARKETING_REVISION_CONFLICT");

            const updated = await tx.marketingPublication.update({
                where: { draftId: id },
                data: { unpublishedAt: new Date(), unpublishedBy: founderId },
                select: adminSelect
            });
            return { publication: updated, revision: revision + 1 };
        });
    }

    async function listAdmin() {
        return prisma.marketingPublication.findMany({
            select: adminSelect,
            orderBy: { publishedAt: "desc" }
        });
    }

    async function listPublic(page: number) {
        const limit = 50;
        const rows = await prisma.marketingPublication.findMany({
            where: publicWhere,
            orderBy: [{ publishedAt: "desc" }, { slug: "asc" }],
            skip: (page - 1) * limit,
            take: limit + 1,
            select: summarySelect
        });
        return { articles: rows.slice(0, limit), page, hasMore: rows.length > limit };
    }

    async function getPublic(slug: string) {
        if (slug.length > 80 || !slugPattern.test(slug)) return null;
        return prisma.marketingPublication.findFirst({
            where: { ...publicWhere, slug },
            select: { ...summarySelect, body: true }
        });
    }

    return { publish, unpublish, listAdmin, listPublic, getPublic };
}
