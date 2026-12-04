import "dotenv/config";

export function assertSafeAgentDatabase(): void {
    const raw = process.env.DATABASE_URL;

    if (!raw) {
        throw new Error("AGENT_DATABASE_URL_MISSING");
    }

    const url = new URL(raw);

    if (
        !["postgresql:", "postgres:"].includes(url.protocol) ||
        url.hash
    ) {
        throw new Error("AGENT_DATABASE_URL_INVALID");
    }

    const local =
        url.hostname === "127.0.0.1" &&
        url.port === "5432" &&
        url.pathname === "/tunereach_dev" &&
        url.username === "tunereach_dev" &&
        url.search === "?schema=public";

    const render = process.env.RENDER === "true";
    const production = process.env.NODE_ENV === "production";

    if (!render && !production && local) {
        if ((process.env.CLERK_SECRET_KEY || "").startsWith("sk_live_")) {
            throw new Error("AGENT_LOCAL_LIVE_CLERK_BLOCKED");
        }

        return;
    }

    if (
        !render ||
        !production ||
        process.env.AGENT_TEAM_ENABLED !== "true"
    ) {
        throw new Error("AGENT_PRODUCTION_EXECUTION_DISABLED");
    }

    const productionHost =
        url.hostname === "dpg-d6pbl175r7bs73fe524g-a" ||
        url.hostname ===
            "dpg-d6pbl175r7bs73fe524g-a.frankfurt-postgres.render.com";

    if (
        !productionHost ||
        url.pathname !== "/playlist_pitch_db" ||
        (url.port !== "" && url.port !== "5432")
    ) {
        throw new Error("AGENT_PRODUCTION_DATABASE_BLOCKED");
    }

    const schema = url.searchParams.getAll("schema");

    if (
        schema.length > 1 ||
        (schema.length === 1 && schema[0] !== "public")
    ) {
        throw new Error("AGENT_DATABASE_SCHEMA_BLOCKED");
    }
}