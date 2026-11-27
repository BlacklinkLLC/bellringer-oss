# BellRinger plugins

BellRinger Open has a **plugin system** for extending virtually everything —
widgets, themes, schedule kinds, schedule presets, announcements, config
transformation, API routes, middleware, admin sections, and lifecycle hooks.

No build step. ES modules. Dependency-free.

## Layout

```
plugins/
  my-plugin/
    plugin.json     # manifest
    index.js        # server entry: export function activate(app, ctx)
    client.js       # optional browser entry: export function activate(app, ctx)
    ...assets       # served at /plugins/my-plugin/ (added to CSP-safe /plugins mount)
```

**Installable:** drop a folder in `plugins/`, or `npm install bellringer-plugin-…`
(packages named `bellringer-plugin-*`, incl. scoped `@scope/bellringer-plugin-*`).

**Built-in (shipped here):**
- `day-progress` — “Day progress” widget (Nova progress bar)
- `today-summary` — “Today at a glance” stat widget
- `extra-schedule-kinds` — schedule kinds `assembly`, `exam`, `free` (with icons)
- `admin-note` — contributes an Administrator Panel section

## `plugin.json`

```jsonc
{
  "name": "my-plugin",            // kebab-case, unique
  "version": "1.0.0",
  "title": "My Plugin",
  "description": "…",
  "main": "index.js",             // server entry
  "client": "client.js",          // optional browser entry
  "provides": {                    // informational; shown in admin
    "widgets": ["my-widget"],
    "themes": ["my-theme"],
    "scheduleKinds": ["exam"]
  },
  "defaults": { }                  // default per-plugin settings
}
```

## `activate(app, context)`

Server `app` (and browser `app` for `client.js`):

```js
export function activate(app, ctx) {
  // widgets
  app.addWidget({ id, name, description, icon, defaultSize, display, schema, create, update });
  // schema field types: boolean | string | textarea | number | select | color | date

  // theming (nova-friendly)
  app.addTheme({ id: "my-theme", label: "My Theme", dataTheme: "dark", cssUrl: "/plugins/my-plugin/theme.css", vars: { "--amber": "#5cb8ff" } });

  // scheduling
  app.addScheduleKind("exam", { label: "Exam", icon: "Quiz" });
  app.addSchedulePreset("short", { name: "Short day", periods: [/* … */] });
  app.addAnnouncement({ title: "…", message: "…", from: "2026-01-01", until: "2026-01-02" });

  // config transformation (server): (config) => config  — async, chained
  app.extendConfig((config) => ({ ...config, /* … */ }));

  // server-only:
  app.addApiRoute("GET", "/api/my-route", (req, res, url) => { /* res.end(...) */ });
  app.addMiddleware(async (req, res, url) => { /* return true if you handled it */ });
  app.addAdminSection({ id: "x", title: "My Section", icon: "Puzzle", html: "<p>…</p>" });

  // lifecycle hooks
  app.hook("render", (ctx) => {});          // render:before, render:after, theme:change, …
  app.hook("config:transform", (cfg) => cfg);

  // commands
  app.addCommand("my-command", (...args) => {});

  // logging
  app.log("hello"); app.warn("careful");
}
```

### Widget `create()` contract

`create(config)` returns `{ element, update(ctx, config), destroy?() }`. `update`
is called every second with `{ config, time, daily, snapshot, upcoming }`. A
widget that throws is isolated; the rest of the dashboard keeps working. Add it
to a dashboard from **Customize**, or set `provides` + ship `client.js`.

## Lifecycle hooks

`plugins:loaded`, `config:transform`, `config:loaded`, `schedule:built`,
`render`, `render:before`, `render:after`, `theme:change`, `widget:registered`,
`api:request`, `admin:section`, `shutdown`.

## Enable / disable

The **Administrator Panel → Plugins** tab toggles plugins; state persists in
`data/plugins.json`. See `GET /api/admin/plugins`, `POST /api/admin/plugins/:name/enable|disable`.
`GET /api/plugins` returns the live list for the browser.

## Auth

Plugins run with the app's authority. Only load plugins you trust — server
plugins are arbitrary Node code. Client plugins are ESM served from
`/plugins/` under your CSP.
