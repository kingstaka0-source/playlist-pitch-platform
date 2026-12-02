import { isReservedExampleEmail } from "../lib/emailSafety";
import { Router, type Response } from "express";
import { Resend } from "resend";
import { prisma } from "../db";
import { buildPitchPrompt } from "../services/ai/buildPitchPrompt";
import { parseAiPitch } from "../services/ai/parseAiPitch";
import { generateTextFromAi } from "../services/ai/generateTextFromAi";
import { getArtistUsage } from "./artists";
import { generatePitch } from "../pitch/generatePitch";
import {
  reserveOutreach,
  markOutreachSent,
  markOutreachUncertain,
} from "../services/outreachReservation";

const router = Router();

const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

type CuratorLike = {
  email?: string | null;
  contactMethod?: string | null;
  consent?: boolean | null;
  contactConfidence?: number | null;
};

type LaunchCampaignRequestBody = {
  trackId?: unknown;
  matchIds?: unknown;
  queueEmail?: unknown;
};

function getArtistId(res: Response): string {
  return String(res.locals?.artist?.id || "").trim();
}

function canEmailCurator(curator: CuratorLike | null | undefined) {
  return (
    !!curator?.email &&
    curator.contactMethod === "EMAIL" &&
    curator.consent === true &&
    (curator.contactConfidence ?? 0) >= 60
  );
}

async function isEmailSuppressed(email?: string | null) {
  const normalizedEmail = String(email || "").trim().toLowerCase();

  if (!normalizedEmail) {
    return false;
  }

  const suppression = await prisma.emailSuppression.findUnique({
    where: {
      email: normalizedEmail,
    },
    select: {
      id: true,
    },
  });

  return !!suppression;
}

function resolveRecipient(curatorEmail?: string | null) {
  const resendTestTo = String(process.env.RESEND_TEST_TO || "").trim();

  if (!curatorEmail) return null;

  // Safety override for testing:
  // when RESEND_TEST_TO is configured, never email the real curator.
  if (resendTestTo) {
    return resendTestTo;
  }

  return curatorEmail;
}



async function getUsageOr404(artistId: string) {
  return getArtistUsage(artistId);
}

function denyFreeLimit(res: any, usage: any) {
  return res.status(403).json({
    error: "FREE_LIMIT_REACHED",
    message:
      "FREE plan allows 3 created pitches per month. Upgrade to PRO for unlimited pitches.",
    upgradeRequired: true,
    paywall: {
      plan: usage?.plan ?? "FREE",
      feature: "PITCH_CREATE_LIMIT",
      month: usage?.month ?? null,
    },
  });
}

function denyPaidRequired(res: any, usage: any, message: string) {
  return res.status(403).json({
    error: "PAID_PLAN_REQUIRED",
    message,
    upgradeRequired: true,
    paywall: {
      plan: usage?.plan ?? "FREE",
      feature: "PRO_ONLY",
      month: usage?.month ?? null,
    },
  });
}

/**
 * 🔥 FIXED AI + FALLBACK
 */
async function buildAiPitchForMatch(match: any, channel: string) {
  const artist = await prisma.artist.findUnique({
    where: { id: match.track.artistId },
    select: {
      name: true,
      spotifyArtistName: true,
    },
  });

  const trackTitle = match.track?.title || "Untitled Track";
  const trackArtists = Array.isArray(match.track?.artists)
    ? match.track.artists
    : [];

  const artistName =
    trackArtists.length > 0
      ? trackArtists.join(", ")
      : artist?.spotifyArtistName || artist?.name || "Unknown Artist";
  const playlistName = match.playlist?.name || "Playlist";
  const curatorName = match.playlist?.curator?.name || null;
  const playlistGenres = match.playlist?.genres || [];

  try {
    const prompt = buildPitchPrompt({
      artistName,
      trackTitle,
      trackArtists,
      curatorName,
      playlistName,
      playlistGenres,
      channel: (channel === "INAPP" ? "INAPP" : "EMAIL") as "EMAIL" | "INAPP",
    });

    const aiRaw = await generateTextFromAi(prompt);
    const parsed = parseAiPitch(aiRaw);

    return {
      subject: parsed.subject,
      body: parsed.body,
    };
  } catch {
    const fallback = generatePitch({
      curatorName,
      playlistName,
      trackTitle,
      artistName,
      genres: playlistGenres,
      tempo: null,
    });

    return {
      subject: fallback.subject,
      body: fallback.body,
    };
  }
}

/**
 * GET PITCHES
 * Supports:
 * - /pitches?trackId=...&artistId=...
 * - /pitches?matchId=...&artistId=...
 * - /pitches/all?artistId=...
 */
