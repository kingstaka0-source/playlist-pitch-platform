import { Router } from "express";
import { prisma } from "../db";
import { createMarketingPublication } from "../services/agents/marketingPublication";

const router = Router();
const publications = createMarketingPublication(prisma);

router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
});

router.get("/", async (req, res) => {
    const raw = req.query.page;
    const page = raw === undefined ? 1 :
        typeof raw === "string" && /^[1-9][0-9]{0,3}$/.test(raw)
            ? Number(raw) : 0;
    if (page < 1 || page > 1000) {
        return res.status(400).json({ error: "INVALID_PAGE" });
    }
    try {
        return res.json({ ok: true, ...await publications.listPublic(page) });
    } catch {
        return res.status(503).json({ error: "ARTICLES_UNAVAILABLE" });
    }
});

router.get("/:slug", async (req, res) => {
    try {
        const article = await publications.getPublic(String(req.params.slug));
        if (!article) return res.status(404).json({ error: "ARTICLE_NOT_FOUND" });
        return res.json({ ok: true, article });
    } catch {
        return res.status(503).json({ error: "ARTICLES_UNAVAILABLE" });
    }
});

export default router;
