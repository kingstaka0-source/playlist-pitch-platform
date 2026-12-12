import { Router } from "express";
import { getAuth } from "@clerk/express";
import { createHmac, timingSafeEqual } from "crypto";
import axios from "axios";
import { getSpotifyAppAccessToken } from "../spotifyAppClient";
import { prisma } from "../db";
import { env } from "../env";

const router = Router();

function extractSpotifyPlaylistId(input: string): string | null {
    const value = input.trim();

    if (/^[A-Za-z0-9]{22}$/.test(value)) {
        return value;
    }

    try {
        const url = new URL(value);

        if (
            url.protocol !== "https:" ||
            url.hostname !== "open.spotify.com"
        ) {
            return null;
        }

        const match = url.pathname.match(
            /^\/(?:intl-[a-z]{2}\/)?playlist\/([A-Za-z0-9]{22})\/?$/
        );

        return match?.[1] ?? null;
    } catch {
        return null;
    }
}

type SpotifyPlaylistMetadata = {
    id: string;
    name: string;
    description: string | null;
    spotifyUrl: string;
    ownerSpotifyId: string;
    ownerDisplayName: string;
    imageUrl: string | null;
};

async function getSpotifyPlaylistMetadata(
    playlistId: string
): Promise<SpotifyPlaylistMetadata> {
    const token = await getSpotifyAppAccessToken();

    const response = await axios.get(
        `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}`,
        {
            headers: {
                Authorization: `Bearer ${token}`,
            },
            params: {
                fields:
                    "id,name,description,images(url),external_urls(spotify),owner(id,display_name)",
            },
            timeout: 10000,
        }
    );

    const playlist = response.data;

    if (
        playlist?.id !== playlistId ||
        typeof playlist?.name !== "string" ||
        typeof playlist?.owner?.id !== "string" ||
        !playlist.owner.id
    ) {
        throw new Error("Invalid Spotify playlist metadata.");
    }

    return {
        id: playlist.id,
        name: playlist.name,
        description:
            typeof playlist.description === "string"
                ? playlist.description
                : null,
        spotifyUrl:
            playlist.external_urls?.spotify ||
            `https://open.spotify.com/playlist/${playlistId}`,
        ownerSpotifyId: playlist.owner.id,
        ownerDisplayName:
            playlist.owner.display_name || playlist.owner.id,
        imageUrl:
            typeof playlist.images?.[0]?.url === "string" &&
            playlist.images[0].url.startsWith("https://")
                ? playlist.images[0].url
                : null,
    };
}

function must(name: string, value?: string) {
    if (!value) {
        throw new Error(`Missing env: ${name}`);
    }

    return value;
}

const SPOTIFY_CLIENT_ID = must(
    "SPOTIFY_CLIENT_ID",
    env.SPOTIFY_CLIENT_ID,
);

const SPOTIFY_CLIENT_SECRET = must(
    "SPOTIFY_CLIENT_SECRET",
    env.SPOTIFY_CLIENT_SECRET,
);

const SPOTIFY_CURATOR_REDIRECT_URI = must(
    "SPOTIFY_CURATOR_REDIRECT_URI",
    env.SPOTIFY_CURATOR_REDIRECT_URI,
);

const FRONTEND_URL = env.FRONTEND_URL || "http://localhost:3000";

function createCuratorClaimSpotifyState(
    claimId: string,
    claimantClerkUserId: string,
): string {
    const payload = Buffer.from(
        JSON.stringify({
            claimId,
            claimantClerkUserId,
            createdAt: Date.now(),
        }),
    ).toString("base64url");

    const signature = createHmac("sha256", SPOTIFY_CLIENT_SECRET)
        .update(payload)
        .digest("base64url");

    return `${payload}.${signature}`;
}

