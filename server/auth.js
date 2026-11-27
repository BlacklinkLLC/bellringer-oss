/**
 * Self-hosted authentication HTTP layer.
 *
 * Local accounts (scrypt passwords, server-side sessions, HttpOnly cookie)
 * + **SAML 2.0 SSO** (see src/auth/saml.js). No external service required;
 * point SAML at any standards-compliant IdP (Okta, Azure AD, Keycloak,
 * Shibboleth, another BellRinger, …). Data lives in `data/`; nothing here is
 * served over HTTP.
 *
 * Routes (mounted at /auth/*):
 *   GET  /auth/me
 *   POST /auth/login            { login, password }
 *   POST /auth/logout
 *   POST /auth/register         { username, email, password }   (first user = admin)
 *   GET  /auth/saml/metadata    SP metadata XML
 *   GET  /auth/saml/login       -> 302 to IdP SSO URL
 *   POST /auth/saml/acs         SAML Assertion Consumer Service
 *   GET  /auth/saml/acs         (some IdPs use Redirect)
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    listUsers, createUser, verifyLogin, findUserBySamlNameId, findUserByLogin, findUserById,
    updateUser, sanitizeUser, hasRole, countUsers
} from "./users.js";
import { createSessionStore, parseCookies, sessionCookie, clearCookie, SESSION_COOKIE } from "../src/auth/session.js";
import { spMetadata, buildAuthnRequest, parseResponse } from "../src/auth/saml.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = process.env.BELLRINGER_DATA_DIR || path.join(ROOT, "data");
const AUTH_FILE = path.join(DATA_DIR, "auth.json");

export const sessions = createSessionStore();

const DEFAULT_AUTH_CONFIG = {
    allowRegistration: false,      // admins create users; or allow self sign-up
    requireAuthForAdmin: true,     // admin panel requires an admin session
    adminRole: "admin",
    sessionTtlMs: 12 * 60 * 60 * 1000,
    saml: {
        enabled: false,
        entityId: "",              // default: <base>/auth/saml/metadata
        acsUrl: "",                // default: <base>/auth/saml/acs
        idpSsoUrl: "",
        idpIssuer: "",
        idpCert: "",               // PEM or base64 X509
        nameIdFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:emailAddress",
        autoProvision: true,       // create a user on first SAML login
        adminRoles: ["admin"],     // SAML role attribute values that grant admin
        roleAttribute: "role",     // which attribute carries roles
        defaultRoles: ["user"],
        organization: null
    }
};

export async function loadAuthConfig() {
    try {
        const saved = JSON.parse(await fs.readFile(AUTH_FILE, "utf8"));
        return deepMerge(structuredClone(DEFAULT_AUTH_CONFIG), saved);
    } catch {
        return structuredClone(DEFAULT_AUTH_CONFIG);
    }
}

export async function saveAuthConfig(patch) {
    const current = await loadAuthConfig();
    const next = deepMerge(current, patch);
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(AUTH_FILE, JSON.stringify(next, null, 2));
    return next;
}

function deepMerge(base, patch) {
    if (!patch || typeof patch !== "object") return base;
    for (const [k, v] of Object.entries(patch)) {
        if (v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k])) {
            base[k] = deepMerge(base[k], v);
        } else base[k] = v;
    }
    return base;
}

/* ------------------------------- helpers -------------------------------- */

function sendJson(res, status, body) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
}

function sendXml(res, status, xml) {
    res.writeHead(status, { "Content-Type": "application/samlmetadata+xml; charset=utf-8", "Cache-Control": "no-store" });
    res.end(xml);
}

function redirect(res, location, headers = {}) {
    res.writeHead(302, { Location: location, ...headers });
    res.end();
}

export async function readBody(req, maxBytes = 1_000_000) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on("data", (c) => { size += c.length; if (size > maxBytes) { reject(new Error("Request body too large")); req.destroy(); } else chunks.push(c); });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

export async function readJsonBody(req) {
    const raw = await readBody(req);
    if (!raw) return {};
    return JSON.parse(raw);
}

