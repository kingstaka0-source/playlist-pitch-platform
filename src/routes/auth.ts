import { Router } from "express";
import { getAuth } from "@clerk/express";
import { createClerkClient } from "@clerk/backend";
import { prisma } from "../db";

const router = Router();

const clerkClient = createClerkClient({
  secretKey: process.env.CLERK_SECRET_KEY,
});

router.post("/bootstrap", async (req, res) => {
  try {
    const { userId } = getAuth(req);

    if (!userId) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
      });
    }

    const existingArtist = await prisma.artist.findUnique({
      where: { clerkUserId: userId },
    });

    if (existingArtist) {
      return res.json({
        artist: { id: existingArtist.id },
        created: false,
      });
    }

    const clerkUser = await clerkClient.users.getUser(userId);

    const primaryEmail = clerkUser.emailAddresses.find(
      (item) => item.id === clerkUser.primaryEmailAddressId,
    );

    if (
      !primaryEmail ||
      primaryEmail.verification?.status !== "verified"
    ) {
      return res.status(403).json({
        error: "VERIFIED_EMAIL_REQUIRED",
      });
    }

    const email = primaryEmail.emailAddress.trim();

    const displayName =
      [clerkUser.firstName, clerkUser.lastName]
        .filter(Boolean)
        .join(" ") ||
      email.split("@")[0] ||
      "Artist";

    const existingArtists = await prisma.artist.findMany({
      where: {
        email: {
          equals: email,
          mode: "insensitive",
        },
      },
      take: 2,
    });

    if (existingArtists.length > 1) {
      return res.status(409).json({
        error: "ARTIST_ACCOUNT_CONFLICT",
        message: "Please contact TuneReach support.",
      });
    }

    const existingArtistByEmail = existingArtists[0];

    if (existingArtistByEmail) {
      if (existingArtistByEmail.clerkUserId === userId) {
        return res.json({
          artist: { id: existingArtistByEmail.id },
          created: false,
        });
      }

      if (existingArtistByEmail.clerkUserId !== null) {
        return res.status(409).json({
          error: "ARTIST_ACCOUNT_CONFLICT",
          message: "Please contact TuneReach support.",
        });
      }

      const linked = await prisma.artist.updateMany({
        where: {
          id: existingArtistByEmail.id,
          clerkUserId: null,
        },
        data: {
          clerkUserId: userId,
        },
      });

      if (linked.count !== 1) {
        return res.status(409).json({
          error: "ARTIST_ACCOUNT_CONFLICT",
          message: "Please contact TuneReach support.",
        });
      }

      const artist = await prisma.artist.findUniqueOrThrow({
        where: { id: existingArtistByEmail.id },
      });

      return res.json({
        artist: { id: artist.id },
        created: false,
        relinked: true,
      });
    }

    const artist = await prisma.artist.create({
      data: {
        clerkUserId: userId,
        name: displayName,
        email,
        plan: "FREE",
        subscriptionStatus: "NONE",
      },
    });

    return res.status(201).json({
      artist: { id: artist.id },
      created: true,
      relinked: false,
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2002"
    ) {
      return res.status(409).json({
        error: "ARTIST_ACCOUNT_CONFLICT",
        message: "Please retry or contact TuneReach support.",
      });
    }

    console.error("AUTH BOOTSTRAP ERROR", error);

    return res.status(500).json({
      error: "Could not create TuneReach artist profile",
    });
  }
});

export default router;