function readCuratorClaimSpotifyState(state: string): {
    claimId: string;
    claimantClerkUserId: string;
    createdAt: number;
} {
    const [payload, suppliedSignature] = state.split(".");

    if (!payload || !suppliedSignature) {
        throw new Error("INVALID_CURATOR_SPOTIFY_STATE");
    }

    const expectedSignature = createHmac(
        "sha256",
        SPOTIFY_CLIENT_SECRET,
    )
        .update(payload)
        .digest("base64url");

    const suppliedBuffer = Buffer.from(
        suppliedSignature,
        "base64url",
    );
    const expectedBuffer = Buffer.from(
        expectedSignature,
        "base64url",
    );

    if (
        suppliedBuffer.length !== expectedBuffer.length ||
        !timingSafeEqual(suppliedBuffer, expectedBuffer)
    ) {
        throw new Error("INVALID_CURATOR_SPOTIFY_STATE");
    }

    const decoded = JSON.parse(
        Buffer.from(payload, "base64url").toString("utf8"),
    );

    const claimId = String(decoded?.claimId || "").trim();
    const claimantClerkUserId = String(
        decoded?.claimantClerkUserId || "",
    ).trim();
    const createdAt = Number(decoded?.createdAt || 0);

    if (
        !claimId ||
        !claimantClerkUserId ||
        !Number.isFinite(createdAt)
    ) {
        throw new Error("INVALID_CURATOR_SPOTIFY_STATE");
    }

    const tenMinutes = 10 * 60 * 1000;
    const age = Date.now() - createdAt;

    if (age < 0 || age > tenMinutes) {
        throw new Error("EXPIRED_CURATOR_SPOTIFY_STATE");
    }

    return {
        claimId,
        claimantClerkUserId,
        createdAt,
    };
}

function createCuratorOnboardingState(
    playlistId: string,
    claimantClerkUserId: string,
): string {
    const payload = Buffer.from(
        JSON.stringify({
            purpose: "CURATOR_ONBOARDING",
            playlistId,
            claimantClerkUserId,
            createdAt: Date.now(),
        }),
    ).toString("base64url");

    const signature = createHmac("sha256", SPOTIFY_CLIENT_SECRET)
        .update(payload)
        .digest("base64url");

    return `${payload}.${signature}`;
}
function readCuratorOnboardingState(state: string): {
    playlistId: string;
    claimantClerkUserId: string;
    createdAt: number;
} {
    const parts = state.split(".");

    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new Error("INVALID_CURATOR_ONBOARDING_STATE");
    }

    const [payload, suppliedSignature] = parts;

    const expectedSignature = createHmac(
        "sha256",
        SPOTIFY_CLIENT_SECRET,
    )
        .update(payload)
        .digest("base64url");

    const suppliedBuffer = Buffer.from(
        suppliedSignature,
        "base64url",
    );

    const expectedBuffer = Buffer.from(
        expectedSignature,
        "base64url",
    );

    if (
        suppliedBuffer.length !== expectedBuffer.length ||
        !timingSafeEqual(suppliedBuffer, expectedBuffer)
    ) {
        throw new Error("INVALID_CURATOR_ONBOARDING_STATE");
    }

    const decoded = JSON.parse(
        Buffer.from(payload, "base64url").toString("utf8"),
    );

    if (decoded?.purpose !== "CURATOR_ONBOARDING") {
        throw new Error("INVALID_CURATOR_ONBOARDING_PURPOSE");
    }

    const playlistId = String(decoded?.playlistId || "").trim();
    const claimantClerkUserId = String(
        decoded?.claimantClerkUserId || "",
    ).trim();
    const createdAt = Number(decoded?.createdAt);

    if (
        !/^[A-Za-z0-9]{22}$/.test(playlistId) ||
        !claimantClerkUserId ||
        !Number.isFinite(createdAt)
    ) {
        throw new Error("INVALID_CURATOR_ONBOARDING_STATE");
    }

    const age = Date.now() - createdAt;

    if (age < 0 || age > 10 * 60 * 1000) {
        throw new Error("EXPIRED_CURATOR_ONBOARDING_STATE");
    }

    return {
        playlistId,
        claimantClerkUserId,
        createdAt,
    };
}
/**
 * Retired curator claim endpoints.
 * New verification must start through /prepare.
 */
