/**
 * Server-side sessions (self-hosted, no DB).
 * Cookie carries an opaque random token; data lives in `data/sessions.json`.
 */

import crypto from "node:crypto";

export const SESSION_COOKIE = "br_session";
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000; // 12h

export function createSessionStore({ persist = null } = {}) {
    const sessions = new Map(); // token -> { userId, createdAt, expiresAt, data }

    async function save() {
        if (persist && typeof persist.write === "function") {
            await persist.write([...sessions.values()].map((s) => ({ token: s.token, ...s.data, userId: s.userId, createdAt: s.createdAt, expiresAt: s.expiresAt })));
        }
    }

    return {
        create(userId, data = {}, ttlMs = DEFAULT_TTL_MS) {
            const token = crypto.randomBytes(32).toString("base64url");
            const session = { token, userId, createdAt: Date.now(), expiresAt: Date.now() + ttlMs, data };
            sessions.set(token, session);
            void save();
            return session;
        },
        get(token) {
            const s = sessions.get(token);
            if (!s) return null;
            if (s.expiresAt < Date.now()) { sessions.delete(token); return null; }
            return s;
        },
        destroy(token) { sessions.delete(token); void save(); },
        destroyForUser(userId) {
            for (const [t, s] of sessions) if (s.userId === userId) sessions.delete(t);
            void save();
        },
        size() { return sessions.size; }
    };
}

export function parseCookies(header) {
    const out = {};
    if (!header) return out;
    for (const part of String(header).split(";")) {
        const i = part.indexOf("=");
        if (i < 0) continue;
        const key = part.slice(0, i).trim();
        const value = part.slice(i + 1).trim();
        if (key) out[key] = decodeURIComponent(value);
    }
    return out;
}

export function sessionCookie(token, { maxAgeMs = DEFAULT_TTL_MS, secure = false } = {}) {
    const parts = [`${SESSION_COOKIE}=${encodeURIComponent(token)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
    if (secure) parts.push("Secure");
    return parts.join("; ");
}

export function clearCookie() {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