router.get("/", async (req, res) => {
  try {
    const artistId = getArtistId(res);
    const trackId =
      typeof req.query.trackId === "string" ? req.query.trackId.trim() : "";
    const matchId =
      typeof req.query.matchId === "string" ? req.query.matchId.trim() : "";

    if (!artistId) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
      });
    }

    if (!trackId && !matchId) {
      return res.status(400).json({
        error: "MISSING_FILTER",
        message: "trackId or matchId is required",
      });
    }

    const pitches = await prisma.pitch.findMany({
      where: {
        ...(matchId ? { matchId } : {}),
        ...(trackId
          ? {
            match: {
              trackId,
              track: {
                artistId,
              },
            },
          }
          : {
            match: {
              track: {
                artistId,
              },
            },
          }),
      },
      include: {
        match: {
          include: {
            track: true,
            playlist: {
              include: {
                curator: true,
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    return res.json(pitches);
  } catch (error: any) {
    console.error("GET_PITCHES_ERROR", error?.message ?? error);
    return res.status(500).json({
      error: "GET_PITCHES_FAILED",
      message: error?.message ?? String(error),
    });
  }
});

/**
 * GET ALL PITCHES FOR ARTIST
 */
router.get("/all", async (req, res) => {
  try {
    const artistId = getArtistId(res);

    if (!artistId) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
      });
    }

    const pitches = await prisma.pitch.findMany({
      where: {
        match: {
          track: {
            artistId,
          },
        },
      },
      include: {
        match: {
          include: {
            track: true,
            playlist: {
              include: {
                curator: true,
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    const enrichedPitches = pitches.map((pitch) => {
      const playlist = pitch.match?.playlist ?? null;
      const playlistRules = (playlist?.rules ?? {}) as Record<string, any>;

      return {
        ...pitch,
        playlistDetails: playlist
          ? {
            id: playlist.id,
            name: playlist.name,
            followers: Number(playlistRules.spotifyFollowers ?? 0),
            imageUrl: playlistRules.spotifyImageUrl ?? null,
            spotifyUrl:
              playlist.spotifyUrl ||
              (playlist.spotifyPlaylistId
                ? `https://open.spotify.com/playlist/${playlist.spotifyPlaylistId}`
                : null),
          }
          : null,
      };
    });

    return res.json(enrichedPitches);
  } catch (error: any) {
    console.error("GET_ALL_PITCHES_ERROR", error?.message ?? error);
    return res.status(500).json({
      error: "GET_ALL_PITCHES_FAILED",
      message: error?.message ?? String(error),
    });
  }
});

/**
 * CREATE SINGLE PITCH
 * FREE = max 3 created pitches/month
 * TRIAL / PRO = unlimited
 */
router.post("/", async (req, res) => {
  try {
    const artistId = getArtistId(res);
    const matchId = req.body?.matchId;

    if (!artistId) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
      });
    }

    if (!matchId) {
      return res.status(400).json({
        error: "MISSING_MATCH_ID",
        message: "matchId is required",
      });
    }

    const match = await prisma.match.findUnique({
      where: { id: matchId },
      include: {
        track: true,
        playlist: { include: { curator: true } },
        pitch: true,
      },
    });

    if (!match) {
      return res.status(404).json({ error: "Match not found" });
    }

    if (match.track.artistId !== artistId) {
      return res.status(403).json({
        error: "FORBIDDEN",
        message: "This match does not belong to the current artist.",
      });
    }

    if (match.pitch) {
      return res.json({ ok: true, pitch: match.pitch });
    }

    const usage = await getUsageOr404(artistId);

    if (!usage) {
      return res.status(404).json({ error: "ARTIST_NOT_FOUND" });
    }

    if (usage.plan === "FREE" && !usage.allowed) {
      return denyFreeLimit(res, usage);
    }

    const pitch = await prisma.pitch.create({
      data: {
        matchId,
        subject: `Track suggestion: ${match.track.title}`,
        body: "",
        status: "DRAFT",
        channel: "EMAIL",
      },
    });

    return res.json({ ok: true, pitch });
  } catch (error: any) {
    console.error("CREATE_PITCH_ERROR", error?.message ?? error);
    return res.status(500).json({
      error: "CREATE_PITCH_FAILED",
      message: error?.message ?? String(error),
    });
  }
});

/**
 * GET SINGLE PITCH
 */
router.get("/:id", async (req, res) => {
  try {
    const artistId = getArtistId(res);
    const pitchId = String(req.params.id || "").trim();

    if (!artistId) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
      });
    }

    if (!pitchId) {
      return res.status(400).json({
        error: "MISSING_PITCH_ID",
        message: "pitch id is required",
      });
    }

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        match: {
          include: {
            track: true,
            playlist: {
              include: {
                curator: true,
              },
            },
          },
        },
      },
    });

    if (!pitch) {
      return res.status(404).json({ error: "PITCH_NOT_FOUND" });
    }

    if (pitch.match.track.artistId !== artistId) {
      return res.status(403).json({
        error: "FORBIDDEN",
        message: "This pitch does not belong to the current artist.",
      });
    }

    return res.json({
      ok: true,
      pitch: {
        ...pitch,
        track: pitch.match.track,
        playlist: pitch.match.playlist,
      },
    });
  } catch (error: any) {
    console.error("GET_PITCH_DETAIL_ERROR", error?.message ?? error);
    return res.status(500).json({
      error: "GET_PITCH_DETAIL_FAILED",
      message: error?.message ?? String(error),
    });
  }
});

