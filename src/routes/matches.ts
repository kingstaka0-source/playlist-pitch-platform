import { Router } from "express";
import { prisma } from "../db";
import { computeMatches } from "../matching";
import { Prisma } from "@prisma/client";
import { enqueueMatchJob } from "../matchQueue";
import { hasMatchableAudioFeatures, parseTrackGenres } from "../lib/trackGenres";

export const matches = Router();

function safeCuratorExternalUrl(
  value: string | null | undefined,
  instagramOnly = false,
): string | null {
  const raw = String(value || "").trim();

  if (!raw) return null;

  try {
    const url = new URL(raw);

    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }

    if (url.username || url.password || url.port) {
      return null;
    }

    const host = url.hostname.toLowerCase().replace(/\.$/, "");

    if (
      !host.includes(".") ||
      host.startsWith("[") ||
      /^[0-9.]+$/.test(host) ||
      /(^|\.)(localhost|local|internal|invalid|test|example)$/.test(host)
    ) {
      return null;
    }

    if (
      instagramOnly &&
      host !== "instagram.com" &&
      host !== "www.instagram.com"
    ) {
      return null;
    }

    return url.toString();
  } catch {
    return null;
  }
}

function safeCuratorWebsiteUrl(value: string | null | undefined): string | null {
  const raw = safeCuratorExternalUrl(value);

  if (!raw) return null;

  try {
    const url = new URL(raw);

    const host = url.hostname.toLowerCase().replace(/^www\./, "");

    const blockedHosts = [
      "spotify.com",
      "youtube.com",
      "youtu.be",
      "instagram.com",
      "forms.gle",
      "docs.google.com",
      "typeform.com",
      "airtable.com",
    ];

    const blocked = blockedHosts.some(
      (domain) => host === domain || host.endsWith(`.${domain}`),
    );

    return blocked ? null : url.toString();
  } catch {
    return null;
  }
}

// Save user-confirmed track genres and queue matching without calling Spotify.
matches.post("/matches/queue", async (req, res) => {
  try {
    const artistId = String(res.locals?.artist?.id || "").trim();
    if (!artistId) return res.status(401).json({ error: "UNAUTHORIZED" });
    const trackId = typeof req.body?.trackId === "string" ? req.body.trackId.trim() : "";
    if (!trackId) return res.status(400).json({ error: "TRACK_ID_REQUIRED", message: "Select a track first." });
    const provided = req.body?.genres !== undefined;
    const requested = provided ? parseTrackGenres(req.body.genres) : null;
    if (provided && !requested) {
      return res.status(400).json({ error: "INVALID_GENRES", message: "Enter up to 10 genres, each at most 48 characters." });
    }

    const result = await prisma.$transaction(async (tx) => {
      const track = await tx.track.findFirst({ where: { id: trackId, artistId }, select: { id: true, genres: true, audioFeatures: true } });
      if (!track) return { kind: "missing" as const };
      const genres = requested ?? track.genres;
      if (!genres.some((genre) => genre.trim()) && !hasMatchableAudioFeatures(track.audioFeatures)) {
        return { kind: "needs_genres" as const };
      }
      const active = await tx.matchJob.findFirst({
        where: { trackId, artistId, status: { in: ["QUEUED", "RUNNING"] } },
        select: { id: true },
      });
      if (active) return { kind: "busy" as const };
      if (requested) {
        await tx.track.update({ where: { id: track.id }, data: { genres: requested } });
      }
      const matchJob = await enqueueMatchJob(track.id, artistId, tx);
      return { kind: "queued" as const, matchJob, genres };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    if (result.kind === "missing") return res.status(404).json({ error: "TRACK_NOT_FOUND" });
    if (result.kind === "needs_genres") return res.status(422).json({ error: "GENRES_REQUIRED", message: "Add at least one track genre to find relevant playlists." });
    if (result.kind === "busy") return res.status(409).json({ error: "MATCHING_IN_PROGRESS", message: "Matching is already running. Wait for it to finish, then try again." });
    return res.json({ ok: true, matchJob: result.matchJob, genres: result.genres });
  } catch (error: any) {
    if (error?.code === "P2034") return res.status(409).json({ error: "MATCHING_CONFLICT", message: "Another update is in progress. Please try again." });
    console.error("MATCH QUEUE ERROR", error?.message ?? error);
    return res.status(500).json({ error: "MATCH_QUEUE_FAILED", message: "Unable to save genres and start matching." });
  }
});

matches.post("/matches/run", async (req, res) => {
  try {
    const { trackId } = req.body ?? {};

    if (!trackId) {
      return res.status(400).json({
        error: "trackId required",
      });
    }

    const artistId = String(res.locals?.artist?.id || "").trim();

    if (!artistId) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
      });
    }

    const ownedTrack = await prisma.track.findFirst({
      where: {
        id: String(trackId),
        artistId,
      },
      select: {
        id: true,
      },
    });

    if (!ownedTrack) {
      return res.status(404).json({
        error: "TRACK_NOT_FOUND",
      });
    }

    const created = await computeMatches(ownedTrack.id);

    return res.json({
      ok: true,
      count: created.length,
      matches: created,
    });
  } catch (err: any) {
    console.error("MATCH RUN ERROR", err?.message ?? err);

    return res.status(500).json({
      error: "match run failed",
      details: err?.message ?? String(err),
    });
  }
});

