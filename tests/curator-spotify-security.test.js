"use strict";

const assert = require("node:assert/strict");
const Module = require("node:module");
const crypto = require("node:crypto");

const SECRET = "local-test-secret-not-for-production";
const PLAYLIST = "1234567890123456789012";
const OWNER = "spotify-owner-test";
const CLAIMANT = "clerk-claimant-test";

let userId;
let spotifyUserId;
let existingPlaylist;
let currentPlaylist;
let existingVerified;
let transactions;
let writes;
let apiCalls;
let verifiedData;

function reset() {
  userId = CLAIMANT;
  spotifyUserId = OWNER;
  existingPlaylist = null;
  currentPlaylist = null;
  existingVerified = null;
  transactions = 0;
  writes = 0;
  apiCalls = 0;
  verifiedData = null;
}

reset();

const curator = {
  id: "curator-test",
  clerkUserId: CLAIMANT
};

const tx = {
  $queryRaw: async () => [],
  curator: {
    findUnique: async () => null,
    create: async ({ data }) => {
      assert.equal(data.clerkUserId, CLAIMANT);
      assert.equal(data.consent, false);
      assert.equal(data.contactMethod, "INAPP");
      writes++;
      return curator;
    }
  },
  playlist: {
    findUnique: async () => currentPlaylist,
    create: async ({ data }) => {
      assert.equal(data.spotifyPlaylistId, PLAYLIST);
      assert.equal(data.curatorId, curator.id);
      writes++;
      return {
        id: "playlist-test",
        curatorId: curator.id,
        curator,
        claims: []
      };
    }
  },
  playlistClaim: {
    findUnique: async () => null,
    create: async ({ data }) => {
      writes++;
      verifiedData = data;
      return { id: "claim-test", ...data };
    }
  }
};

const prismaMock = {
  playlist: {
    findUnique: async () => existingPlaylist
  },
  playlistClaim: {
    findFirst: async () => existingVerified
  },
  $transaction: async (callback) => {
    transactions++;
    return callback(tx);
  }
};

const axiosMock = {
  isAxiosError: () => false,
  post: async (url) => {
    assert.equal(
      url,
      "https://accounts.spotify.com/api/token"
    );
    apiCalls++;
    return {
      data: { access_token: "mock-token" }
    };
  },
  get: async (url) => {
    apiCalls++;

    if (url === "https://api.spotify.com/v1/me") {
      return { data: { id: spotifyUserId } };
    }

    assert.equal(
      url,
      `https://api.spotify.com/v1/playlists/${PLAYLIST}`
    );

    return {
      data: {
        id: PLAYLIST,
        name: "Test Playlist",
        description: "Test description",
        owner: {
          id: OWNER,
          display_name: "Test Owner"
        },
        images: [],
        external_urls: {
          spotify:
            `https://open.spotify.com/playlist/${PLAYLIST}`
        }
      }
    };
  }
};

const envMock = {
  env: {
    SPOTIFY_CLIENT_ID: "test-client",
    SPOTIFY_CLIENT_SECRET: SECRET,
    SPOTIFY_CURATOR_REDIRECT_URI:
      "http://localhost:3100/curator-claims/spotify/callback",
    FRONTEND_URL: "http://localhost:3000"
  }
};

const originalLoad = Module._load;

let router;

try {
  Module._load = function (request, parent, isMain) {
    if (request === "axios") {
      return { __esModule: true, default: axiosMock };
    }

    if (request === "@clerk/express") {
      return {
        getAuth: () => ({ userId })
      };
    }

    if (parent?.filename?.endsWith("curatorClaims.ts")) {
      if (request === "../db") {
        return { prisma: prismaMock };
      }

      if (request === "../env") {
        return envMock;
      }

      if (request === "../spotifyAppClient") {
        return {
          getSpotifyAppAccessToken: async () => "mock-app-token"
        };
      }
    }

    return originalLoad.apply(this, arguments);
  };

  require("ts-node/register/transpile-only");
  router = require("../src/routes/curatorClaims").default;
} finally {
  Module._load = originalLoad;
}