router.post("/:id/email", async (req, res) => {
  try {
    const artistId = getArtistId(res);
    const pitchId =
      typeof req.params.id === "string" ? req.params.id.trim() : "";

    if (!artistId) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
      });
    }

    if (!pitchId) {
      return res.status(400).json({
        error: "MISSING_PITCH_ID",
        message: "pitch id is required",
      });
    }

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        match: {
          include: {
            track: true,
            playlist: {
              include: {
                curator: true,
              },
            },
          },
        },
      },
    });

    if (!pitch) {
      return res.status(404).json({
        error: "PITCH_NOT_FOUND",
      });
    }

    if (pitch.match.track.artistId !== artistId) {
      return res.status(403).json({
        error: "FORBIDDEN",
        message: "This pitch does not belong to the current artist.",
      });
    }

    const usage = await getUsageOr404(artistId);

    if (!usage) {
      return res.status(404).json({ error: "ARTIST_NOT_FOUND" });
    }

    if (usage.plan === "FREE") {
      return denyPaidRequired(
        res,
        usage,
        "Sending emails is available on TRIAL or PRO."
      );
    }

    if (!resend) {
      return res.status(500).json({
        error: "RESEND_NOT_CONFIGURED",
        message: "RESEND_API_KEY is missing",
      });
    }

    const curator = pitch.match.playlist?.curator;
    if (!canEmailCurator(curator)) {
      return res.status(400).json({
        error: "CURATOR_NOT_SENDABLE",
        message: "Curator has no allowed email contact method.",
      });
    }

    if (await isEmailSuppressed(curator?.email)) {
      return res.status(400).json({
        error: "EMAIL_SUPPRESSED",
        message: "This curator email address is suppressed and cannot be emailed.",
      });
    }

    const to = resolveRecipient(curator?.email);
    if (!to) {
      return res.status(400).json({
        error: "NO_RECIPIENT",
        message: "No recipient email available.",
      });
    }

    const from = String(process.env.EMAIL_FROM || "").trim();
    if (!from) {
      return res.status(500).json({
        error: "EMAIL_FROM_MISSING",
        message: "EMAIL_FROM is missing",
      });
    }

    const track = pitch.match.track;

    const spotifyUrl = track.spotifyTrackId
      ? `https://open.spotify.com/track/${track.spotifyTrackId}`
      : "";

    const apiBaseUrl =
      "https://playlist-pitch-platform.onrender.com";

    const openPixelUrl =
      `${apiBaseUrl}/tracking/open/${pitch.id}`;

    const trackedSpotifyUrl = spotifyUrl
      ? `${apiBaseUrl}/tracking/click/${pitch.id}`
      : "";

    const finalBody = `
${pitch.body || ""}

${trackedSpotifyUrl ? `🎧 Listen on Spotify:\n${trackedSpotifyUrl}` : ""}

Tracking:
${openPixelUrl}
`.trim();

    const htmlBody = `
<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f6f6f6;font-family:Arial,sans-serif;color:#111;">
    <div style="max-width:640px;margin:0 auto;padding:24px;">
      <div style="background:#ffffff;border:1px solid #e5e5e5;border-radius:16px;padding:28px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#666;margin-bottom:16px;">
          TuneReach
        </div>

        <h1 style="font-size:22px;line-height:1.3;margin:0 0 12px;">
          ${pitch.subject || `Track suggestion: ${track.title}`}
        </h1>

        <p style="font-size:15px;line-height:1.7;color:#222;white-space:pre-line;">
          ${pitch.body || ""}
        </p>

        ${trackedSpotifyUrl
        ? `<div style="margin-top:24px;">
                <a href="${trackedSpotifyUrl}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:14px 18px;border-radius:999px;font-weight:bold;">
                  Listen on Spotify
                </a>
              </div>`
        : ""
      }

        <p style="font-size:12px;color:#777;margin-top:28px;line-height:1.5;">
          Sent with TuneReach.  
        </p>

        <img src="${openPixelUrl}" width="1" height="1" style="display:none;" alt="" />
      </div>
    </div>
  </body>
</html>
`;


    const reservation = await reserveOutreach({
      artistId,
      trackId: pitch.match.track.id,
      curatorId: curator?.id,
      playlistId: pitch.match.playlist.id,
      pitchId: pitch.id,
      recipientEmail: to,
      identityEmail: curator?.email,
      source: "PITCH_SINGLE_EMAIL",
    });

    if (!reservation.ok) {
      return res.status(409).json({
        error: "CURATOR_ALREADY_CONTACTED",
        message: "This curator has already been contacted for this track.",
      });
    }

    let updated;

    try {
      if (
        process.env.RENDER !== "true" ||
        process.env.NODE_ENV !== "production" ||
        !(process.env.CLERK_SECRET_KEY || "").startsWith("sk_live_")
      ) {
        throw new Error("EMAIL_GUARD: Email delivery disabled in development.");
      }
      const emailResult = await resend.emails.send({
        from,
        to,
        subject: pitch.subject || `Track suggestion: ${track.title}`,
        text: finalBody.trim(),
        html: htmlBody,
      });

      if (emailResult.error) {
        throw new Error(
          `Resend failed: ${emailResult.error.message || JSON.stringify(emailResult.error)
          }`
        );
      }

      if (!emailResult.data?.id) {
        throw new Error(
          "Resend did not return an email id. Delivery outcome is uncertain."
        );
      }

      console.log("RESEND_EMAIL_SENT", {
        pitchId: pitch.id,
        messageId: emailResult.data.id,
      });

      const sentAt = new Date();

      updated = await prisma.pitch.update({
        where: { id: pitch.id },
        data: {
          status: "SENT",
          sentAt,
          sentTo: to,
          providerMessageId: emailResult.data.id,
          deliveryStatus: "SENT",
          deliveredAt: null,
          deliveryError: null,
        },
      });

      await markOutreachSent({
        deliveryId: reservation.deliveryId,
        providerMessageId: emailResult.data.id,
        sentAt,
      });
    } catch (error) {
      try {
        await markOutreachUncertain({
          deliveryId: reservation.deliveryId,
          error: error instanceof Error ? error.message : String(error),
        });
      } catch (reservationError) {
        console.error("PITCH_SINGLE_EMAIL_RESERVATION_UPDATE_FAILED", {
          pitchId: pitch.id,
          deliveryId: reservation.deliveryId,
          error: reservationError,
        });
      }

      throw error;
    }

    return res.json({
      ok: true,
      pitch: updated,
    });
  } catch (error: any) {
    if (
      error?.message === "OUTREACH_CURATOR_NOT_ELIGIBLE" ||
      error?.message === "OUTREACH_CURATOR_REQUIRED" ||
      error?.message === "OUTREACH_RECIPIENT_MISMATCH"
    ) {
      return res.status(400).json({
        error: "CURATOR_NOT_SENDABLE",
        message: "This curator is not eligible for email outreach.",
      });
    }

    console.error("SEND_PITCH_EMAIL_ERROR", error?.message ?? error);
    return res.status(500).json({
      error: "SEND_PITCH_EMAIL_FAILED",
      message: error?.message ?? String(error),
    });
  }
});

