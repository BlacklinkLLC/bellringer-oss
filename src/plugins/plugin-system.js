/**
 * BellRinger plugin system (shared, dependency-free).
 *
 * A plugin is a directory (or an installed `bellringer-plugin-*` package)
 * with a `plugin.json` manifest and an entry module. Its `activate(app)`
 * receives a `PluginAPI` (`app`) and can extend virtually every part of
 * BellRinger — widgets, themes, schedule kinds/presets, announcements, API
 * routes, middleware, config transformation, admin sections, commands, and
 * arbitrary lifecycle hooks. Everything is additive and isolated: a plugin
 * that throws is caught and recorded, never blanks the app.
 *
 * The same registry runs on the server (Node) and in the browser; widget
 * contributions are shipped to the browser as ESM modules (see
 * `server/plugins.js` and `src/plugins/client-loader.js`).
 *
 * Manifest (`plugin.json`):
 *   {
 *     "name": "my-plugin",           // kebab-case, unique
 *     "version": "1.0.0",
 *     "title": "My Plugin",
 *     "description": "…",
 *     "main": "index.js",            // server entry exporting activate()
 *     "client": "client.js",         // optional browser entry
 *     "provides": { "widgets": [...], "themes": [...], "scheduleKinds": [...] },
 *     "configSchema": { … },         // per-plugin settings schema
 *     "defaults": { … }
 *   }
 */

export const PLUGIN_API_VERSION = "1.0.0";