function route(method, path) {
  const layers = router.stack.filter(
    (item) =>
      item.route?.path === path &&
      item.route.methods[method]
  );

  assert.equal(
    layers.length,
    1,
    `Expected exactly one route: ${method} ${path}`
  );

  return layers[0].route.stack[0].handle;
}

const prepare = route("post", "/prepare");
const callback = route("get", "/spotify/callback");
const legacyCreate = route("post", "/");
const legacyStart = route("post", "/:claimId/spotify/start");

function sign(data) {
  const payload = Buffer.from(
    JSON.stringify(data)
  ).toString("base64url");

  const signature = crypto
    .createHmac("sha256", SECRET)
    .update(payload)
    .digest("base64url");

  return `${payload}.${signature}`;
}

function onboardingState(overrides = {}) {
  return sign({
    purpose: "CURATOR_ONBOARDING",
    playlistId: PLAYLIST,
    claimantClerkUserId: CLAIMANT,
    createdAt: Date.now(),
    ...overrides
  });
}

async function invoke(handler, req = {}) {
  const result = {
    statusCode: 200,
    body: null,
    redirectUrl: null
  };

  const res = {
    status(code) {
      result.statusCode = code;
      return res;
    },
    json(body) {
      result.body = body;
      return res;
    },
    redirect(url) {
      result.statusCode = 302;
      result.redirectUrl = url;
      return res;
    }
  };

  await handler(req, res);
  return result;
}

function callbackRequest(state) {
  return {
    query: {
      code: "mock-code",
      state
    }
  };
}

function noWrites() {
  assert.equal(writes, 0);
}

function noActivity() {
  noWrites();
  assert.equal(transactions, 0);
  assert.equal(apiCalls, 0);
}

async function check(name, fn) {
  reset();
  await fn();
  console.log(`PASS | ${name}`);
}