/**
 * LAUNCH CAMPAIGN
 * FREE = blocked
 * TRIAL / PRO = allowed
 */
router.post("/launch-campaign", async (req, res) => {
  try {
    const artistId = getArtistId(res);
    const trackId =
      typeof req.body?.trackId === "string"
        ? req.body.trackId.trim()
        : "";

    const selectedMatchIds = Array.isArray(req.body?.matchIds)
      ? req.body.matchIds
        .filter((id: unknown): id is string => typeof id === "string")
        .map((id: string) => id.trim())
        .filter(Boolean)
      : [];

    const matchIds = [...new Set<string>(selectedMatchIds)];

    if (!artistId) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
      });
    }

    if (!trackId) {
      return res.status(400).json({
        error: "MISSING_TRACK_ID",
        message: "trackId is required",
      });
    }

    if (matchIds.length === 0) {
      return res.status(400).json({
        error: "NO_MATCHES_SELECTED",
        message: "Select at least one playlist before launching a campaign.",
      });
    }

    if (matchIds.length > 50) {
      return res.status(400).json({
        error: "TOO_MANY_MATCHES_SELECTED",
        message: "A maximum of 50 playlists can be selected per campaign.",
      });
    }

    const usage = await getUsageOr404(artistId);

    if (!usage) {
      return res.status(404).json({ error: "ARTIST_NOT_FOUND" });
    }

    if (usage.plan === "FREE") {
      return denyPaidRequired(
        res,
        usage,
        "Campaign launch is available on TRIAL or PRO."
      );
    }

    if (!resend) {
      return res.status(500).json({
        error: "RESEND_NOT_CONFIGURED",
        message: "RESEND_API_KEY is missing",
      });
    }

    const from = String(process.env.EMAIL_FROM || "").trim();

    if (!from) {
      return res.status(500).json({
        error: "EMAIL_FROM_MISSING",
        message: "EMAIL_FROM is missing",
      });
    }

    const ownedTrack = await prisma.track.findFirst({
      where: {
        id: trackId,
        artistId,
      },
      select: { id: true },
    });

    if (!ownedTrack) {
      return res.status(404).json({
        error: "TRACK_NOT_FOUND",
      });
    }

    const matches = await prisma.match.findMany({
      where: {
        id: {
          in: matchIds,
        },
        trackId,
        isActive: true,
        track: {
          artistId,
        },
        playlist: {
          curator: {
            email: { not: null },
            contactMethod: "EMAIL",
            consent: true,
            contactConfidence: { gte: 60 },
          },
        },
      },
      include: {
        track: true,
        playlist: {
          include: {
            curator: true,
          },
        },
        pitch: true,
      },
      orderBy: {
        fitScore: "desc",
      },
    });

    let generated = 0;
    let sent = 0;
    let skippedAlreadySent = 0;
    let skippedNoEmail = 0;
    let skippedFakeEmail = 0;
    let failed = 0;

    // =====================================
    // CREATE CAMPAIGN FIRST
    // =====================================

    const campaignHistory = await prisma.campaignHistory.create({
      data: {
        trackId,

        matchesCount: matches.length,
        placementsCount: 0,
        successRate: 0,

        selectedPlaylists: matchIds.length,
        generatedPitches: 0,
        emailsSent: 0,

        skippedAlreadySent: 0,
        skippedNoEmail: 0,
        skippedFakeEmail: 0,
        failed: 0,

        status: "RUNNING",

        items: {
          create: matches.map((match) => ({
            matchId: match.id,
            pitchId: match.pitch?.id ?? null,
          })),
        },
      },
      include: {
        items: true,
      },
    });

    const campaignItemByMatchId = new Map(
      campaignHistory.items.map((item) => [
        item.matchId,
        item,
      ]),
    );

    // =====================================
    // PROCESS SELECTED MATCHES
    // =====================================

    for (const match of matches) {
      try {
        const curator = match.playlist?.curator;

        const campaignItem =
          campaignItemByMatchId.get(match.id);

        if (!campaignItem) {
          failed++;
          console.error(
            "CAMPAIGN_ITEM_NOT_FOUND",
            match.id,
          );
          continue;
        }

        if (!canEmailCurator(curator)) {
          skippedNoEmail++;
          continue;
        }

        if (await isEmailSuppressed(curator?.email)) {
          skippedNoEmail++;
          continue;
        }

        const to = resolveRecipient(curator?.email);

        if (!to) {
          skippedNoEmail++;
          continue;
        }

        if (isReservedExampleEmail(to) || isReservedExampleEmail(curator?.email)) {
          skippedFakeEmail++;

          await prisma.campaignEvent.create({
            data: {
              campaignId: campaignHistory.id,
              campaignItemId: campaignItem.id,
              pitchId: match.pitch?.id ?? null,
              matchId: match.id,
              type: "SKIPPED_FAKE_EMAIL",
              metadata: {
                email: to,
                reason: "Reserved example email address",
              },
            },
          });

          console.log("SKIPPED_RESERVED_EMAIL", {
            matchId: match.id,
          });
          continue;
        }

        if (isReservedExampleEmail(to) || isReservedExampleEmail(curator?.email)) {
          skippedFakeEmail++;

          console.log("SKIPPED_RESERVED_EMAIL", {
            matchId: match.id,
          });

          continue;
        }

        // Already sent before this campaign:
        // do not send again and do not create a new SENT event.
        if (match.pitch?.status === "SENT") {
          skippedAlreadySent++;
          continue;
        }

        let pitch = match.pitch;

        // ===================================
        // GENERATE PITCH WHEN NEEDED
        // ===================================

        if (!pitch) {
          const aiPitch =
            await buildAiPitchForMatch(
              match,
              "EMAIL",
            );

          pitch = await prisma.pitch.create({
            data: {
              matchId: match.id,
              subject: aiPitch.subject,
              body: aiPitch.body,
              status: "DRAFT",
              channel: "EMAIL",
              sentTo: to,
            },
          });

          generated++;

          // Connect newly created pitch to this campaign item.
          await prisma.campaignHistoryItem.update({
            where: {
              id: campaignItem.id,
            },
            data: {
              pitchId: pitch.id,
            },
          });
        }

        // ===================================
        // BUILD EMAIL
        // ===================================

        const track = match.track;

        const spotifyUrl = track.spotifyTrackId
          ? `https://open.spotify.com/track/${track.spotifyTrackId}`
          : "";

        const apiBaseUrl =
          "https://playlist-pitch-platform.onrender.com";

        const openPixelUrl =
          `${apiBaseUrl}/tracking/open/${pitch.id}` +
          `?campaignId=${encodeURIComponent(campaignHistory.id)}` +
          `&campaignItemId=${encodeURIComponent(campaignItem.id)}` +
          `&matchId=${encodeURIComponent(match.id)}`;

        const trackedSpotifyUrl = spotifyUrl
          ? `${apiBaseUrl}/tracking/click/${pitch.id}` +
          `?campaignId=${encodeURIComponent(campaignHistory.id)}` +
          `&campaignItemId=${encodeURIComponent(campaignItem.id)}` +
          `&matchId=${encodeURIComponent(match.id)}`
          : "";

        const finalBody = `
${pitch.body || ""}

${trackedSpotifyUrl
            ? `Listen on Spotify:\n${trackedSpotifyUrl}`
            : ""
          }
`.trim();

        const htmlBody = `
<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f6f6f6;font-family:Arial,sans-serif;color:#111;">
    <div style="max-width:640px;margin:0 auto;padding:24px;">
      <div style="background:#ffffff;border:1px solid #e5e5e5;border-radius:16px;padding:28px;">

        <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#666;margin-bottom:16px;">
          TuneReach
        </div>

        <h1 style="font-size:22px;line-height:1.3;margin:0 0 12px;">
          ${pitch.subject ||
          `Track suggestion: ${track.title}`
          }
        </h1>

        <p style="font-size:15px;line-height:1.7;color:#222;white-space:pre-line;">
          ${pitch.body || ""}
        </p>

        ${trackedSpotifyUrl
            ? `<div style="margin-top:24px;">
                <a
                  href="${trackedSpotifyUrl}"
                  style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:14px 18px;border-radius:999px;font-weight:bold;"
                >
                  Listen on Spotify
                </a>
              </div>`
            : ""
          }

        <p style="font-size:12px;color:#777;margin-top:28px;line-height:1.5;">
          Sent with TuneReach.
        </p>

        <img
          src="${openPixelUrl}"
          width="1"
          height="1"
          style="display:none;"
          alt=""
        />

      </div>
    </div>
  </body>
</html>
`;


        // ===================================
        // SEND EMAIL
        // ===================================

        const reservation = await reserveOutreach({
          artistId,
          trackId,
          curatorId: curator?.id,
          playlistId: match.playlist.id,
          pitchId: pitch.id,
          recipientEmail: to,
          identityEmail: curator?.email,
          source: "PITCH_LAUNCH_CAMPAIGN",
        });

        if (!reservation.ok) {
          skippedAlreadySent++;

          console.log("CAMPAIGN_OUTREACH_DUPLICATE_SKIPPED", {
            matchId: match.id,
            pitchId: pitch.id,
          });

          continue;
        }

        let outreachMarkedSent = false;

        try {
          if (
            process.env.RENDER !== "true" ||
            process.env.NODE_ENV !== "production" ||
            !(process.env.CLERK_SECRET_KEY || "").startsWith("sk_live_")
          ) {
            throw new Error("EMAIL_GUARD: Email delivery disabled in development.");
          }
          const emailResult = await resend.emails.send({
            from,
            to,
            subject: pitch.subject || `Track suggestion: ${track.title}`,
            text: finalBody.trim(),
            html: htmlBody,
          });

          if (emailResult.error) {
            throw new Error(
              `Resend failed: ${emailResult.error.message ||
              JSON.stringify(emailResult.error)
              }`
            );
          }

          if (!emailResult.data?.id) {
            throw new Error(
              "Resend did not return an email id. Delivery outcome is uncertain."
            );
          }

          console.log("RESEND_CAMPAIGN_EMAIL_SENT", {
            campaignId: campaignHistory.id,
            pitchId: pitch.id,
            matchId: match.id,
            messageId: emailResult.data.id,
          });

          const sentAt = new Date();

          await prisma.pitch.update({
            where: {
              id: pitch.id,
            },
            data: {
              status: "SENT",
              sentAt,
              sentTo: to,
              providerMessageId: emailResult.data.id,
              deliveryStatus: "SENT",
              deliveredAt: null,
              deliveryError: null,
            },
          });

          await markOutreachSent({
            deliveryId: reservation.deliveryId,
            providerMessageId: emailResult.data.id,
            sentAt,
          });

          outreachMarkedSent = true;

          // ===================================
          // SAVE REAL SENT EVENT
          // ===================================

          await prisma.campaignEvent.create({
            data: {
              campaignId: campaignHistory.id,
              campaignItemId: campaignItem.id,
              pitchId: pitch.id,
              matchId: match.id,
              type: "SENT",
              metadata: {
                sentTo: to,
                subject:
                  pitch.subject ||
                  `Track suggestion: ${track.title}`,
              },
            },
          });

          sent++;
        } catch (error) {
          if (!outreachMarkedSent) {
            try {
              await markOutreachUncertain({
                deliveryId: reservation.deliveryId,
                error: error instanceof Error ? error.message : String(error),
              });
            } catch (reservationError) {
              console.error("CAMPAIGN_OUTREACH_RESERVATION_UPDATE_FAILED", {
                pitchId: pitch.id,
                deliveryId: reservation.deliveryId,
                error: reservationError,
              });
            }
          }

          throw error;
        }
      } catch (error) {
        failed++;

        console.error(
          "LAUNCH_CAMPAIGN_MATCH_FAILED",
          match.id,
          error,
        );
      }
    }

    // =====================================
    // FINAL CAMPAIGN COUNTERS
    // =====================================

    const successRate =
      matches.length > 0
        ? Math.round(
          (sent / matches.length) * 100,
        )
        : 0;

    const campaignStatus =
      matches.length === 0
        ? "NO_ELIGIBLE_PLAYLISTS"
        : sent === 0 && failed > 0
          ? "FAILED"
          : sent === 0
            ? "NO_EMAILS_SENT"
            : sent < matchIds.length || failed > 0
              ? "PARTIAL"
              : "COMPLETED";

    await prisma.campaignHistory.update({
      where: {
        id: campaignHistory.id,
      },
      data: {
        generatedPitches: generated,
        emailsSent: sent,

        skippedAlreadySent,
        skippedNoEmail,
        skippedFakeEmail,
        failed,

        successRate,

        status: campaignStatus,
      },
    });

    // =====================================
    // RESPONSE
    // =====================================

    return res.json({
      ok: true,

      campaignId: campaignHistory.id,

      trackId,

      selected: matchIds.length,
      eligibleMatches: matches.length,
      campaignStatus,

      generated,
      sent,

      skippedAlreadySent,
      skippedNoEmail,
      skippedFakeEmail,

      failed,
    });
  } catch (error: any) {
    console.error("LAUNCH_CAMPAIGN_ERROR", error?.message ?? error);
    return res.status(500).json({
      error: "LAUNCH_CAMPAIGN_FAILED",
      message: error?.message ?? String(error),
    });
  }
});