function kebab(name) {
    return String(name)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

/** Hook names emitted by the app (`app.emit(name, payload)`). */
export const HOOKS = Object.freeze([
    "plugins:loaded",   // all plugins activated
    "config:transform",  // (config) => config  — async, chained
    "config:loaded",    // (config)
    "schedule:built",   // (daily, config)
    "render",           // (ctx)
    "render:before",
    "render:after",
    "theme:change",
    "widget:registered",
    "api:request",      // (req, res, url) return true if handled
    "admin:section",
    "shutdown"
]);

export class PluginSystem {
    constructor({ logger = console } = {}) {
        this.apiVersion = PLUGIN_API_VERSION;
        this.logger = logger;
        this.plugins = new Map();       // name -> record
        this.hooks = new Map();         // hook -> [{plugin, fn, priority}]
        this.widgets = new Map();       // id -> def
        this.themes = new Map();        // id -> def
        this.scheduleKinds = new Map(); // name -> info
        this.schedulePresets = new Map(); // name -> preset
        this.apiRoutes = [];            // {method, path, handler, plugin}
        this.middlewares = [];          // {fn, plugin}
        this.adminSections = [];        // {id, title, icon, html, plugin}
        this.announcements = [];        // {…, plugin}
        this.configTransforms = [];     // {fn, plugin}
        this.commands = new Map();      // name -> {fn, plugin}
        this._widgetRegisterHook = null; // set by host app (registers into widget registry)
    }

    /* ---------------- plugin lifecycle ---------------- */

    /** Register a plugin and run its activate(). Never throws. */
    async register(manifest, activate, context = {}) {
        const name = kebab(manifest.name || manifest.title || "unnamed");
        const record = {
            name,
            version: String(manifest.version || "0.0.0"),
            title: manifest.title || name,
            description: manifest.description || "",
            manifest,
            enabled: true,
            builtin: Boolean(context.builtin),
            dir: context.dir || null,
            clientUrl: context.clientUrl || null,
            error: null,
            provides: manifest.provides || {}
        };

        // Don't double-register.
        if (this.plugins.has(name)) {
            return this.plugins.get(name);
        }
        this.plugins.set(name, record);

        const app = this._apiFor(name);
        try {
            if (typeof activate === "function") {
                await activate(app, {
                    name,
                    version: PLUGIN_API_VERSION,
                    dir: context.dir || null,
                    logger: this.logger,
                    config: manifest.defaults || {},
                    ...context
                });
            }
        } catch (error) {
            record.error = (error && error.message) || String(error);
            record.enabled = false;
            this.logger?.warn?.(`[plugins] "${name}" failed to activate:`, error);
        }

        await this.emit("plugins:loaded", { plugin: name });
        return record;
    }

    setEnabled(name, enabled) {
        const record = this.plugins.get(kebab(name));
        if (record) {
            record.enabled = Boolean(enabled);
        }
        return record || null;
    }

    list() {
        return [...this.plugins.values()].map((p) => ({
            name: p.name,
            version: p.version,
            title: p.title,
            description: p.description,
            enabled: p.enabled,
            builtin: p.builtin,
            clientUrl: p.clientUrl,
            error: p.error,
            provides: p.provides
        }));
    }

    /* ---------------- hooks ---------------- */

    hook(name, fn, { priority = 0 } = {}) {
        const self = this;
        const currentPlugin = this._currentPlugin || null;
        if (!this.hooks.has(name)) {
            this.hooks.set(name, []);
        }
        this.hooks.get(name).push({ plugin: currentPlugin, fn, priority });
        this.hooks.get(name).sort((a, b) => b.priority - a.priority);
        return () => {
            const list = self.hooks.get(name) || [];
            const i = list.findIndex((h) => h.fn === fn);
            if (i >= 0) {
                list.splice(i, 1);
            }
        };
    }

    async emit(name, payload) {
        const list = (this.hooks.get(name) || []).slice();
        let result = payload;
        for (const h of list) {
            try {
                const r = await h.fn(result);
                if (r !== undefined) {
                    result = r;
                }
            } catch (error) {
                this.logger?.warn?.(`[plugins] hook "${name}" from "${h.plugin}" failed:`, error);
            }
        }
        return result;
    }

    /* ---------------- config transformation ---------------- */

    async applyConfigTransforms(config) {
        let out = config;
        for (const { fn } of this.configTransforms) {
            try {
                const next = await fn(out);
                if (next && typeof next === "object") {
                    out = next;
                }
            } catch (error) {
                this.logger?.warn?.("[plugins] config transform failed:", error);
            }
        }
        return out;
    }

    /* ---------------- public API handed to plugins ---------------- */

    _apiFor(pluginName) {
        const self = this;
        return {
            name: pluginName,
            apiVersion: PLUGIN_API_VERSION,

            // generic hooks
            hook(name, fn, opts) {
                self._currentPlugin = pluginName;
                const off = self.hook(name, fn, opts);
                self._currentPlugin = null;
                return off;
            },
            emit(name, payload) { return self.emit(name, payload); },

            // widgets
            addWidget(def) { return self._addWidget(pluginName, def); },
            removeWidget(id) { return self.widgets.delete(id); },
            /** Merge a patch into an existing widget (or a widget added by another plugin). */
            modifyWidget(id, patch) {
                const existing = self.widgets.get(id);
                if (!existing) return false;
                self.widgets.set(id, { ...existing, ...patch, schema: { ...existing.schema, ...(patch.schema || {}) } });
                return true;
            },
            /** Wrap a widget's update(): original still runs, then `after` runs. */
            decorateWidget(id, after) {
                const existing = self.widgets.get(id);
                if (!existing || typeof existing.create !== "function") return false;
                const origCreate = existing.create;
                existing.create = (config) => {
                    const instance = origCreate(config);
                    const origUpdate = instance.update?.bind(instance);
                    return { ...instance, update(ctx, cfg) { origUpdate?.(ctx, cfg); after?.(ctx, cfg, instance); } };
                };
                return true;
            },

            // theming
            addTheme(theme) { return self._addTheme(pluginName, theme); },

            // scheduling
            addScheduleKind(name, info = {}) { return self._addScheduleKind(pluginName, name, info); },
            addSchedulePreset(name, preset) { return self._addSchedulePreset(pluginName, name, preset); },
            removeScheduleKind(name) { return self.scheduleKinds.delete(name); },
            removeSchedulePreset(name) { return self.schedulePresets.delete(name); },
            /** Modify an existing plugin-contributed schedule preset/kind. */
            modifySchedulePreset(name, patch) { const k = name; const cur = self.schedulePresets.get(k); if (cur) { self.schedulePresets.set(k, { ...cur, ...patch }); return true; } return false; },
            addAnnouncement(announcement) { self.announcements.push({ ...announcement, plugin: pluginName }); return announcement; },
            removeAnnouncement(predicate) { const i = self.announcements.findIndex(predicate); if (i >= 0) self.announcements.splice(i, 1); },

            // config
            extendConfig(fn) { self.configTransforms.push({ fn, plugin: pluginName }); },

            // server
            addApiRoute(method, path, handler) { self.apiRoutes.push({ method: method.toUpperCase(), path, handler, plugin: pluginName }); },
            removeApiRoute(method, path) { const m = method.toUpperCase(); const i = self.apiRoutes.findIndex((r) => r.method === m && r.path === path); if (i >= 0) self.apiRoutes.splice(i, 1); },
            addMiddleware(fn) { self.middlewares.push({ fn, plugin: pluginName }); return () => { const i = self.middlewares.findIndex((m) => m.fn === fn); if (i >= 0) self.middlewares.splice(i, 1); }; },

            // admin
            addAdminSection(section) { self.adminSections.push({ ...section, plugin: pluginName }); },
            removeAdminSection(id) { const i = self.adminSections.findIndex((s) => s.id === id); if (i >= 0) self.adminSections.splice(i, 1); },

            // commands (e.g. keyboard / CLI / admin actions)
            addCommand(name, fn) { self.commands.set(name, { fn, plugin: pluginName }); },
            runCommand(name, ...args) { return self.commands.get(name)?.fn?.(...args); },

            log(...args) { self.logger?.log?.(`[plugin:${pluginName}]`, ...args); },
            warn(...args) { self.logger?.warn?.(`[plugin:${pluginName}]`, ...args); }
        };
    }

    _addWidget(pluginName, def) {
        if (!def || !def.id || !def.name || typeof def.create !== "function") {
            throw new Error("addWidget needs { id, name, create }.");
        }
        const widget = { description: "", display: false, defaultSize: "half", schema: {}, plugin: pluginName, ...def };
        this.widgets.set(widget.id, widget);
        if (this._widgetRegisterHook) {
            try { this._widgetRegisterHook(widget); } catch (e) { this.logger?.warn?.("widget register hook failed", e); }
        }
        return widget.id;
    }

    _addTheme(pluginName, theme) {
        if (!theme || !theme.id) {
            throw new Error("addTheme needs { id, ... }.");
        }
        const t = { ...theme, plugin: pluginName };
        this.themes.set(t.id, t);
        return t.id;
    }

    _addScheduleKind(pluginName, name, info) {
        const key = kebab(name);
        this.scheduleKinds.set(key, { ...info, name: key, plugin: pluginName });
        return key;
    }

    _addSchedulePreset(pluginName, name, preset) {
        const key = kebab(name);
        this.schedulePresets.set(key, { ...preset, plugin: pluginName });
        return key;
    }

    /* Connect to the app's own widget registry. */
    onWidgetRegister(fn) { this._widgetRegisterHook = fn; }

    /* Apply plugin-contributed schedule kinds + presets. */
    flushScheduleContributions({ registerKind, addPreset } = {}) {
        if (registerKind) {
            for (const [name, info] of this.scheduleKinds) {
                registerKind(name, info);
            }
        }
        if (addPreset) {
            for (const [name, preset] of this.schedulePresets) {
                addPreset(name, preset);
            }
        }
    }
}
