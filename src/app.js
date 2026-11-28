/**
 * BellRinger Open — application entry point.
 *
 * This module only orchestrates: load configuration, apply theme/display mode,
 * load plugins, then tick the render loop. All domain logic and rendering live
 * in the schedule, config, component, widget, theme, and utility modules.
 */

import { loadConfig, ConfigError } from "./config/loader.js";
import {
    buildDailySchedule,
    computeState,
    findNextSchoolDay
} from "./schedule/schedule-engine.js";
import { nowInTimeZone, weekdayForDateKey } from "./utils/time.js";
import { showErrorScreen } from "./components/error-screen.js";
import { applyDisplayMode, enableDisplayModeExit } from "./theme/display-mode.js";

import { renderClockComponent } from "./components/clock.js";
import { renderSchoolStatus } from "./components/school-status.js";
import { configureIcons, loadIcons } from "./utils/icons.js";
import { registerBuiltinWidgets } from "./widgets/builtin/index.js";
import { createController } from "./widgets/controller.js";
import { loadClientPlugins } from "./plugins/client-loader.js";
import { initShortcuts, toggleShortcuts } from "./components/shortcuts.js";

let config = null;
let widgets = null;
let lastDateKey = null;
let lastDaily = null;
let lastUpcoming = null;

function renderHeader() {
    document.title = `BellRinger Open | ${config.school.name}`;
    document.getElementById("school-name").textContent = config.school.name;

    const district = config.school.district;
    const districtNode = document.getElementById("school-district");
    districtNode.hidden = !district;
    districtNode.textContent = district || "";
}

function render() {
    let time = nowInTimeZone(config.settings.timezone);

    // ?date=YYYY-MM-DD previews another day (same time of day) — handy for QA + "what-if".
    const dateOverride = new URLSearchParams(window.location.search).get("date");
    if (dateOverride && /^\d{4}-\d{2}-\d{2}$/.test(dateOverride)) {
        time = { ...time, dateKey: dateOverride, weekday: weekdayForDateKey(dateOverride) };
    }

    if (time.dateKey !== lastDateKey) {
        lastDaily = buildDailySchedule(config, time.dateKey, time.weekday);
        lastUpcoming = findNextSchoolDay(config, time.dateKey);
        lastDateKey = time.dateKey;
    }

    const snapshot = computeState(lastDaily.blocks, time.minutesOfDay);
    const ctx = {
        config,
        time,
        daily: lastDaily,
        snapshot,
        upcoming: snapshot.nextBlock ? null : lastUpcoming
    };

    renderClockComponent(ctx);
    renderSchoolStatus(ctx);
    widgets.tick(ctx);
}

function registerServiceWorker() {
    if (!navigator.serviceWorker) {
        return;
    }
    navigator.serviceWorker.register("/sw.js").catch((error) => {
        console.warn("Service worker registration failed:", error);
    });
}

/** Fullscreen button + `f` shortcut. */
function setupFullscreen() {
    const button = document.getElementById("fullscreen-button");
    if (!button) return;
    const sync = () => button.setAttribute("aria-pressed", String(Boolean(document.fullscreenElement)));
    button.addEventListener("click", toggleFullscreen);
    document.addEventListener("fullscreenchange", sync);
    sync();
}

function toggleFullscreen() {
    try {
        if (document.fullscreenElement) {
            document.exitFullscreen?.();
        } else {
            document.documentElement.requestFullscreen?.();
        }
    } catch { /* fullscreen not permitted */ }
}

/** Keyboard shortcuts for TVs/keyboards. */
function setupKeyboardShortcuts() {
    window.addEventListener("keydown", (event) => {
        const tag = (event.target && event.target.tagName) || "";
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || event.metaKey || event.ctrlKey || event.altKey) return;
        switch (event.key) {
            case "f":
            case "F":
                toggleFullscreen();
                break;
            case "d":
            case "D": {
                const url = new URL(window.location.href);
                if (url.searchParams.get("mode") === "display") url.searchParams.delete("mode");
                else url.searchParams.set("mode", "display");
                window.location.assign(url.pathname + url.search);
                break;
            }
            case "c":
            case "C":
                document.getElementById("customize-button")?.click();
                break;
            default:
                break;
        }
    });
}

async function start() {
    try {
        config = await loadConfig();
    } catch (error) {
        const messages =
            error instanceof ConfigError
                ? error.messages
                : [`${error.message || error}`];
        showErrorScreen({ messages });
        return;
    }

    applyDisplayMode();
    enableDisplayModeExit();
    registerServiceWorker();

    // Decorative icons from the Blacklink icon library; the app works without them.
    configureIcons({ enabled: config.settings.cdnIcons });
    loadIcons();

    registerBuiltinWidgets();
    widgets = createController({
        config,
        container: document.getElementById("widget-grid"),
        openButton: document.getElementById("customize-button")
    });

    // Plugin system: load browser-side plugins (extra widgets, themes, kinds…)
    try {
        await loadClientPlugins();
    } catch (error) {
        console.warn("Client plugins failed to load:", error);
    }

    widgets.start(); // also applies the theme + this device's saved appearance

    renderHeader();
    render();

    setupFullscreen();
    setupKeyboardShortcuts();
    initShortcuts();
    document.getElementById("help-button")?.addEventListener("click", toggleShortcuts);

    setInterval(render, 1000);
}

start();