router.post("/", (_req, res) => {
  return res.status(410).json({
    error: "LEGACY_CURATOR_CLAIM_DISABLED",
    message: "Start playlist verification through the new curator onboarding."
  });
});

router.post("/:claimId/spotify/start", (_req, res) => {
  return res.status(410).json({
    error: "LEGACY_CURATOR_CLAIM_DISABLED",
    message: "Start playlist verification through the new curator onboarding."
  });
});

router.post("/prepare", async (req, res) => {
    try {
        const { userId } = getAuth(req);

        if (!userId) {
            return res.status(401).json({
                error: "UNAUTHORIZED",
                message: "Please sign in to TuneReach.",
            });
        }

        const input = req.body?.playlistUrl;

        if (typeof input !== "string" || input.length > 500) {
            return res.status(400).json({
                error: "INVALID_PLAYLIST_URL",
            });
        }

        const playlistId = extractSpotifyPlaylistId(input);

        if (!playlistId) {
            return res.status(400).json({
                error: "INVALID_SPOTIFY_PLAYLIST",
                message: "Enter a valid Spotify playlist URL.",
            });
        }

        const playlist = await getSpotifyPlaylistMetadata(playlistId);

        const existingVerified = await prisma.playlistClaim.findFirst({
            where: {
                status: "VERIFIED",
                playlist: {
                    spotifyPlaylistId: playlistId,
                },
            },
            select: {
                claimantClerkUserId: true,
            },
        });

        if (existingVerified) {
            return res.status(409).json({
                error:
                    existingVerified.claimantClerkUserId === userId
                        ? "PLAYLIST_ALREADY_VERIFIED_BY_YOU"
                        : "PLAYLIST_ALREADY_VERIFIED",
            });
        }

        const state = createCuratorOnboardingState(
            playlistId,
            userId,
        );

        const url =
            "https://accounts.spotify.com/authorize?" +
            new URLSearchParams({
                response_type: "code",
                client_id: SPOTIFY_CLIENT_ID,
                scope: "user-read-private",
                redirect_uri: SPOTIFY_CURATOR_REDIRECT_URI,
                state,
                show_dialog: "true",
            }).toString();

        return res.json({
            url,
            playlist: {
                name: playlist.name,
                spotifyUrl: playlist.spotifyUrl,
                ownerDisplayName: playlist.ownerDisplayName,
            },
        });
    } catch (error) {
        console.error(
            "CURATOR_ONBOARDING_PREPARE_ERROR",
            error instanceof Error ? error.message : "UNKNOWN_ERROR",
        );

        if (axios.isAxiosError(error)) {
            if (error.response?.status === 404) {
                return res.status(404).json({
                    error: "SPOTIFY_PLAYLIST_NOT_FOUND",
                });
            }
        }

        return res.status(500).json({
            error: "CURATOR_ONBOARDING_PREPARE_FAILED",
        });
    }
});
router.post("/:claimId/spotify/start", async (req, res) => {
    try {
        const { userId } = getAuth(req);

        if (!userId) {
            return res.status(401).json({
                error: "UNAUTHORIZED",
                message: "You must be signed in.",
            });
        }

        const claimId = String(req.params.claimId || "").trim();

        if (!claimId) {
            return res.status(400).json({
                error: "CLAIM_ID_REQUIRED",
            });
        }

        const claim = await prisma.playlistClaim.findUnique({
            where: {
                id: claimId,
            },
            select: {
                id: true,
                claimantClerkUserId: true,
                status: true,
                playlist: {
                    select: {
                        id: true,
                        ownerSpotifyId: true,
                    },
                },
                curator: {
                    select: {
                        id: true,
                        clerkUserId: true,
                    },
                },
            },
        });

        if (!claim) {
            return res.status(404).json({
                error: "CLAIM_NOT_FOUND",
            });
        }

        if (claim.claimantClerkUserId !== userId) {
            return res.status(403).json({
                error: "CLAIM_ACCESS_DENIED",
            });
        }

        if (claim.status !== "PENDING") {
            return res.status(409).json({
                error: "CLAIM_NOT_PENDING",
                status: claim.status,
            });
        }

        if (
            claim.curator.clerkUserId &&
            claim.curator.clerkUserId !== userId
        ) {
            return res.status(409).json({
                error: "CURATOR_ALREADY_LINKED",
                message: "This curator profile is already linked to another account.",
            });
        }

        if (!claim.playlist.ownerSpotifyId) {
            return res.status(409).json({
                error: "SPOTIFY_OWNER_ID_UNAVAILABLE",
                message:
                    "This playlist cannot currently be verified through Spotify.",
            });
        }

        const state = createCuratorClaimSpotifyState(
            claim.id,
            userId,
        );

        const scope = ["user-read-private"].join(" ");

        const url =
            "https://accounts.spotify.com/authorize?" +
            new URLSearchParams({
                response_type: "code",
                client_id: SPOTIFY_CLIENT_ID,
                scope,
                redirect_uri: SPOTIFY_CURATOR_REDIRECT_URI,
                state,
                show_dialog: "true",
            }).toString();

        return res.json({
            url,
        });
    } catch (error) {
        console.error(
            "START_CURATOR_SPOTIFY_VERIFICATION_ERROR",
            error instanceof Error ? error.message : "UNKNOWN_ERROR",
        );

        return res.status(500).json({
            error: "COULD_NOT_START_SPOTIFY_VERIFICATION",
        });
    }
});