router.post("/send-all", async (req, res) => {
  try {
    const artistId = getArtistId(res);
    const trackId =
      typeof req.body?.trackId === "string" ? req.body.trackId.trim() : "";

    if (!artistId) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
      });
    }

    if (!trackId) {
      return res.status(400).json({
        error: "MISSING_TRACK_ID",
        message: "trackId is required",
      });
    }

    const usage = await getUsageOr404(artistId);

    if (!usage) {
      return res.status(404).json({ error: "ARTIST_NOT_FOUND" });
    }

    if (usage.plan === "FREE") {
      return denyPaidRequired(
        res,
        usage,
        "Bulk send is available on TRIAL or PRO."
      );
    }

    if (!resend) {
      return res.status(500).json({
        error: "RESEND_NOT_CONFIGURED",
        message: "RESEND_API_KEY is missing",
      });
    }

    const from = String(process.env.EMAIL_FROM || "").trim();
    if (!from) {
      return res.status(500).json({
        error: "EMAIL_FROM_MISSING",
        message: "EMAIL_FROM is missing",
      });
    }

    const pitches = await prisma.pitch.findMany({
      where: {
        status: "DRAFT",
        channel: "EMAIL",
        match: {
          trackId,
          track: {
            artistId,
          },
        },
      },
      include: {
        match: {
          include: {
            track: true,
            playlist: {
              include: {
                curator: true,
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: "asc",
      },
    });

    let sent = 0;
    let skippedNoRecipient = 0;
    let failed = 0;

    for (const pitch of pitches) {
      const curator = pitch.match.playlist?.curator;

      if (!canEmailCurator(curator)) {
        skippedNoRecipient++;
        continue;
      }

      if (await isEmailSuppressed(curator?.email)) {
        skippedNoRecipient++;
        console.log("SKIPPED_SUPPRESSED_EMAIL", {
          pitchId: pitch.id,
        });
        continue;
      }

      const to = resolveRecipient(curator?.email);

      if (!to) {
        skippedNoRecipient++;
        continue;
      }

      if (isReservedExampleEmail(to) || isReservedExampleEmail(curator?.email)) {


        console.log("SKIPPED_RESERVED_EMAIL", {
          pitchId: pitch.id,
        });

        continue;
      }

      const track = pitch.match.track;

      const spotifyUrl = track.spotifyTrackId
        ? `https://open.spotify.com/track/${track.spotifyTrackId}`
        : "";

      const apiBaseUrl =
        "https://playlist-pitch-platform.onrender.com";

      const openPixelUrl =
        `${apiBaseUrl}/tracking/open/${pitch.id}`;

      const trackedSpotifyUrl = spotifyUrl
        ? `${apiBaseUrl}/tracking/click/${pitch.id}`
        : "";

      const finalBody = `
${pitch.body || ""}

${trackedSpotifyUrl ? `🎧 Listen on Spotify:\n${trackedSpotifyUrl}` : ""}

Tracking:
${openPixelUrl}
`.trim();

      try {
        const htmlBody = `
<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f6f6f6;font-family:Arial,sans-serif;color:#111;">
    <div style="max-width:640px;margin:0 auto;padding:24px;">
      <div style="background:#ffffff;border:1px solid #e5e5e5;border-radius:16px;padding:28px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#666;margin-bottom:16px;">
          Playlist Pitch Platform
        </div>

        <h1 style="font-size:22px;line-height:1.3;margin:0 0 12px;">
          ${pitch.subject || `Track suggestion: ${track.title}`}
        </h1>

        <p style="font-size:15px;line-height:1.7;color:#222;white-space:pre-line;">
          ${pitch.body || ""}
        </p>

        ${trackedSpotifyUrl
            ? `<div style="margin-top:24px;">
                <a href="${trackedSpotifyUrl}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:14px 18px;border-radius:999px;font-weight:bold;">
                  Listen on Spotify
                </a>
              </div>`
            : ""
          }

        <p style="font-size:12px;color:#777;margin-top:28px;line-height:1.5;">
          Sent with Playlist Pitch Platform.
        </p>

        <img src="${openPixelUrl}" width="1" height="1" style="display:none;" alt="" />
      </div>
    </div>
  </body>
</html>
`;


        const reservation = await reserveOutreach({
          artistId,
          trackId: track.id,
          curatorId: curator?.id,
          playlistId: pitch.match.playlist.id,
          pitchId: pitch.id,
          recipientEmail: to,
          identityEmail: curator?.email,
          source: "PITCH_SEND_ALL",
        });

        if (!reservation.ok) {
          console.log("SEND_ALL_OUTREACH_DUPLICATE_SKIPPED", {
            pitchId: pitch.id,
          });
          continue;
        }

        try {
          if (
            process.env.RENDER !== "true" ||
            process.env.NODE_ENV !== "production" ||
            !(process.env.CLERK_SECRET_KEY || "").startsWith("sk_live_")
          ) {
            throw new Error("EMAIL_GUARD: Email delivery disabled in development.");
          }
          const emailResult = await resend.emails.send({
            from,
            to,
            subject: pitch.subject || `Track suggestion: ${track.title}`,
            text: finalBody,
            html: htmlBody,
          });

          if (emailResult.error) {
            throw new Error(
              `Resend failed: ${emailResult.error.message}`
            );
          }

          if (!emailResult.data?.id) {
            throw new Error("RESEND_DELIVERY_OUTCOME_UNKNOWN");
          }

          const sentAt = new Date();

          await prisma.pitch.update({
            where: { id: pitch.id },
            data: {
              status: "SENT",
              sentAt,
              sentTo: to,
              providerMessageId: emailResult.data.id,
              deliveryStatus: "SENT",
              deliveredAt: null,
              deliveryError: null,
            },
          });

          await markOutreachSent({
            deliveryId: reservation.deliveryId,
            providerMessageId: emailResult.data.id,
            sentAt,
          });

          console.log("RESEND_SEND_ALL_EMAIL_SENT", {
            pitchId: pitch.id,
            messageId: emailResult.data.id,
          });

          sent++;
        } catch (error) {
          try {
            await markOutreachUncertain({
              deliveryId: reservation.deliveryId,
              error: error instanceof Error ? error.message : String(error),
            });
          } catch (reservationError) {
            console.error(
              "SEND_ALL_RESERVATION_UPDATE_FAILED",
              pitch.id,
              reservationError
            );
          }

          throw error;
        }
      } catch (error) {
        console.error("SEND_ALL_SINGLE_EMAIL_FAILED", pitch.id, error);
        failed++;
      }
    }

    return res.json({
      ok: true,
      sent,
      skippedNoRecipient,
      failed,
      totalDraftsFound: pitches.length,
    });
  } catch (error: any) {
    console.error("SEND_ALL_PITCHES_ERROR", error?.message ?? error);
    return res.status(500).json({
      error: "SEND_ALL_PITCHES_FAILED",
      message: error?.message ?? String(error),
    });
  }
});

export default router;
