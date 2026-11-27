/**
 * Browser plugin loader.
 *
 * Fetches `/api/plugins`, then dynamically imports each enabled plugin's
 * `clientUrl` ES module and calls its `activate(clientApp, context)`. A
 * plugin that fails to load is logged and skipped; the app keeps working.
 */

import { registerWidget } from "../widgets/registry.js";
import { registerKind } from "../schedule/presets.js";
import { registerTheme } from "../theme/theme.js";

/**
 * @param {object} hooks { onWidgetRegistered, onThemeRegistered, ... }
 * @returns {Promise<Array>} loaded plugin records
 */
export async function loadClientPlugins({ onWidgetRegistered, log = console } = {}) {
    let list = [];
    try {
        const res = await fetch("/api/plugins");
        if (res.ok) {
            const data = await res.json();
            list = data.plugins || [];
        }
    } catch { /* plugins are optional */ }

    const clientApp = {
        apiVersion: "1.0.0",
        addWidget(def) {
            registerWidget(def);
            onWidgetRegistered?.(def);
            return def.id;
        },
        removeWidget() { /* not supported at runtime; manage layout instead */ },
        addTheme(theme) { registerTheme(theme); return theme.id; },
        addScheduleKind(name, info = {}) { return registerKind(name, info); },
        hook() { return () => {}; },
        emit() { return Promise.resolve(); },
        log(...args) { log.log?.(`[plugin]`, ...args); },
        warn(...args) { log.warn?.(`[plugin]`, ...args); }
    };

    const loaded = [];
    for (const plugin of list) {
        if (!plugin.enabled || !plugin.clientUrl) continue;
        try {
            const mod = await import(/* @vite-ignore */ plugin.clientUrl);
            const activate = mod.activate || mod.default;
            if (typeof activate === "function") {
                await activate(clientApp, { name: plugin.name, version: plugin.version });
            }
            loaded.push(plugin);
        } catch (error) {
            log.warn?.(`[plugins] client "${plugin.name}" failed:`, error);
        }
    }
    return loaded;
}
