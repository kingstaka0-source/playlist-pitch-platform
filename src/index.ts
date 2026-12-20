import adminMailboxRouter from "./routes/adminMailbox";
import adminAgents from "./routes/adminAgents";
import publicMarketing from "./routes/publicMarketing";
import campaignAttributionRoutes, { startCampaignAttributionCleanup } from "./routes/campaignAttribution";
import "dotenv/config";
import express from "express";
import cors from "cors";

import { prisma } from "./db";
import { env } from "./env";

import { health } from "./routes/health";
import { artists } from "./routes/artists";
import { tracks } from "./routes/tracks";
import { curators } from "./routes/curators";
import { playlists } from "./routes/playlists";
import { matches } from "./routes/matches";
import pitches from "./routes/pitches";
import { intake } from "./routes/intake";
import { dashboard } from "./routes/dashboard";
import { billing } from "./routes/billing";
import { spotifyAuth } from "./routes/spotifyAuth";
import { stripeWebhookHandler } from "./routes/stripeWebhooks";
import { clerkLifecycleWebhookHandler } from "./routes/clerkLifecycle";
import { resendWebhookHandler } from "./routes/resendWebhooks";
import { legal } from "./routes/legal";
import { matchJobs } from "./routes/matchJobs";
import { requireLegal } from "./legalGate";
import { spotifyDebug } from "./routes/spotifyDebug";
import ai from "./routes/ai";
import { detection } from "./routes/detection";
import { tracking } from "./routes/tracking";
import { clickTracking } from "./routes/clickTracking";
import { followups } from "./routes/followups";
import authRoutes from "./routes/auth";
import curatorClaims from "./routes/curatorClaims";
import curatorDashboard from "./routes/curatorDashboard";
import submissions from "./routes/submissions";
import curatorSubmissions from "./routes/curatorSubmissions";
import { clerkMiddleware } from "@clerk/express";
import { requireCurrentArtist } from "./auth/requireCurrentArtist";
import campaigns from "./routes/campaigns";


const app = express();

app.use(clerkMiddleware());

function logStartupConfig() {
  const emailFrom = String(process.env.EMAIL_FROM || "").trim();
  const resendApiKey = String(process.env.RESEND_API_KEY || "").trim();
  const resendTestTo = String(process.env.RESEND_TEST_TO || "").trim();
  const spotifyClientId = String(process.env.SPOTIFY_CLIENT_ID || "").trim();
  const spotifyClientSecret = String(process.env.SPOTIFY_CLIENT_SECRET || "").trim();
  const stripeWebhookSecret = String(process.env.STRIPE_WEBHOOK_SECRET || "").trim();
  const databaseUrl = String(process.env.DATABASE_URL || "").trim();
  const frontendUrl = String(process.env.FRONTEND_URL || "").trim();

  console.log("STARTUP CONFIG", {
    nodeEnv: process.env.NODE_ENV || "development",
    port: env.PORT || 3100,
    databaseConfigured: !!databaseUrl,
    spotifyClientIdConfigured: !!spotifyClientId,
    spotifyClientSecretConfigured: !!spotifyClientSecret,
    resendConfigured: !!resendApiKey,
    emailFromConfigured: !!emailFrom,
    resendTestToConfigured: !!resendTestTo,
    stripeWebhookSecretConfigured: !!stripeWebhookSecret,
    frontendUrlConfigured: !!frontendUrl,
    frontendUrl,
  });

  if (!databaseUrl) {
    console.warn("ENV WARNING: DATABASE_URL is missing.");
  }

  if (!spotifyClientId || !spotifyClientSecret) {
    console.warn(
      "ENV WARNING: SPOTIFY_CLIENT_ID or SPOTIFY_CLIENT_SECRET is missing. Spotify routes may fail."
    );
  }

  if (!resendApiKey) {
    console.warn(
      "ENV WARNING: RESEND_API_KEY is missing. Email send routes will fail."
    );
  }

  if (!emailFrom) {
    console.warn(
      "ENV WARNING: EMAIL_FROM is missing. Email send routes will fail."
    );
  }

  if (emailFrom.toLowerCase() === "onboarding@resend.dev" && !resendTestTo) {
    console.warn(
      "ENV WARNING: EMAIL_FROM is onboarding@resend.dev but RESEND_TEST_TO is missing."
    );
  }

  if (!frontendUrl) {
    console.warn("ENV WARNING: FRONTEND_URL is missing.");
  }
}

