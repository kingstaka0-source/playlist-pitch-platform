import type { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { parseGeneratedReelKey, reelSourcePrefix, reelSource, REEL_SOUNDTRACK_KEY, REEL_KEY_PREFIX, REEL_REGISTERED_BY, REEL_TOTAL_BYTES } from "./marketingVideoPlan";

import {
    marketingMediaCatalog,
    getMarketingMediaDefinition,
    MARKETING_MEDIA_LIMIT_BYTES,
    MARKETING_FILE_LIMIT_BYTES
} from "./marketingMediaCatalog";

export const marketingAssetReadinessSelect = {
    key: true,
    audience: true,
    contentType: true,
    rightsConfirmedAt: true,
    revokedAt: true,
    storageReleasedAt: true
} as const;

const metadataSelect = {
    ...marketingAssetReadinessSelect,
    mimeType: true,
    byteLength: true,
    sha256: true,
    registeredBy: true,
    createdAt: true,
    releasedBytes: true
} as const;

export function isMarketingAssetReady(
    asset: {
        key: string;
        audience: string;
        contentType: string;
        rightsConfirmedAt: Date;
        revokedAt: Date | null;
        storageReleasedAt?: Date | null;
    } | null,
    draft: {
        assetKey: string | null;
        audience: string;
        contentType: string;
    }
): boolean {
    return !!asset &&
        asset.key === draft.assetKey &&
        !getMarketingMediaDefinition(asset.key)?.sourceOnly &&
        asset.audience === draft.audience &&
        asset.contentType === draft.contentType &&
        !!asset.rightsConfirmedAt &&
        asset.revokedAt === null && !asset.storageReleasedAt;
}

export function createMarketingAssetService(prisma: PrismaClient) {

    async function listAssets() {
        const assets = await prisma.marketingAsset.findMany({
            select: metadataSelect
        });

        const usedBytes = assets.reduce(
            (total, asset) => total + asset.byteLength,
            0
        );

        return {
            assets: marketingMediaCatalog.map(definition => ({
                ...definition,
                registered: assets.find(
                    asset => asset.key === definition.key
                ) ?? null
            })).concat(assets.flatMap(asset => {
                const parsed = parseGeneratedReelKey(asset.key);
                return parsed && asset.registeredBy === REEL_REGISTERED_BY && asset.audience === parsed.audience && asset.contentType === "SHORT_VIDEO"
                    ? [{key:asset.key,title:`Generated Reel · ${parsed.date}`,audience:parsed.audience,contentType:"SHORT_VIDEO" as const,registered:asset}]
                    : [];
            })),
            usedBytes,
            generatedUsedBytes: assets.filter(asset=>asset.registeredBy===REEL_REGISTERED_BY&&parseGeneratedReelKey(asset.key)).reduce((total,asset)=>total+asset.byteLength,0),
            generatedLimitBytes: REEL_TOTAL_BYTES,
            archivedCount: assets.filter(asset=>!!asset.storageReleasedAt).length,
            releasedBytes: assets.reduce((sum, asset)=>sum+(asset.releasedBytes??0),0),
            cleanupEnabled: process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED === "true",
            limitBytes: MARKETING_MEDIA_LIMIT_BYTES,
            fileLimitBytes: MARKETING_FILE_LIMIT_BYTES
        };
    }

    async function registerAsset(
        key: string,
        bytes: Buffer,
        reviewerId: string,
        rightsConfirmed: boolean
    ) {
        const definition = getMarketingMediaDefinition(key);

        if (!definition) {
            throw new Error("MARKETING_MEDIA_UNKNOWN");
        }

        if (rightsConfirmed !== true) {
            throw new Error("MARKETING_MEDIA_RIGHTS_REQUIRED");
        }

        if (!Buffer.isBuffer(bytes) || bytes.length < 16) {
            throw new Error("MARKETING_MEDIA_INVALID");
        }

        if (bytes.length > MARKETING_FILE_LIMIT_BYTES) {
            throw new Error("MARKETING_MEDIA_TOO_LARGE");
        }

        const pngSignature = Buffer.from([
            137, 80, 78, 71, 13, 10, 26, 10
        ]);

        const validPng =
            bytes.subarray(0, 8).equals(pngSignature);

        const validMp4 =
            bytes.subarray(4, 8).toString("ascii") === "ftyp";

        if (
            (definition.contentType === "IMAGE" && !validPng) ||
            (definition.contentType === "SHORT_VIDEO" && !validMp4)
        ) {
            throw new Error("MARKETING_MEDIA_INVALID");
        }

        const mimeType = definition.contentType === "IMAGE"
            ? "image/png"
            : "video/mp4";

        const sha256 = createHash("sha256")
            .update(bytes)
            .digest("hex");

        if (definition.sourceOnly && reelSource(key)?.sha256 !== sha256) {
            throw new Error("MARKETING_MEDIA_INVALID");
        }

        return prisma.$transaction(async tx => {

            const existing = await tx.marketingAsset.findUnique({
                where: { key },
                select: metadataSelect
            });

            if (existing?.revokedAt) {
                throw new Error("MARKETING_MEDIA_REVOKED");
            }

            if (existing && existing.sha256 !== sha256) {
                throw new Error("MARKETING_MEDIA_IMMUTABLE");
            }

            let asset = existing;

            if (!asset) {
                const usage = await tx.marketingAsset.aggregate({
                    _sum: { byteLength: true }
                });

                if (
                    (usage._sum.byteLength ?? 0) + bytes.length >
                    MARKETING_MEDIA_LIMIT_BYTES
                ) {
                    throw new Error("MARKETING_MEDIA_CAPACITY");
                }

                asset = await tx.marketingAsset.create({
                    data: {
                        key,
                        audience: definition.audience,
                        contentType: definition.contentType,
                        mimeType,
                        byteLength: bytes.length,
                        sha256,
                        content: bytes,
                        registeredBy: reviewerId,
                        rightsConfirmedAt: new Date()
                    },
                    select: metadataSelect
                });
            }

            const updated = definition.sourceOnly ? { count: 0 } : await tx.marketingDraft.updateMany({
                where: {
                    assetKey: key,
                    audience: definition.audience,
                    contentType: definition.contentType,
                    status: "DRAFT",
                    materialStatus: { not: "READY" }
                },
                data: {
                    materialStatus: "READY",
                    revision: { increment: 1 }
                }
            });

            return {
                asset,
                status: existing ? "ALREADY_REGISTERED" : "REGISTERED",
                draftsUpdated: updated.count,
                publishingAllowed: false
            };

        }, {
            isolationLevel: "Serializable",
            timeout: 15000
        });
    }

    async function getPreview(key: string) {

        const asset = await prisma.marketingAsset.findUnique({
            where: { key },
            select: {
                content: true,
                mimeType: true,
                revokedAt: true,
                storageReleasedAt: true
            }
        });

        if (!asset) {
            throw new Error("MARKETING_MEDIA_NOT_FOUND");
        }

        if (asset.storageReleasedAt) {
            throw new Error("MARKETING_MEDIA_ARCHIVED");
        }
        if (asset.revokedAt) {
            throw new Error("MARKETING_MEDIA_REVOKED");
        }

        return asset;
    }

    async function revokeAsset(
        key: string,
        reviewerId: string
    ) {
        return prisma.$transaction(async tx => {

            const asset = await tx.marketingAsset.findUnique({
                where: { key },
                select: metadataSelect
            });

            if (!asset) {
                throw new Error("MARKETING_MEDIA_NOT_FOUND");
            }

            if (asset.revokedAt) {
                return {
                    status: "ALREADY_REVOKED",
                    draftsUpdated: 0
                };
            }

            await tx.marketingAsset.update({
                where: { key },
                data: { revokedAt: new Date() }
            });

            // All descendants of a revoked source lose their material readiness, including
            // already approved drafts. This never changes the historical publication record.
            const descendants = reelSource(key) ? await tx.marketingAsset.findMany({
                // Every generated Reel may depend on the shared recording. Revoke conservatively,
                // including old generated assets, but never touch unrelated originals.
                where: { key: { startsWith: key === REEL_SOUNDTRACK_KEY ? REEL_KEY_PREFIX : reelSourcePrefix(key) }, registeredBy: REEL_REGISTERED_BY },
                select: { key: true }
            }) : [];
            const keys = [key, ...descendants.map(item => item.key)];
            if (descendants.length) await tx.marketingAsset.updateMany({
                where: { key: { in: descendants.map(item => item.key) }, revokedAt: null },
                data: { revokedAt: new Date() }
            });
            const updated = await tx.marketingDraft.updateMany({
                where: {
                    assetKey: { in: keys },
                    status: { in: ["DRAFT", "APPROVED"] },
                    materialStatus: { not: "MEDIA_ARCHIVED" }
                },
                data: {
                    status: "DRAFT",
                    materialStatus: "NEEDS_ASSET",
                    approvedAt: null,
                    reviewedBy: reviewerId,
                    reviewNote: "Media usage rights revoked.",
                    revision: { increment: 1 }
                }
            });

            return {
                status: "REVOKED",
                draftsUpdated: updated.count
            };

        }, {
            isolationLevel: "Serializable",
            timeout: 15000
        });
    }

    return {
        listAssets,
        registerAsset,
        getPreview,
        revokeAsset
    };
}