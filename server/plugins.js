/**
 * Server-side plugin loader (Node).
 *
 * Scans a `plugins/` directory. Each plugin is a folder containing
 * `plugin.json` + an entry module (default `index.js`) exporting
 * `activate(app, context)`. Also picks up installed packages named
 * `bellringer-plugin-*` in `node_modules`. A folder-level `index.js` +
 * `plugin.json` is the dependency-free default; installable means "drop it in
 * `plugins/` or `npm install bellringer-plugin-…`".
 *
 * Per-plugin `enabled` state is persisted in `data/plugins.json` (self-hosted,
 * no DB) so the Administrator Panel can toggle plugins.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { registerKind } from "../src/schedule/presets.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PLUGINS_DIR = process.env.BELLRINGER_PLUGINS_DIR || path.join(ROOT, "plugins");
const DATA_DIR = process.env.BELLRINGER_DATA_DIR || path.join(ROOT, "data");
const STATE_FILE = path.join(DATA_DIR, "plugins.json");

async function readJson(file, fallback) {
    try {
        return JSON.parse(await fsp.readFile(file, "utf8"));
    } catch {
        return fallback;
    }
}

async function writeJson(file, value) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, JSON.stringify(value, null, 2));
}

function listPluginDirs() {
    const dirs = [];

    // Folder plugins in plugins/.
    try {
        for (const entry of fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
            const dir = path.join(PLUGINS_DIR, entry.name);
            if (fs.existsSync(path.join(dir, "plugin.json"))) {
                dirs.push({ dir, name: entry.name, builtin: true });
            }
        }
    } catch { /* no plugins dir */ }

    // Installed npm packages: bellringer-plugin-*.
    try {
        const nm = path.join(ROOT, "node_modules");
        for (const entry of fs.readdirSync(nm, { withFileTypes: true })) {
            if (entry.name.startsWith("bellringer-plugin-")) {
                const dir = path.join(nm, entry.name);
                if (fs.existsSync(path.join(dir, "plugin.json"))) {
                    dirs.push({ dir, name: entry.name, builtin: false });
                }
            }
            // scoped packages @scope/bellringer-plugin-*
            if (entry.name.startsWith("@") && entry.isDirectory()) {
                const scopeDir = path.join(nm, entry.name);
                for (const inner of fs.readdirSync(scopeDir, { withFileTypes: true })) {
                    if (inner.name.startsWith("bellringer-plugin-")) {
                        const dir = path.join(scopeDir, inner.name);
                        if (fs.existsSync(path.join(dir, "plugin.json"))) {
                            dirs.push({ dir, name: `${entry.name}/${inner.name}`, builtin: false });
                        }
                    }
                }
            }
        }
    } catch { /* no node_modules */ }

    return dirs;
}

/**
 * Load + activate all plugins into a PluginSystem.
 * @param {import("../src/plugins/plugin-system.js").PluginSystem} system
 */
export async function loadServerPlugins(system, { logger = console } = {}) {
    const state = await readJson(STATE_FILE, { disabled: [] });
    const disabled = new Set(state.disabled || []);

    for (const { dir, name, builtin } of listPluginDirs()) {
        let manifest;
        try {
            manifest = JSON.parse(await fsp.readFile(path.join(dir, "plugin.json"), "utf8"));
        } catch (error) {
            logger.warn(`[plugins] skipping ${name}: bad plugin.json (${error.message})`);
            continue;
        }

        const pluginName = manifest.name || name;
        const main = manifest.main || "index.js";
        const entryPath = path.join(dir, main);
        let activate = null;

        if (fs.existsSync(entryPath)) {
            try {
                const mod = await import(pathToFileURL(entryPath).href + `?t=${Date.now()}`);
                activate = mod.activate || mod.default?.activate || mod.default || null;
            } catch (error) {
                logger.warn(`[plugins] failed to import ${pluginName}:`, error);
            }
        }

        const clientUrl = manifest.client
            ? `/plugins/${name}/${manifest.client}`
            : (fs.existsSync(path.join(dir, "client.js")) ? `/plugins/${name}/client.js` : null);

        await system.register(manifest, activate, {
            dir,
            builtin,
            clientUrl,
            logger,
            // For folder plugins the URL namespace is the folder name.
            publicUrl: `/plugins/${name}/`
        });

        if (disabled.has(pluginName) || disabled.has(name)) {
            system.setEnabled(pluginName, false);
        }
    }

    // Merge plugin schedule contributions into the shared registry.
    system.flushScheduleContributions({
        registerKind,
        addPreset: () => { /* presets applied per-request via system; see app.js */ }
    });

    await system.emit("plugins:loaded", { count: system.plugins.size });
    return system;
}

/** Persist which plugins are disabled. */
export async function setPluginEnabled(name, enabled) {
    const state = await readJson(STATE_FILE, { disabled: [] });
    const disabled = new Set(state.disabled || []);
    if (enabled) {
        disabled.delete(name);
    } else {
        disabled.add(name);
    }
    await writeJson(STATE_FILE, { disabled: [...disabled] });
    return [...disabled];
}

export async function isPluginDisabled(name) {
    const state = await readJson(STATE_FILE, { disabled: [] });
    return (state.disabled || []).includes(name);
}
