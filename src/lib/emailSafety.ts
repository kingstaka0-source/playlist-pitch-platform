export function isReservedExampleEmail(email?: string | null): boolean {
    const normalized = String(email || "").trim().toLowerCase();
    const domain = normalized.split("@").pop()?.replace(/\.$/, "") || "";

    return (
        /(^|\.)example\.(com|org|net)$/.test(domain) ||
        /(^|\.)(invalid|test|example|localhost)$/.test(domain)
    );
}