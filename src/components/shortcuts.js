/**
 * Keyboard shortcuts help overlay. `?` toggles. Esc closes.
 */

import { createElement, clear } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";

const SHORTCUTS = [
    { keys: ["?"], label: "Show / hide this help", icon: "Help" },
    { keys: ["f", "F"], label: "Toggle fullscreen", icon: "Focus" },
    { keys: ["d", "D"], label: "Toggle TV display mode", icon: "Desktop" },
    { keys: ["c", "C"], label: "Open Customize", icon: "Preferences" },
    { keys: ["Esc"], label: "Close overlays / exit display", icon: "X" },
    { keys: ["Tab"], label: "Move focus", icon: "Keyboard" }
];

let overlay = null;

function build() {
    const wrap = createElement("div", "shortcuts-overlay");
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "Keyboard shortcuts");
    wrap.tabIndex = -1;

    const card = createElement("div", "shortcuts-card");
    const heading = createElement("h2", "shortcuts-title");
    heading.append(createIcon("Keyboard"), createElement("span", "", "Keyboard shortcuts"));

    const list = createElement("ul", "shortcuts-list");
    for (const s of SHORTCUTS) {
        const item = createElement("li", "shortcuts-item");
        const keys = createElement("span", "shortcuts-keys");
        s.keys.forEach((k, i) => {
            if (i) keys.append(createElement("span", "shortcuts-or", "or"));
            keys.append(createElement("kbd", "kbd", k));
        });
        const label = createElement("span", "shortcuts-label", s.label);
        const icon = createIcon(s.icon, "shortcuts-icon");
        item.append(icon, label, keys);
        list.append(item);
    }

    const close = createElement("button", "btn btn-primary shortcuts-close", "Close");
    close.type = "button";
    close.appendChild(createIcon("X"));
    close.addEventListener("click", hideShortcuts);

    card.append(heading, list, close);
    wrap.appendChild(card);
    wrap.addEventListener("click", (e) => { if (e.target === wrap) hideShortcuts(); });
    return wrap;
}

export function showShortcuts() {
    if (overlay) return;
    overlay = build();
    document.body.appendChild(overlay);
    overlay.querySelector(".shortcuts-close")?.focus();
}

export function hideShortcuts() {
    if (overlay) { overlay.remove(); overlay = null; }
}

export function toggleShortcuts() { overlay ? hideShortcuts() : showShortcuts(); }
export function shortcutsVisible() { return Boolean(overlay); }

export function initShortcuts() {
    window.addEventListener("keydown", (event) => {
        const tag = (event.target && event.target.tagName) || "";
        if (event.key === "Escape" && overlay) { hideShortcuts(); return; }
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key === "?") { event.preventDefault(); toggleShortcuts(); }
    });
    void clear; // (dom helper available for future use)
}