router.get("/spotify/callback", async (req, res) => {
    const redirectWithResult = (
        result: string,
        claimId?: string,
    ) => {
        const params = new URLSearchParams({
            spotifyVerification: result,
        });

        if (claimId) {
            params.set("claimId", claimId);
        }

        return res.redirect(
            `${FRONTEND_URL}/curator/claim?${params.toString()}`,
        );
    };

    try {
        const spotifyError = String(req.query.error || "").trim();
        const state = String(req.query.state || "").trim();

        if (!state) {
            return res.status(400).json({
                error: "MISSING_CURATOR_SPOTIFY_STATE",
            });
        }

        // Nieuwe OAuth-first curator-onboarding.
        // Bestaande claim-based verificatie blijft hieronder intact.
        let onboardingState: ReturnType<
            typeof readCuratorOnboardingState
        > | null = null;

        try {
            onboardingState = readCuratorOnboardingState(state);
        } catch {
            // Geen geldige onboarding-state.
            // De bestaande claim-statevalidatie handelt dit verder af.
        }

        if (onboardingState) {
            if (spotifyError) {
                return redirectWithResult("cancelled");
            }

            const code = String(req.query.code || "").trim();

            if (!code) {
                return res.status(400).json({
                    error: "MISSING_SPOTIFY_CODE",
                });
            }

            // Wissel de Spotify-autorisatiecode om voor een token.
            const tokenRes = await axios.post(
                "https://accounts.spotify.com/api/token",
                new URLSearchParams({
                    grant_type: "authorization_code",
                    code,
                    redirect_uri: SPOTIFY_CURATOR_REDIRECT_URI,
                }),
                {
                    headers: {
                        "Content-Type": "application/x-www-form-urlencoded",
                        Authorization:
                            "Basic " +
                            Buffer.from(
                                `${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`,
                            ).toString("base64"),
                    },
                    timeout: 10000,
                },
            );

            const accessToken = String(
                tokenRes.data?.access_token || "",
            );

            if (!accessToken) {
                throw new Error("SPOTIFY_ACCESS_TOKEN_MISSING");
            }

            // Vraag de identiteit op van de Spotify-gebruiker.
            const meRes = await axios.get(
                "https://api.spotify.com/v1/me",
                {
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                    },
                    timeout: 10000,
                },
            );

            const spotifyUserId = String(
                meRes.data?.id || "",
            ).trim();

            if (!spotifyUserId) {
                throw new Error("SPOTIFY_USER_ID_MISSING");
            }

            // Haal de playlistgegevens opnieuw op.
            const playlist = await getSpotifyPlaylistMetadata(
                onboardingState.playlistId,
            );

            // Alleen de echte Spotify-eigenaar mag doorgaan.
            if (spotifyUserId !== playlist.ownerSpotifyId) {
                return redirectWithResult("owner-mismatch");
            }

            // Controleer bestaande registratie na Spotify-verificatie.
            const existingPlaylist = await prisma.playlist.findUnique({
                where: {
                    spotifyPlaylistId: playlist.id,
                },
                select: {
                    id: true,
                    curatorId: true,
                    curator: {
                        select: {
                            clerkUserId: true,
                        },
                    },
                    claims: {
                        select: {
                            id: true,
                            status: true,
                            claimantClerkUserId: true,
                        },
                    },
                },
            });

            if (existingPlaylist) {
                // Een gekoppeld curatoraccount mag niet worden overgenomen.
                if (
                    existingPlaylist.curator.clerkUserId &&
                    existingPlaylist.curator.clerkUserId !==
                    onboardingState.claimantClerkUserId
                ) {
                    return redirectWithResult("already-claimed");
                }

                // Een geverifieerde claim van iemand anders blijft beschermd.
                const verifiedClaim = existingPlaylist.claims.find(
                    (claim) => claim.status === "VERIFIED",
                );

                if (verifiedClaim) {
                    return redirectWithResult(
                        verifiedClaim.claimantClerkUserId ===
                            onboardingState.claimantClerkUserId
                            ? "already-verified"
                            : "already-claimed",
                        verifiedClaim.id,
                    );
                }
            }

            const verifiedAt = new Date();

            const verifiedClaim = await prisma.$transaction(
                async (tx) => {
                    // Voorkom gelijktijdige registraties van dezelfde
                    // Spotify-playlist binnen PostgreSQL.
                    await tx.$queryRaw`
  SELECT pg_advisory_xact_lock(hashtext(${playlist.id}))::text AS locked
`;

                    const currentPlaylist =
                        await tx.playlist.findUnique({
                            where: {
                                spotifyPlaylistId: playlist.id,
                            },
                            include: {
                                curator: true,
                                claims: true,
                            },
                        });

                    const claimantId =
                        onboardingState.claimantClerkUserId;

                    if (
                        currentPlaylist?.curator.clerkUserId &&
                        currentPlaylist.curator.clerkUserId !== claimantId
                    ) {
                        throw new Error("PLAYLIST_ALREADY_CLAIMED");
                    }

                    // Controleer afgewezen claims voordat we curator-,
                    // playlist- of submissiongegevens wijzigen.
                    const rejectedClaim = currentPlaylist?.claims.find(
                        (claim) => claim.status === "REJECTED",
                    );

                    if (rejectedClaim) {
                        throw new Error("PLAYLIST_CLAIM_REQUIRES_REVIEW");
                    }

                    const existingVerifiedClaim =
                        currentPlaylist?.claims.find(
                            (claim) => claim.status === "VERIFIED",
                        );

                    if (existingVerifiedClaim) {
                        if (
                            existingVerifiedClaim.claimantClerkUserId !==
                            claimantId
                        ) {
                            throw new Error("PLAYLIST_ALREADY_CLAIMED");
                        }

                        return existingVerifiedClaim;
                    }


                    let curator = await tx.curator.findUnique({
                        where: {
                            clerkUserId: claimantId,
                        },
                    });

                    if (!curator) {
                        curator = await tx.curator.create({
                            data: {
                                name: playlist.ownerDisplayName,
                                contactMethod: "INAPP",
                                consent: false,
                                clerkUserId: claimantId,
                            },
                        });
                    }

                    let playlistRecord = currentPlaylist;

                    if (!playlistRecord) {
                        playlistRecord = await tx.playlist.create({
                            data: {
                                curatorId: curator.id,
                                name: playlist.name,
                                spotifyPlaylistId: playlist.id,
                                spotifyUrl: playlist.spotifyUrl,
                                description: playlist.description,
                                ownerSpotifyId: playlist.ownerSpotifyId,
                                ownerDisplayName:
                                    playlist.ownerDisplayName,
                                genres: [],
                                rules: {
                                    spotifyImageUrl: playlist.imageUrl,
                                },
                            },
                            include: {
                                curator: true,
                                claims: true,
                            },
                        });
                    } else if (
                        playlistRecord.curatorId !== curator.id
                    ) {
                        // Koppel een bestaande geïmporteerde playlist
                        // aan de geverifieerde curator.
                        // De oorspronkelijke curator blijft bestaan.
                        const playlistId = playlistRecord.id;

                        // Verplaats geen bestaande playlist met historische submissions
                        // automatisch naar een ander curatorprofiel.
                        const submissionCount = await tx.submission.count({
                            where: {
                                playlistId,
                            },
                        });

                        if (submissionCount > 0) {
                            throw new Error("PLAYLIST_TRANSFER_REQUIRES_REVIEW");
                        }

                        // Houd bestaande submissions gekoppeld
                        // aan de curator die de playlist nu beheert.
                        await tx.submission.updateMany({
                            where: {
                                playlistId,
                            },
                            data: {
                                curatorId: curator.id,
                            },
                        });

                        // Houd bestaande playlistclaims gekoppeld
                        // aan hetzelfde curatorprofiel als de playlist.
                        await tx.playlistClaim.updateMany({
                            where: {
                                playlistId,
                                status: "PENDING",
                            },
                            data: {
                                curatorId: curator.id,
                            },
                        });

                        // Koppel de bestaande playlist aan
                        // de geverifieerde curator.
                        playlistRecord = await tx.playlist.update({
                            where: {
                                id: playlistId,
                            },
                            data: {
                                curatorId: curator.id,
                            },
                            include: {
                                curator: true,
                                claims: true,
                            },
                        });
                    }

                    // Een onbevestigde claim mag de echte Spotify-
                    // eigenaar niet permanent blokkeren.
                    const existingClaim =
                        await tx.playlistClaim.findUnique({
                            where: {
                                playlistId: playlistRecord.id,
                            },
                        });

                    if (existingClaim) {
                        if (existingClaim.status === "REJECTED") {
                            throw new Error(
                                "PLAYLIST_CLAIM_REQUIRES_REVIEW",
                            );
                        }

                        return tx.playlistClaim.update({
                            where: {
                                id: existingClaim.id,
                            },
                            data: {
                                curatorId: curator.id,
                                claimantClerkUserId: claimantId,
                                status: "VERIFIED",
                                verificationMethod: "SPOTIFY",
                                verifiedAt,
                                rejectedAt: null,
                            },
                        });
                    }

                    return tx.playlistClaim.create({
                        data: {
                            playlistId: playlistRecord.id,
                            curatorId: curator.id,
                            claimantClerkUserId: claimantId,
                            status: "VERIFIED",
                            verificationMethod: "SPOTIFY",
                            verifiedAt,
                        },
                    });
                },
            );

            return redirectWithResult(
                "verified",
                verifiedClaim.id,
            );
        }

        return res.status(400).json({
            error: "INVALID_OR_EXPIRED_CURATOR_ONBOARDING_STATE",
            message: "Please restart playlist verification.",
        });
    } catch (error) {
        const errorCode =
            error instanceof Error ? error.message : "";

        const expectedConflicts = new Set([
            "PLAYLIST_ALREADY_CLAIMED",
            "CURATOR_ALREADY_LINKED",
            "PLAYLIST_CURATOR_CONFLICT",
            "PLAYLIST_CLAIM_REQUIRES_REVIEW",
            "PLAYLIST_TRANSFER_REQUIRES_REVIEW",
        ]);

        if (expectedConflicts.has(errorCode)) {
            return redirectWithResult(
                errorCode === "PLAYLIST_CLAIM_REQUIRES_REVIEW" ||
                    errorCode === "PLAYLIST_TRANSFER_REQUIRES_REVIEW"
                    ? "requires-review"
                    : "already-claimed",
            );
        }
        console.error(
            "CURATOR_SPOTIFY_VERIFICATION_ERROR",
            error instanceof Error
                ? error.message
                : "UNKNOWN_ERROR",
        );

        return res.status(500).json({
            error: "SPOTIFY_VERIFICATION_FAILED",
        });
    }
});