process.on("uncaughtException", (error: Error) => {
  console.error("UNCAUGHT EXCEPTION", {
    message: error.message,
    stack: error.stack,
  });
});

process.on("unhandledRejection", (reason: unknown) => {
  console.error("UNHANDLED REJECTION", reason);
});

const allowedOrigins = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",

  "https://ppp-frontend-weld.vercel.app",

  "https://tunereach.app",
  "https://www.tunereach.app",
  "https://app.tunereach.app",

  "http://localhost:3000",
  "https://tunereach.app",
  "https://www.tunereach.app",

  String(process.env.FRONTEND_URL || "").trim(),
].filter(Boolean);

app.use(
  cors({
    origin: [
      "http://localhost:3000",
      "https://tunereach.app",
      "https://www.tunereach.app",
      "https://app.tunereach.app",
    ],
    credentials: true,
  }),
);

app.post(
  "/webhooks/stripe",
  express.raw({ type: "application/json" }),
  stripeWebhookHandler
);

// Separate signed reporting-only endpoint; never changes the Stripe webhook.
app.post(
  "/webhooks/clerk-lifecycle",
  express.raw({ type: "application/json", limit: "256kb" }),
  clerkLifecycleWebhookHandler
);

app.post(
  "/webhooks/resend",
  express.raw({ type: "application/json" }),
  resendWebhookHandler
);

app.use(clerkMiddleware());
app.use(express.json({ limit: "1mb" }));

// Publieke route
app.use(health);
app.use("/public/articles", publicMarketing);
app.use("/public/campaign-attribution", campaignAttributionRoutes);
startCampaignAttributionCleanup();

// Clerk bootstrap: authenticatie wordt in de route zelf gecontroleerd
app.use("/auth", authRoutes);

// Playlist claims: Clerk-authenticatie wordt in de route zelf gecontroleerd.
// Een pending claimant heeft nog geen gekoppeld Curator-account.
app.use("/curator-claims", curatorClaims);

// Curator dashboard: authenticatie en eigenaarschap worden
// binnen de route gecontroleerd.
app.use("/curator", curatorDashboard);

app.use("/curator", curatorSubmissions);
app.use("/submissions", requireCurrentArtist, submissions);

// Alle legal-routes vereisen een echte ingelogde artiest
app.use("/legal", requireCurrentArtist);
app.use(legal);

// Spotify-callback moet publiek blijven.
// Alle andere Spotify-accountacties vereisen een ingelogde artiest.
app.use("/auth/spotify", (req, res, next) => {
  if (req.path === "/callback") {
    return next();
  }

  return requireCurrentArtist(req, res, next);
});

app.use(spotifyAuth);

// Alle trackroutes zijn privé
app.use("/tracks", requireCurrentArtist);

// Playlistacties gebruiken de ingelogde artiest
app.use("/playlists", requireCurrentArtist);


app.use(
  "/billing",
  requireCurrentArtist,
  requireLegal("ARTIST", "BILLING_TERMS"),
);

app.use(
  "/pitches",
  requireCurrentArtist,
  requireLegal("ARTIST", "PITCH_CONSENT"),
);

app.use(
  "/intake/track",
  requireCurrentArtist,
  requireLegal("ARTIST", "TERMS"),
  requireLegal("ARTIST", "PRIVACY"),
);

