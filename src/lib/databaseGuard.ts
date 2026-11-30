import "dotenv/config";

export function assertSafeDatabase(): void {
  const raw = process.env.DATABASE_URL;

  if (!raw) {
    throw new Error("DATABASE_GUARD: DATABASE_URL missing.");
  }

  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    throw new Error("DATABASE_GUARD: Invalid database URL.");
  }

  const validProtocol =
    url.protocol === "postgresql:" ||
    url.protocol === "postgres:";

  if (!validProtocol) {
    throw new Error("DATABASE_GUARD: Invalid database protocol.");
  }

  const localDatabase =
    url.hostname === "127.0.0.1" &&
    url.port === "5432" &&
    url.pathname === "/tunereach_dev" &&
    url.username === "tunereach_dev" &&
    url.search === "?schema=public";

  const clerkKey = process.env.CLERK_SECRET_KEY || "";

  const production =
    process.env.RENDER === "true" &&
    process.env.NODE_ENV === "production" &&
    clerkKey.startsWith("sk_live_");

  if (production) {
    const productionHost =
      url.hostname === "dpg-d6pbl175r7bs73fe524g-a" ||
      url.hostname ===
        "dpg-d6pbl175r7bs73fe524g-a.frankfurt-postgres.render.com";

    if (
      !productionHost ||
      url.pathname !== "/playlist_pitch_db"
    ) {
      throw new Error("DATABASE_GUARD: Invalid production database.");
    }

    return;
  }

  if (!localDatabase) {
    throw new Error(
      "DATABASE_GUARD: Development may only use the local tunereach_dev database."
    );
  }

  if (clerkKey.startsWith("sk_live_")) {
    throw new Error(
      "DATABASE_GUARD: Live Clerk credentials are not allowed in development."
    );
  }
}