router.post("/", async (req, res) => {
    try {
        const { userId } = getAuth(req);

        if (!userId) {
            return res.status(401).json({
                error: "UNAUTHORIZED",
                message: "You must be signed in.",
            });
        }

        const playlistId = String(req.body?.playlistId || "").trim();

        if (!playlistId) {
            return res.status(400).json({
                error: "PLAYLIST_ID_REQUIRED",
            });
        }

        const playlist = await prisma.playlist.findUnique({
            where: {
                id: playlistId,
            },
            select: {
                id: true,
                curatorId: true,
                name: true,
                spotifyPlaylistId: true,
                spotifyUrl: true,
                ownerDisplayName: true,
                ownerSpotifyId: true,
                curator: {
                    select: {
                        id: true,
                        clerkUserId: true,
                        name: true,
                    },
                },
                claims: {
                    select: {
                        id: true,
                        claimantClerkUserId: true,
                        status: true,
                    },
                },
            },
        });

        if (!playlist) {
            return res.status(404).json({
                error: "PLAYLIST_NOT_FOUND",
            });
        }

        if (
            playlist.curator.clerkUserId &&
            playlist.curator.clerkUserId !== userId
        ) {
            return res.status(409).json({
                error: "CURATOR_ALREADY_LINKED",
                message: "This curator profile is already linked to another account.",
            });
        }

        const existingClaim = playlist.claims[0] ?? null;

        if (existingClaim) {
            if (existingClaim.claimantClerkUserId === userId) {
                return res.status(200).json({
                    claim: existingClaim,
                    created: false,
                });
            }

            return res.status(409).json({
                error: "PLAYLIST_ALREADY_CLAIMED",
                status: existingClaim.status,
            });
        }

        const claim = await prisma.playlistClaim.create({
            data: {
                playlistId: playlist.id,
                curatorId: playlist.curatorId,
                claimantClerkUserId: userId,
                status: "PENDING",
            },
            select: {
                id: true,
                playlistId: true,
                curatorId: true,
                claimantClerkUserId: true,
                status: true,
                verificationMethod: true,
                createdAt: true,
                updatedAt: true,
                verifiedAt: true,
                rejectedAt: true,
            },
        });

        return res.status(201).json({
            claim,
            created: true,
            playlist: {
                id: playlist.id,
                name: playlist.name,
                spotifyPlaylistId: playlist.spotifyPlaylistId,
                spotifyUrl: playlist.spotifyUrl,
                ownerDisplayName: playlist.ownerDisplayName,
                ownerSpotifyId: playlist.ownerSpotifyId,
            },
        });
    } catch (error) {
        console.error("CREATE_PLAYLIST_CLAIM_ERROR", error);

        return res.status(500).json({
            error: "COULD_NOT_CREATE_PLAYLIST_CLAIM",
        });
    }
});

export default router;
