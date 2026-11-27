/**
 * Blacklink icon library (https://cdn.blacklink.net/blacklink-icons.js).
 *
 * The library is an ES module that registers the `<blacklink-icon>` custom
 * element and maps icon names ("Calendar", "Bell", … — ~200 names plus
 * aliases, variants color/black/white/mono) to SVG URLs. It is loaded lazily,
 * and every caller works without it: icons are purely decorative, so if the
 * CDN is blocked, offline, or disabled with `settings.cdnIcons: false`, the
 * dashboard renders without glyphs. Screen-reader-only text always remains.
 *
 * We support BOTH rendering styles so the app degrades gracefully:
 *   1. `<blacklink-icon name="…">` (Nova) — used in static markup and via
 *      `createElement("blacklink-icon", …)`.
 *   2. `.bl-icon` spans painted with a CSS `background-image`, which still
 *      show something if the custom element can't be defined. See
 *      `createIcon()` (kept for backward compatibility) and icons.css.
 *
 * The full library API is re-exported once loaded via `getIconsLibrary()`.
 */

export const ICON_MODULE_URL = "https://cdn.blacklink.net/blacklink-icons.js";

/** Icon library version this app was built/tested against (for reference). */
export const KNOWN_ICON_VERSION = "1.2";

let enabled = true;
let loadPromise = null;
let library = null;
const waiting = new Set();

/* ------------------------------------------------------------------ *
 * Per-kind / per-state iconography.
 * Names are keys from the Blacklink library (verified to exist).
 * ------------------------------------------------------------------ */

/** Period-kind icons (see src/schedule/presets.js KINDS). */
import { KIND_INFO } from "../schedule/presets.js";

export const KIND_ICONS = Object.freeze({
    class: "GradCap",
    homeroom: "Home",
    lunch: "ForkAndSpoon",
    break: "Clock",
    advisory: "Messages",
    passing: "Speedometer"
});

/** School-state icons (see schedule-engine STATE_LABELS). */
export const STATE_ICONS = Object.freeze({
    "before-school": "Sun",
    "in-period": "Book",
    "in-lunch": "ForkAndSpoon",
    "in-passing": "Speedometer",
    "after-school": "Exit",
    "no-school": "Snow"
});

/** Choose an icon name for a schedule block. */
export function iconForKind(block) {
    if (!block) {
        return "Book";
    }
    if (block.passing) {
        return KIND_ICONS.passing;
    }
    // Plugin-registered kinds may carry their own icon.
    const kindInfo = KIND_INFO[block.kind];
    return (kindInfo && kindInfo.icon) || KIND_ICONS[block.kind] || KIND_ICONS.class;
}

/** Choose an icon name for a snapshot state key. */
export function iconForState(stateKey) {
    if (stateKey === "after-school") {
        return "Exit";
    }
    return STATE_ICONS[stateKey] || "Bell";
}

function paint(element) {
    const url = library && library.getIcon(element.dataset.icon);
    if (url) {
        element.style.setProperty("--bl-icon", `url("${url}")`);
        element.classList.add("is-loaded");
    }
}

export function configureIcons({ enabled: on = true } = {}) {
    enabled = on !== false;
}

/** The loaded Blacklink library module, or null. */
export function getIconsLibrary() {
    return library;
}

/** Resolve an icon name to a CDN URL (null if unknown / not loaded). */
export function getIcon(name, options) {
    return library && library.getIcon ? library.getIcon(name, options) : null;
}

/** Whether an icon name exists in the loaded library. */
export function hasIcon(name) {
    return Boolean(library && library.hasIcon && library.hasIcon(name));
}

/** All known icon names (empty until the library has loaded). */
export function iconNames() {
    return library && library.iconNames ? library.iconNames : [];
}

/** Fuzzy search icon names (empty until the library has loaded). */
export function searchIcons(query) {
    return library && library.searchIcons ? library.searchIcons(query) : [];
}

/** Load the icon library once; resolves to null if it is unavailable. */
export function loadIcons() {
    if (!enabled) {
        return Promise.resolve(null);
    }
    if (!loadPromise) {
        loadPromise = import(ICON_MODULE_URL)
            .then((module) => {
                library = module;
                // The module self-registers `<blacklink-icon>`; nudge any
                // existing raw elements + painted spans to (re)render.
                if (typeof module.defineIconElement === "function") {
                    module.defineIconElement();
                }
                waiting.forEach(paint);
                waiting.clear();
                return module;
            })
            .catch(() => {
                waiting.clear();
                return null;
            });
    }
    return loadPromise;
}

/**
 * A decorative icon element. Safe to create before the library has loaded;
 * it fills in when the library arrives. `.bl-icon` span painted with a CSS
 * background-image from `getIcon(name)`. Degrades to nothing if the CDN is
 * unavailable; never affects layout. For Nova's `<blacklink-icon>` element,
 * use `createGlyph()` or raw markup.
 */
export function createIcon(name, className = "") {
    const element = document.createElement("span");
    element.className = `bl-icon ${className}`.trim();
    element.dataset.icon = name;
    element.setAttribute("aria-hidden", "true");

    if (enabled) {
        if (library) {
            paint(element);
        } else {
            waiting.add(element);
            loadIcons();
        }
    }
    return element;
}

/** Create a bare Nova `<blacklink-icon>` (no fallback span). */
export function createGlyph(name, { variant = "mono", size, label } = {}) {
    const glyph = document.createElement("blacklink-icon");
    glyph.setAttribute("name", name);
    if (variant) {
        glyph.setAttribute("variant", variant);
    }
    if (size !== undefined) {
        glyph.setAttribute("size", String(size));
    }
    if (label) {
        glyph.setAttribute("label", label);
        glyph.setAttribute("role", "img");
    } else {
        glyph.setAttribute("aria-hidden", "true");
    }
    return glyph;
}