function baseUrl(req) {
    const proto = (req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
    const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
    return `${proto}://${host}`;
}

/* ------------------------------ auth state ------------------------------ */

export async function authenticate(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    const session = sessions.get(token);
    if (!session) return null;
    const user = await findUserById(session.userId);
    if (!user) return null;
    return { user: sanitizeUser(user), session };
}

export async function requireAdmin(req) {
    const authConfig = await loadAuthConfig();
    const auth = await authenticate(req);
    if (!auth) return { ok: false, status: 401, error: "Authentication required." };
    if (!hasRole(auth.user, authConfig.adminRole)) return { ok: false, status: 403, error: "Administrator role required." };
    return { ok: true, auth };
}

/* ------------------------------- handler -------------------------------- */

export function createAuthHandler() {
    return async function handleAuth(req, res, url) {
        const method = req.method || "GET";
        const p = url.pathname;

        // --- current user ---
        if (p === "/auth/me" && method === "GET") {
            const auth = await authenticate(req);
            return sendJson(res, 200, { ok: true, authenticated: Boolean(auth), user: auth?.user || null });
        }

        // --- local login ---
        if (p === "/auth/login" && method === "POST") {
            const authConfig = await loadAuthConfig();
            let body;
            try { body = await readJsonBody(req); } catch { return sendJson(res, 400, { ok: false, error: "Invalid JSON body." }); }
            const user = await verifyLogin(body.login ?? body.username ?? body.email, body.password);
            if (!user) return sendJson(res, 401, { ok: false, error: "Invalid username or password." });
            const session = sessions.create(user.id, { method: "password" }, authConfig.sessionTtlMs);
            res.writeHead(200, {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                "Set-Cookie": sessionCookie(session.token, { maxAgeMs: authConfig.sessionTtlMs })
            });
            return res.end(JSON.stringify({ ok: true, user: sanitizeUser(user) }));
        }

        if (p === "/auth/logout" && method === "POST") {
            const cookies = parseCookies(req.headers.cookie);
            if (cookies[SESSION_COOKIE]) sessions.destroy(cookies[SESSION_COOKIE]);
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Set-Cookie": clearCookie() });
            return res.end(JSON.stringify({ ok: true }));
        }

        // --- registration (first user becomes admin; else gated) ---
        if (p === "/auth/register" && method === "POST") {
            const authConfig = await loadAuthConfig();
            const usersCount = await countUsers();
            if (usersCount > 0 && !authConfig.allowRegistration) {
                // allow an authenticated admin to create accounts here too
                const guard = await requireAdmin(req);
                if (!guard.ok) return sendJson(res, 403, { ok: false, error: "Registration is disabled; ask an administrator." });
            }
            let body;
            try { body = await readJsonBody(req); } catch { return sendJson(res, 400, { ok: false, error: "Invalid JSON body." }); }
            try {
                const roles = usersCount === 0 ? [authConfig.adminRole, "user"] : (body.roles || ["user"]);
                const user = await createUser({ username: body.username, email: body.email, password: body.password, roles });
                const session = sessions.create(user.id, { method: "password" }, authConfig.sessionTtlMs);
                const sessionToken = session.token;
                res.writeHead(201, {
                    "Content-Type": "application/json; charset=utf-8",
                    "Set-Cookie": sessionCookie(sessionToken, { maxAgeMs: authConfig.sessionTtlMs })
                });
                return res.end(JSON.stringify({ ok: true, user }));
            } catch (error) {
                return sendJson(res, 400, { ok: false, error: error.message });
            }
        }

        /* ------------------------------- SAML ------------------------------ */
        const authConfig = await loadAuthConfig();
        const saml = authConfig.saml || {};
        const base = baseUrl(req);
        const acsUrl = saml.acsUrl || `${base}/auth/saml/acs`;
        const entityId = saml.entityId || `${base}/auth/saml/metadata`;

        if (p === "/auth/saml/metadata" && method === "GET") {
            const xml = spMetadata({
                entityId, acsUrl, nameIdFormat: saml.nameIdFormat,
                organization: saml.organization, wantAssertionsSigned: true
            });
            return sendXml(res, 200, xml);
        }

        if (p === "/auth/saml/login" && method === "GET") {
            if (!saml.enabled) return sendJson(res, 400, { ok: false, error: "SAML SSO is not enabled." });
            if (!saml.idpSsoUrl) return sendJson(res, 400, { ok: false, error: "SAML idpSsoUrl is not configured." });
            const relay = url.searchParams.get("relayState") || url.searchParams.get("next") || "";
            const { url: redirectTo } = buildAuthnRequest({
                idpSsoUrl: saml.idpSsoUrl, entityId, acsUrl, nameIdFormat: saml.nameIdFormat, relayState: relay
            });
            return redirect(res, redirectTo);
        }

        if (p === "/auth/saml/acs" && (method === "POST" || method === "GET")) {
            if (!saml.enabled) return sendJson(res, 400, { ok: false, error: "SAML SSO is not enabled." });
            try {
                let samlResponse, relayState = "";
                if (method === "POST") {
                    const raw = await readBody(req);
                    const params = new URLSearchParams(raw);
                    samlResponse = params.get("SAMLResponse") || "";
                    relayState = params.get("RelayState") || "";
                } else {
                    samlResponse = url.searchParams.get("SAMLResponse") || "";
                    relayState = url.searchParams.get("RelayState") || "";
                }
                if (!samlResponse) return sendJson(res, 400, { ok: false, error: "Missing SAMLResponse." });

                const assertion = parseResponse(samlResponse, {
                    cert: saml.idpCert || null,
                    idpIssuer: saml.idpIssuer || null,
                    audience: entityId,
                    acsUrl,
                    requireSigned: true
                });

                // Find or provision a user keyed by NameID (email fallback).
                const nameId = assertion.nameId;
                let user = await findUserBySamlNameId(nameId) || await findUserByLogin(nameId);

                const roleAttr = assertion.attributes?.[saml.roleAttribute];
                const samlRoles = [].concat(roleAttr || []).filter(Boolean);
                const adminGranted = samlRoles.some((r) => (saml.adminRoles || []).includes(r));

                if (!user) {
                    if (!saml.autoProvision) return sendJson(res, 403, { ok: false, error: "No account for this SSO identity and auto-provisioning is disabled." });
                    const roles = adminGranted ? [authConfig.adminRole, ...(saml.defaultRoles || ["user"])] : (saml.defaultRoles || ["user"]);
                    user = await createUser({ username: nameId, email: assertion.attributes?.email || (nameId.includes("@") ? nameId : ""), samlNameId: nameId, roles });
                } else {
                    // keep SAML link; upgrade to admin if IdP says so
                    const patch = { samlNameId: nameId };
                    if (adminGranted && !hasRole(user, authConfig.adminRole)) patch.roles = [...new Set([...(user.roles || []), authConfig.adminRole])];
                    await updateUser(user.id, patch);
                    user = { ...user, ...patch };
                }

                const session = sessions.create(user.id, { method: "saml", nameId }, authConfig.sessionTtlMs);
                const safeRelay = relayState.startsWith("/") && !relayState.startsWith("//") ? relayState : "/";
                const cookie = sessionCookie(session.token, { maxAgeMs: authConfig.sessionTtlMs });
                return redirect(res, safeRelay, { "Set-Cookie": cookie });
            } catch (error) {
                return sendJson(res, 401, { ok: false, error: `SAML login failed: ${error.message}` });
            }
        }

        // --- list users (admin) ---
        if (p === "/auth/users" && method === "GET") {
            const guard = await requireAdmin(req);
            if (!guard.ok) return sendJson(res, guard.status, { ok: false, error: guard.error });
            return sendJson(res, 200, { ok: true, users: await listUsers() });
        }

        return sendJson(res, 404, { ok: false, error: `Unknown auth route ${p}.` });
    };
}
