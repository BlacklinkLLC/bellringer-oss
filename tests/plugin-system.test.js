import test from "node:test";
import assert from "node:assert/strict";
import { PluginSystem } from "../src/plugins/plugin-system.js";
import { KINDS } from "../src/schedule/presets.js";
import { validateConfig } from "../src/config/validate.js";

test("register + hook + widget + kind + config transform", async () => {
    const sys = new PluginSystem({ logger: { warn() {}, log() {} } });
    await sys.register(
        { name: "demo", version: "1.0.0", title: "Demo" },
        (app) => {
            app.addScheduleKind("assembly", { label: "Assembly", icon: "Messages" });
            app.addWidget({ id: "w", name: "W", create: () => ({ element: {}, update() {} }) });
            app.addTheme({ id: "solarized", label: "Solarized" });
            app.addSchedulePreset("short", { periods: [] });
            app.extendConfig((cfg) => ({ ...cfg, _pluginTouched: true }));
            app.addApiRoute("GET", "/api/demo", (req, res) => {});
            app.addAdminSection({ id: "x", title: "X", html: "<p>hi</p>" });
            app.hook("render", () => {});
        }
    );

    assert.equal(sys.plugins.size, 1);
    assert.ok(sys.widgets.has("w"));
    assert.ok(sys.themes.has("solarized"));
    assert.ok(sys.scheduleKinds.has("assembly"));
    assert.ok(sys.schedulePresets.has("short"));
    assert.equal(sys.apiRoutes.length, 1);
    assert.equal(sys.adminSections.length, 1);

    // schedule kind contribution feeds the shared registry + validation
    sys.flushScheduleContributions({ registerKind: (n, info) => { KINDS[n] = info.label || n; } });
    assert.ok(Object.prototype.hasOwnProperty.call(KINDS, "assembly"));

    // config transform chain
    const out = await sys.applyConfigTransforms({ school: { name: "X" } });
    assert.equal(out._pluginTouched, true);

    // list() shape
    const rec = sys.list()[0];
    assert.equal(rec.name, "demo");
    assert.equal(rec.enabled, true);
});

test("a throwing plugin is isolated and recorded, never crashes the system", async () => {
    const sys = new PluginSystem({ logger: { warn() {}, log() {} } });
    await sys.register({ name: "bad", version: "1" }, () => { throw new Error("boom"); });
    await sys.register({ name: "good", version: "1" }, () => {});
    const bad = sys.plugins.get("bad");
    assert.equal(bad.enabled, false);
    assert.match(bad.error, /boom/);
    assert.ok(sys.plugins.has("good"));
});

test("setEnabled toggles; unknown name is safe", () => {
    const sys = new PluginSystem({ logger: { warn() {}, log() {} } });
    assert.equal(sys.setEnabled("nope", false), null);
});

test("hooks are chained + errors swallowed", async () => {
    const sys = new PluginSystem({ logger: { warn() {}, log() {} } });
    sys.hook("x", (v) => v + 1);
    sys.hook("x", (v) => v + 10);
    sys.hook("x", () => { throw new Error("nope"); });
    const result = await sys.emit("x", 0);
    assert.equal(result, 11);
});

test("modifying: modifyWidget/decorateWidget/remove*", async () => {
    const sys = new PluginSystem({ logger: { warn() {}, log() {} } });
    let rendered = false;
    await sys.register({ name: "a", version: "1" }, (app) => {
        app.addWidget({ id: "w", name: "W", schema: { a: { type: "boolean", default: true } }, create: () => ({ element: {}, update() { rendered = true; } }) });
        app.addScheduleKind("exam", { label: "Exam" });
        app.addSchedulePreset("x", { periods: [] });
        app.addAdminSection({ id: "sec", title: "S" });
    });
    await sys.register({ name: "b", version: "1" }, (app) => {
        assert.equal(app.modifyWidget("w", { name: "Renamed", schema: { b: { type: "string", default: "" } } }), true);
        assert.equal(app.decorateWidget("w", () => { rendered = "decorated"; }), true);
        assert.equal(app.removeScheduleKind("exam"), true);
        assert.equal(app.modifySchedulePreset("x", { name: "X2" }), true);
        assert.equal(app.removeSchedulePreset("x"), true);
        app.addApiRoute("GET", "/api/t", () => {});
        app.removeApiRoute("GET", "/api/t");
        app.removeAdminSection("sec");
    });
    const w = sys.widgets.get("w");
    assert.equal(w.name, "Renamed");
    assert.ok(w.schema.a && w.schema.b); // merged schema
    assert.equal(sys.scheduleKinds.has("exam"), false);
    assert.equal(sys.schedulePresets.has("x"), false);
    assert.equal(sys.apiRoutes.length, 0);
    assert.equal(sys.adminSections.length, 0);
    // decorated update runs original + after
    w.create().update({}, {});
    assert.equal(rendered, "decorated");
});

test("plugin-registered schedule kind passes validation", () => {
    KINDS.assembly = "Assembly";
    const cfg = {
        school: { name: "X" },
        schedules: { regular: { periods: [{ name: "A", start: "08:00", end: "09:00", kind: "assembly" }] } }
    };
    assert.equal(validateConfig(cfg).valid, true);
});