console.log("ROUTES CHECK", {
  health: !!health,
  artists: !!artists,
  tracks: !!tracks,
  curators: !!curators,
  playlists: !!playlists,
  matches: !!matches,
  pitches: !!pitches,
  intake: !!intake,
  dashboard: !!dashboard,
  billing: !!billing,
  matchJobs: !!matchJobs,
  spotifyDebug: !!spotifyDebug,
  ai: !!ai,
});

app.use("/artists/me", requireCurrentArtist);
app.use(artists);
app.use(tracks);
app.use(curators);
app.use(playlists);

app.use("/matches", requireCurrentArtist);
app.use(matches);

app.use("/pitches", pitches);
app.use(intake);
app.use("/billing", billing);
app.use("/tracking", tracking);
app.use("/tracking", clickTracking);

app.use("/dashboard", requireCurrentArtist);
app.use(dashboard);

app.use("/match-jobs", requireCurrentArtist);
app.use(matchJobs);
app.use(spotifyDebug);

app.use(
  "/ai",
  requireCurrentArtist,
  requireLegal("ARTIST", "PITCH_CONSENT"),
);
app.use("/ai", ai);

app.use(detection);

app.use("/followups", requireCurrentArtist);
app.use(followups);

app.use("/campaigns", requireCurrentArtist);
app.use("/campaigns", campaigns);

app.use("/admin/mailbox", adminMailboxRouter);
app.use("/admin", adminAgents);


console.log("AUTH ROUTES REGISTERED");


app.get("/admin/cleanup-edm", async (_req, res) => {
  if (process.env.NODE_ENV === "production") {
    return res.status(403).json({
      error: "DISABLED_IN_PRODUCTION",
    });
  }

  try {
    const duplicates = await prisma.playlist.findMany({
      where: { name: "EDM Bangers" },
      orderBy: { createdAt: "asc" },
    });

    if (duplicates.length <= 1) {
      return res.json({
        ok: true,
        message: "No duplicates found",
        count: duplicates.length,
      });
    }

    const keep = duplicates[0];
    const toDelete = duplicates.slice(1);

    const report: Array<{
      playlistId: string;
      deletedPitches: number;
      deletedMatches: number;
    }> = [];

    for (const playlist of toDelete) {
      const matchesForPlaylist = await prisma.match.findMany({
        where: { playlistId: playlist.id },
        select: { id: true },
      });

      const matchIds = matchesForPlaylist.map((match) => match.id);

      const pitchesDeleted = matchIds.length
        ? await prisma.pitch.deleteMany({
          where: {
            matchId: {
              in: matchIds,
            },
          },
        })
        : { count: 0 };

      const matchesDeleted = await prisma.match.deleteMany({
        where: { playlistId: playlist.id },
      });

      await prisma.playlist.delete({
        where: { id: playlist.id },
      });

      report.push({
        playlistId: playlist.id,
        deletedPitches: pitchesDeleted.count,
        deletedMatches: matchesDeleted.count,
      });
    }

    return res.json({
      ok: true,
      kept: { id: keep.id, name: keep.name },
      deletedPlaylists: report,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return res.status(500).json({
      error: "CLEANUP_EDM_FAILED",
      message,
    });
  }
});

app.use("/api", (_req, res) => {
  return res.status(404).json({
    error: "API_ROUTE_NOT_FOUND",
  });
});

app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    const message = err instanceof Error ? err.message : "INTERNAL_SERVER_ERROR";
    console.error("EXPRESS_ERROR", err);

    if (res.headersSent) {
      return;
    }

    return res.status(500).json({
      error: "INTERNAL_SERVER_ERROR",
      message,
    });
  }
);

const port = Number(process.env.PORT || 3100);

logStartupConfig();

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`API listening on http://0.0.0.0:${port}`);
});

server.on("error", (error: Error) => {
  console.error("SERVER LISTEN ERROR", {
    message: error.message,
    stack: error.stack,
  });
  process.exit(1);
});