async function main() {
  assert.equal(router.stack.length, 4);

  await check("Legacy create route disabled", async () => {
    const result = await invoke(legacyCreate);
    assert.equal(result.statusCode, 410);
    assert.equal(
      result.body.error,
      "LEGACY_CURATOR_CLAIM_DISABLED"
    );
    noActivity();
  });

  await check("Legacy start route disabled", async () => {
    const result = await invoke(legacyStart);
    assert.equal(result.statusCode, 410);
    assert.equal(
      result.body.error,
      "LEGACY_CURATOR_CLAIM_DISABLED"
    );
    noActivity();
  });

  await check("Unauthenticated onboarding rejected", async () => {
    userId = null;
    const result = await invoke(prepare);
    assert.equal(result.statusCode, 401);
    noActivity();
  });

  await check("Invalid playlist URL rejected", async () => {
    const result = await invoke(prepare, {
      body: { playlistUrl: "https://example.com/playlist/test" }
    });
    assert.equal(result.statusCode, 400);
    noActivity();
  });

  await check("Missing state rejected", async () => {
    const result = await invoke(callback, {
      query: { code: "mock-code" }
    });
    assert.equal(result.statusCode, 400);
    assert.equal(
      result.body.error,
      "MISSING_CURATOR_SPOTIFY_STATE"
    );
    noActivity();
  });

  const invalidStates = [
    ["Malformed state", () => "invalid-state"],
    ["Tampered signature", () => {
      const [payload, signature] = onboardingState().split(".");
      const changed =
        (signature[0] === "A" ? "B" : "A") +
        signature.slice(1);
      return `${payload}.${changed}`;
    }],
    ["Expired state", () => onboardingState({
      createdAt: Date.now() - 11 * 60 * 1000
    })],
    ["Future state", () => onboardingState({
      createdAt: Date.now() + 60 * 1000
    })],
    ["Wrong state purpose", () => onboardingState({
      purpose: "OTHER"
    })],
    ["Invalid playlist ID", () => onboardingState({
      playlistId: "invalid"
    })],
    ["Missing claimant", () => onboardingState({
      claimantClerkUserId: ""
    })],
    ["Legacy signed state", () => sign({
      claimId: "legacy-claim",
      claimantClerkUserId: CLAIMANT,
      createdAt: Date.now()
    })]
  ];

  for (const [name, makeState] of invalidStates) {
    await check(`${name} rejected`, async () => {
      const result = await invoke(
        callback,
        callbackRequest(makeState())
      );
      assert.equal(result.statusCode, 400);
      assert.equal(
        result.body.error,
        "INVALID_OR_EXPIRED_CURATOR_ONBOARDING_STATE"
      );
      noActivity();
    });
  }

  await check("Wrong Spotify owner rejected", async () => {
    spotifyUserId = "different-owner";
    const result = await invoke(
      callback,
      callbackRequest(onboardingState())
    );
    assert.equal(result.statusCode, 302);
    assert.match(result.redirectUrl, /spotifyVerification=owner-mismatch/);
    assert.equal(transactions, 0);
    noWrites();
  });

  await check("Linked curator account protected", async () => {
    existingPlaylist = {
      id: "existing-playlist",
      curatorId: "other-curator",
      curator: { clerkUserId: "another-clerk-user" },
      claims: []
    };

    const result = await invoke(
      callback,
      callbackRequest(onboardingState())
    );

    assert.equal(result.statusCode, 302);
    assert.match(result.redirectUrl, /spotifyVerification=already-claimed/);
    assert.equal(transactions, 0);
    noWrites();
  });

  await check("Existing verified claim protected", async () => {
    existingPlaylist = {
      id: "existing-playlist",
      curatorId: "other-curator",
      curator: { clerkUserId: null },
      claims: [{
        id: "existing-claim",
        status: "VERIFIED",
        claimantClerkUserId: "another-clerk-user"
      }]
    };

    const result = await invoke(
      callback,
      callbackRequest(onboardingState())
    );

    assert.equal(result.statusCode, 302);
    assert.match(result.redirectUrl, /spotifyVerification=already-claimed/);
    assert.equal(transactions, 0);
    noWrites();
  });

  await check("Concurrent conflicting claim blocked", async () => {
    currentPlaylist = {
      id: "existing-playlist",
      curatorId: "other-curator",
      curator: { clerkUserId: "another-clerk-user" },
      claims: []
    };

    const result = await invoke(
      callback,
      callbackRequest(onboardingState())
    );

    assert.equal(result.statusCode, 302);
    assert.match(result.redirectUrl, /spotifyVerification=already-claimed/);
    assert.equal(transactions, 1);
    noWrites();
  });

  await check("Correct owner completes onboarding", async () => {
    const prepared = await invoke(prepare, {
      body: {
        playlistUrl:
          `https://open.spotify.com/playlist/${PLAYLIST}`
      }
    });

    assert.equal(prepared.statusCode, 200);

    const authorization = new URL(prepared.body.url);

    assert.equal(
      authorization.origin,
      "https://accounts.spotify.com"
    );

    const state = authorization.searchParams.get("state");

    assert.ok(state);
    noWrites();

    const result = await invoke(
      callback,
      callbackRequest(state)
    );

    assert.equal(result.statusCode, 302);
    assert.match(result.redirectUrl, /spotifyVerification=verified/);
    assert.equal(transactions, 1);
    assert.equal(writes, 3);
    assert.equal(verifiedData.status, "VERIFIED");
    assert.equal(verifiedData.verificationMethod, "SPOTIFY");
    assert.equal(verifiedData.claimantClerkUserId, CLAIMANT);
  });

  console.log("\nALL CURATOR SECURITY TESTS PASSED");
}

main().catch((error) => {
  console.error("FAIL | Curator security test", error);
  process.exitCode = 1;
});