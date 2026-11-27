/**
 * Theme handling: light / dark / system.
 *
 * Applies a `data-theme` attribute to <html>. The "system" setting resolves
 * against the OS preference and stays in sync when it changes.
 */

const THEMES = ["light", "dark"];

function resolveSystemTheme() {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
}

function applyTheme(theme) {
    const resolved = theme === "system" ? resolveSystemTheme() : theme;
    document.documentElement.dataset.theme = resolved;

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
        const color = resolved === "light" ? "#f6f3ec" : "#0a0a10";
        meta.setAttribute("content", color);
    }
}

let mediaQuery = null;
let mediaListener = null;
let currentSetting = null;

function stopWatchingSystem() {
    if (mediaQuery && mediaListener) {
        mediaQuery.removeEventListener("change", mediaListener);
    }
    mediaQuery = null;
    mediaListener = null;
}

export function resolvedTheme() {
    return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

/**
 * Switch theme at runtime. "system" follows the OS preference and stays in
 * sync when it changes. Fires `bellringer:themechange` so anything derived
 * from the theme (the accent color) can recompute.
 */
export function setTheme(themeSetting) {
    const theme = THEMES.includes(themeSetting) ? themeSetting : "system";
    if (theme === currentSetting) {
        return;
    }
    currentSetting = theme;
    stopWatchingSystem();
    applyTheme(theme);

    if (theme === "system") {
        mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
        mediaListener = () => {
            applyTheme("system");
            window.dispatchEvent(new Event("bellringer:themechange"));
        };
        mediaQuery.addEventListener("change", mediaListener);
    }
    window.dispatchEvent(new Event("bellringer:themechange"));
}

export function initTheme(themeSetting) {
    setTheme(themeSetting);

    // Allows the SPA shell to keep theme matching without a hard reload.
    window.__bellringerThemeCleanup = stopWatchingSystem;
}

/* ------------------------- plugin-contributed themes ------------------------ */

const pluginThemes = new Map();

/**
 * Register a theme contributed by a plugin. `{ id, label, dataTheme?, cssUrl?, vars? }`.
 * - dataTheme: which base ("light"|"dark") accessibility tokens to inherit
 * - cssUrl: stylesheet to inject
 * - vars: { "--amber": "#...", ... } applied to <html> when active
 */
export function registerTheme(theme) {
    if (!theme || !theme.id) throw new Error("registerTheme needs { id }.");
    pluginThemes.set(theme.id, theme);
    if (theme.cssUrl && typeof document !== "undefined") {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = theme.cssUrl;
        link.dataset.themePlugin = theme.id;
        document.head.appendChild(link);
    }
    return theme.id;
}

export function listThemes() {
    return [...pluginThemes.values()];
}

export function applyPluginTheme(id) {
    const theme = pluginThemes.get(id);
    if (!theme || typeof document === "undefined") return false;
    setTheme(theme.dataTheme === "light" ? "light" : "dark");
    const root = document.documentElement;
    root.dataset.pluginTheme = id;
    if (theme.vars) {
        for (const [k, v] of Object.entries(theme.vars)) root.style.setProperty(k, v);
    }
    return true;
}
