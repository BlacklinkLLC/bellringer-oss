/**
 * BellRinger Open — HTTP server.
 *
 * Small, dependency-free entry point. Routing is split across the API and
 * static modules in server/ so this file stays focused on wiring.
 */

import http from "node:http";
import os from "node:os";
import { createStaticHandler } from "./server/static.js";
import { createApiHandler } from "./server/api.js";
import { createAuthHandler } from "./server/auth.js";
import { createAdminHandler } from "./server/admin.js";
import { PluginSystem } from "./src/plugins/plugin-system.js";
import { loadServerPlugins } from "./server/plugins.js";

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";

// ---------------------------------------------------------------------------
// Terminal styling (auto-disabled when piped or when NO_COLOR is set)
// ---------------------------------------------------------------------------

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : String(text));

const c = {
    bold: paint("1"),
    dim: paint("2"),
    red: paint("31"),
    green: paint("32"),
    yellow: paint("33"),
    blue: paint("34"),
    magenta: paint("35"),
    cyan: paint("36"),
    gold: paint("1;33"),
};

const stripAnsi = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");

function timestamp() {
    return c.dim(new Date().toTimeString().slice(0, 8));
}

function colorStatus(status) {
    if (status >= 500) return c.red(status);
    if (status >= 400) return c.yellow(status);
    if (status >= 300) return c.cyan(status);
    return c.green(status);
}

function colorMethod(method) {
    const padded = method.padEnd(6);
    if (method === "GET") return c.blue(padded);
    if (method === "POST") return c.green(padded);
    if (method === "PUT" || method === "PATCH") return c.yellow(padded);
    if (method === "DELETE") return c.red(padded);
    return c.magenta(padded);
}

function printBanner() {
    const lines = [
        `${c.gold("🔔 BellRinger Open")} ${c.dim("is running")}`,
        "",
        `${c.bold("Local")}    ${c.cyan(`http://localhost:${PORT}`)}`,
    ];

    for (const addr of networkAddresses()) {
        lines.push(`${c.bold("Network")}  ${c.cyan(`http://${addr}:${PORT}`)}`);
    }

    lines.push("", c.dim("Press Ctrl+C to stop"));

    const width = Math.max(...lines.map((l) => stripAnsi(l).length)) + 4;
    const border = c.dim;
    console.log();
    console.log(border("╭" + "─".repeat(width) + "╮"));
    for (const line of lines) {
        const pad = " ".repeat(width - stripAnsi(line).length - 2);
        console.log(border("│") + " " + line + pad + " " + border("│"));
    }
    console.log(border("╰" + "─".repeat(width) + "╯"));
    console.log();
}

function networkAddresses() {
    if (HOST !== "0.0.0.0" && HOST !== "::") return [];
    const found = [];
    for (const entries of Object.values(os.networkInterfaces())) {
        for (const entry of entries || []) {
            if (entry.family === "IPv4" && !entry.internal) found.push(entry.address);
        }
    }
    return found;
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Plugins + handlers
// ---------------------------------------------------------------------------

const plugins = new PluginSystem({ logger: console });
const serveStatic = createStaticHandler();
let handleApi = createApiHandler({ plugins });
const handleAuth = createAuthHandler();
const handleAdmin = createAdminHandler({ plugins });

async function runMiddleware(req, res, url) {
    for (const { fn } of plugins.middlewares) {
        try {
            const handled = await fn(req, res, url);
            if (handled === true || res.writableEnded) return true;
        } catch (error) {
            console.error("plugin middleware error:", error);
        }
    }
    return false;
}

const server = http.createServer(async (req, res) => {
    const start = process.hrtime.bigint();
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    res.on("finish", () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        console.log(
            `${timestamp()}  ${colorMethod(req.method)} ${colorStatus(res.statusCode)}  ` +
                `${url.pathname}${url.search}  ${c.dim(ms.toFixed(1) + "ms")}`
        );
    });

    // plugin middleware can intercept anything
    if (await runMiddleware(req, res, url)) return;

    // admin panel API (auth-gated inside)
    if (url.pathname.startsWith("/api/admin/")) {
        try {
            await handleAdmin(req, res, url);
        } catch (error) {
            res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ ok: false, error: "Internal server error." }));
            console.error(`${timestamp()}  ${c.red("✖ Admin error:")}`, error);
        }
        return;
    }

    // self-hosted auth + SAML SSO
    if (url.pathname.startsWith("/auth/")) {
        try {
            await handleAuth(req, res, url);
        } catch (error) {
            res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ ok: false, error: "Internal server error." }));
            console.error(`${timestamp()}  ${c.red("✖ Auth error:")}`, error);
        }
        return;
    }

    if (url.pathname === "/healthz" || url.pathname.startsWith("/api/")) {
        try {
            await handleApi(req, res, url);
        } catch (error) {
            res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ ok: false, error: "Internal server error." }));
            console.error(`${timestamp()}  ${c.red("✖ API error:")}`, error);
        }
        return;
    }

    serveStatic(req, res, url);
});

server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
        console.error(`\n${c.red("✖")} Port ${c.bold(PORT)} is already in use. Try ${c.cyan(`PORT=${PORT + 1} node server.js`)}\n`);
    } else {
        console.error(`\n${c.red("✖ Server error:")}`, error, "\n");
    }
    process.exit(1);
});

async function start() {
    try {
        await loadServerPlugins(plugins, { logger: console });
        handleApi = createApiHandler({ plugins });
        console.log(`[plugins] loaded ${plugins.plugins.size} plugin(s)`);
    } catch (error) {
        console.error("[plugins] failed to load:", error);
    }
    server.listen(PORT, HOST, printBanner);
}

start();

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

function shutdown(signal) {
    console.log(`\n${c.dim(`${signal} received —`)} shutting down...`);
    server.close(() => {
        console.log(`${c.green("✔")} Server stopped. Goodbye!\n`);
        process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));