matches.get("/matches", async (req, res) => {
  try {
    const trackId = String(req.query.trackId || "");

if (!trackId) {
  return res.status(400).json({
    error: "trackId query param required",
  });
}

const artistId = String(res.locals?.artist?.id || "").trim();

if (!artistId) {
  return res.status(401).json({
    error: "UNAUTHORIZED",
  });
}

const ownedTrack = await prisma.track.findFirst({
  where: {
    id: trackId,
    artistId,
  },
  select: {
    id: true,
  },
});

if (!ownedTrack) {
  return res.status(404).json({
    error: "TRACK_NOT_FOUND",
  });
}

const list = await prisma.match.findMany({
  where: {
    trackId,
    isActive: true,
  },
  include: {
    playlist: {
      include: {
        curator: true,
        claims: {
          where: { status: "VERIFIED" },
          select: {
            curatorId: true,
            claimantClerkUserId: true,
          },
        },
      },
    },
  },
  
  orderBy: {
  fitScore: "desc",
 },
});

const ranked = list
  .map((m) => {
    const confidence =
      m.playlist?.curator?.contactConfidence || 0;

    const followers =
      Number((m.playlist.rules as any)?.spotifyFollowers ?? 0);

    const followerScore =
      followers >= 100000
        ? 40
        : followers >= 50000
        ? 30
        : followers >= 10000
        ? 20
        : followers >= 1000
        ? 10
        : 0;

    const smartScore =
      (m.fitScore || 0) +
      confidence +
      followerScore;

    return {
      ...m,
      smartScore,
    };
  })
  .sort((a, b) => {
    const fitDifference =
      (b.fitScore || 0) - (a.fitScore || 0);

    if (fitDifference !== 0) {
      return fitDifference;
    }

    return b.smartScore - a.smartScore;
  });

    const results = ranked.map((m) => {
      const curator = m.playlist?.curator;

      const canEmail =
        !!curator?.email &&
        curator.contactMethod === "EMAIL" &&
        curator.consent === true &&
        (curator.contactConfidence ?? 0) >= 60;

      const verifiedClaim = m.playlist?.claims?.find(
        (claim) =>
          claim.curatorId === m.playlist.curatorId &&
          Boolean(claim.claimantClerkUserId),
      );

      const rules = m.playlist?.rules;

      const settings =
        rules &&
        typeof rules === "object" &&
        !Array.isArray(rules) &&
        "curatorSettings" in rules
          ? rules.curatorSettings
          : null;

      const acceptingSubmissions =
        settings &&
        typeof settings === "object" &&
        !Array.isArray(settings) &&
        "acceptingSubmissions" in settings &&
        settings.acceptingSubmissions === true;

      const canSubmit = Boolean(
        verifiedClaim &&
          curator?.clerkUserId &&
          curator.clerkUserId === verifiedClaim.claimantClerkUserId &&
          acceptingSubmissions,
      );
      return {
        id: m.id,
        trackId: m.trackId,
        playlistId: m.playlistId,
        fitScore: m.fitScore,
        explanation: m.explanation,
        createdAt: m.createdAt,

        playlist: m.playlist
          ? {
              id: m.playlist.id,
              name: m.playlist.name,
              spotifyPlaylistId: m.playlist.spotifyPlaylistId,
              genres: m.playlist.genres,
              followers: Number(
                (m.playlist.rules as any)?.spotifyFollowers ?? 0,
              ),
              curator: curator
                ? {
                    id: curator.id,
                    name: curator.name,
                    email: curator.email,
                    contactMethod: curator.contactMethod,
                    consent: curator.consent,
                    languages: curator.languages,
                    contactConfidence: curator.contactConfidence,
                    submissionUrl: safeCuratorExternalUrl(curator.submissionUrl),
                    websiteUrl: safeCuratorWebsiteUrl(curator.websiteUrl),
                    instagramUrl: safeCuratorExternalUrl(curator.instagramUrl, true),
                    canEmail,
                    canSubmit,
                  }
                : null,
            }
          : null,
      };
    });

    return res.json(results);
  } catch (err: any) {
    console.error("MATCH LIST ERROR", err?.message ?? err);
    return res.status(500).json({
      error: "match list failed",
      details: err?.message ?? String(err),
    });
  }
});
