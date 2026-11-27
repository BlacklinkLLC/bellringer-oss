/**
 * Administrator Panel API (`/api/admin/*`). Every route requires an
 * authenticated user with the admin role. Lets an admin inspect + edit the
 * app's configuration (`config.json` — headless configs!), manage plugins,
 * manage users, and configure self-hosted auth/SAML, all from inside the web
 * page. Writes are validated before persisting; config.json is written
 * atomically (temp file + rename).
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateConfig } from "../src/config/validate.js";
import { requireAdmin, readJsonBody, loadAuthConfig, saveAuthConfig } from "./auth.js";
import { listUsers, createUser, updateUser, deleteUser, sanitizeUser, countUsers } from "./users.js";
import { setPluginEnabled } from "./plugins.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = process.env.BELLRINGER_CONFIG_PATH || path.join(ROOT, "config.json");

function sendJson(res, status, body) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
}

async function readRawConfig() {
    try { return JSON.parse(await fs.readFile(CONFIG_PATH, "utf8")); }
    catch { return null; }
}

async function writeConfigAtomic(config) {
    const tmp = `${CONFIG_PATH}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(config, null, 2));
    await fs.rename(tmp, CONFIG_PATH);
}

/** Strip obviously sensitive fields from auth config for display. */
function safeAuth(auth) {
    const clone = structuredClone(auth);
    if (clone.saml?.idpCert) clone.saml.idpCert = clone.saml.idpCert ? "(configured)" : "";
    return clone;
}

/**
 * @param {object} deps { plugins: PluginSystem }
 */
export function createAdminHandler({ plugins }) {
    return async function handleAdmin(req, res, url) {
        const method = req.method || "GET";
        const p = url.pathname;

        const guard = await requireAdmin(req);
        if (!guard.ok) return sendJson(res, guard.status, { ok: false, error: guard.error });

        /* ------------------------------- config ------------------------------ */
        if (p === "/api/admin/config" && method === "GET") {
            const raw = await readRawConfig();
            const validation = raw ? validateConfig(raw) : { valid: false, errors: ["config.json not found."], config: null };
            return sendJson(res, 200, { ok: true, raw, validation, configPath: CONFIG_PATH });
        }

        if (p === "/api/admin/config/validate" && method === "POST") {
            let body;
            try { body = await readJsonBody(req); } catch { return sendJson(res, 400, { ok: false, error: "Invalid JSON body." }); }
            const candidate = body.config ?? body;
            const validation = validateConfig(candidate);
            // apply plugin transforms to show the effective result
            let effective = validation.config;
            if (validation.valid) { try { effective = await plugins.applyConfigTransforms(validation.config); } catch { /* ignore */ } }
            return sendJson(res, 200, { ok: true, validation, effective });
        }

        if (p === "/api/admin/config" && (method === "PUT" || method === "POST")) {
            let body;
            try { body = await readJsonBody(req); } catch { return sendJson(res, 400, { ok: false, error: "Invalid JSON body." }); }
            const candidate = body.config ?? body;
            const validation = validateConfig(candidate);
            if (!validation.valid) return sendJson(res, 422, { ok: false, error: "Config is invalid; not saved.", validation });
            await writeConfigAtomic(candidate);
            return sendJson(res, 200, { ok: true, saved: true, validation });
        }

        /* ------------------------------ plugins ------------------------------ */
        if (p === "/api/admin/plugins" && method === "GET") {
            return sendJson(res, 200, { ok: true, plugins: plugins.list(), apiVersion: plugins.apiVersion });
        }

        const pluginToggle = /^\/api\/admin\/plugins\/([^/]+)\/(enable|disable)$/.exec(p);
        if (pluginToggle && method === "POST") {
            const name = decodeURIComponent(pluginToggle[1]);
            const enable = pluginToggle[2] === "enable";
            const disabled = await setPluginEnabled(name, enable);
            const record = plugins.setEnabled(name, enable);
            return sendJson(res, 200, { ok: true, name, enabled: enable, record, disabled });
        }

        if (p === "/api/admin/sections" && method === "GET") {
            return sendJson(res, 200, { ok: true, sections: plugins.adminSections });
        }

        /* ------------------------------- users ------------------------------- */
        if (p === "/api/admin/users" && method === "GET") {
            return sendJson(res, 200, { ok: true, users: await listUsers() });
        }

        if (p === "/api/admin/users" && method === "POST") {
            let body;
            try { body = await readJsonBody(req); } catch { return sendJson(res, 400, { ok: false, error: "Invalid JSON body." }); }
            try {
                const user = await createUser(body);
                return sendJson(res, 201, { ok: true, user });
            } catch (error) { return sendJson(res, 400, { ok: false, error: error.message }); }
        }

        const userMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(p);
        if (userMatch && method === "PATCH") {
            let body;
            try { body = await readJsonBody(req); } catch { return sendJson(res, 400, { ok: false, error: "Invalid JSON body." }); }
            try { return sendJson(res, 200, { ok: true, user: await updateUser(decodeURIComponent(userMatch[1]), body) }); }
            catch (error) { return sendJson(res, 400, { ok: false, error: error.message }); }
        }
        if (userMatch && method === "DELETE") {
            // don't let an admin delete the last admin / themselves out of access
            const id = decodeURIComponent(userMatch[1]);
            const self = guard.auth.user.id === id;
            if (self) return sendJson(res, 400, { ok: false, error: "You can't delete your own account." });
            const removed = await deleteUser(id);
            return sendJson(res, 200, { ok: true, removed });
        }

        const pwMatch = /^\/api\/admin\/users\/([^/]+)\/password$/.exec(p);
        if (pwMatch && method === "POST") {
            let body;
            try { body = await readJsonBody(req); } catch { return sendJson(res, 400, { ok: false, error: "Invalid JSON body." }); }
            try { return sendJson(res, 200, { ok: true, user: await updateUser(decodeURIComponent(pwMatch[1]), { password: body.password }) }); }
            catch (error) { return sendJson(res, 400, { ok: false, error: error.message }); }
        }

        /* -------------------------------- auth ------------------------------- */
        if (p === "/api/admin/auth" && method === "GET") {
            const auth = await loadAuthConfig();
            return sendJson(res, 200, { ok: true, auth: safeAuth(auth), userCount: await countUsers() });
        }
        if (p === "/api/admin/auth" && (method === "PUT" || method === "POST")) {
            let body;
            try { body = await readJsonBody(req); } catch { return sendJson(res, 400, { ok: false, error: "Invalid JSON body." }); }
            // idpCert sentinel "(configured)" means "leave unchanged"
            if (body.saml && body.saml.idpCert === "(configured)") {
                const current = await loadAuthConfig();
                body.saml.idpCert = current.saml?.idpCert || "";
            }
            const saved = await saveAuthConfig(body.auth ?? body);
            return sendJson(res, 200, { ok: true, auth: safeAuth(saved) });
        }

        /* -------------------------------- system ----------------------------- */
        if (p === "/api/admin/system" && method === "GET") {
            return sendJson(res, 200, {
                ok: true,
                node: process.version,
                uptimeSec: Math.round(process.uptime()),
                configPath: CONFIG_PATH,
                pluginCount: plugins.plugins.size,
                userCount: await countUsers(),
                samlEnabled: (await loadAuthConfig()).saml?.enabled || false
            });
        }

        return sendJson(res, 404, { ok: false, error: `Unknown admin route ${p}.` });
    };
}
