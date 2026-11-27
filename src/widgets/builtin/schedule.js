/**
 * Today's schedule list — redesigned.
 *
 * Every block (incl. synthesized passing time), active block marked, explicit
 * "Now" chip, per-kind icons, live **search/filter**, hide-passing/past,
 * **copy as text**, and **iCal (.ics) export**. Not color-alone.
 */

import { createElement, setText, clear } from "../../utils/dom.js";
import { formatTimeRange } from "../../utils/format.js";
import { kindLabel } from "../../schedule/presets.js";
import { createIcon, iconForKind } from "../../utils/icons.js";
import { dailyScheduleToIcs, downloadIcs } from "../../schedule/ical.js";
import { makePanel, setHeading } from "./helpers.js";

function message(list, text) { list.appendChild(createElement("li", "schedule-message", text)); }

function plainTextSchedule(daily, nowMinutes) {
    const lines = [daily.scheduleName || "Schedule", ""];
    for (const b of daily.blocks || []) {
        if (b.passing) continue;
        const now = nowMinutes >= b.start && nowMinutes < b.end ? " ◀ now" : "";
        lines.push(`${formatTimeRange(b.start, b.end)}  ${b.name} (${kindLabel(b)})${now}`);
    }
    return lines.join("\n");
}

export default {
    id: "schedule",
    name: "Today's schedule",
    description: "Every period today, highlighted, searchable, exportable to calendar.",
    icon: "Calendar",
    defaultSize: "two-thirds",
    schema: {
        hidePassing: { type: "boolean", label: "Hide passing time", default: false },
        hidePast: { type: "boolean", label: "Hide periods that already ended", default: false },
        showToolbar: { type: "boolean", label: "Show search + export toolbar", default: true }
    },

    create() {
        const { root, heading } = makePanel("schedule-panel", "Today's Schedule", "Calendar");

        // toolbar
        const toolbar = createElement("div", "schedule-toolbar");
        const search = createElement("input", "schedule-search");
        search.type = "search";
        search.placeholder = "Filter periods…";
        search.setAttribute("aria-label", "Filter periods");
        const searchWrap = createElement("div", "schedule-search-wrap");
        const searchIcon = createIcon("Search", "schedule-search-icon");
        searchWrap.append(searchIcon, search);

        const copyBtn = createElement("button", "btn btn-subtle schedule-action");
        copyBtn.type = "button"; copyBtn.title = "Copy schedule"; copyBtn.setAttribute("aria-label", "Copy schedule as text");
        copyBtn.append(createIcon("Copy"), createElement("span", "sr-only", "Copy schedule"));

        const icsBtn = createElement("button", "btn btn-subtle schedule-action");
        icsBtn.type = "button"; icsBtn.title = "Export to calendar (.ics)"; icsBtn.setAttribute("aria-label", "Export schedule to calendar");
        icsBtn.append(createIcon("Calendar"), createElement("span", "sr-only", "Export iCal"));

        const count = createElement("span", "schedule-count");
        toolbar.append(searchWrap, copyBtn, icsBtn, count);

        const list = createElement("ul", "schedule-list");
        root.append(toolbar, list);

        let lastCtx = null;

        function render(ctx, config) {
            const { time, daily } = ctx;
            clear(list);
            setHeading(heading, daily.noSchool ? "Today's Schedule" : daily.scheduleName || "Today's Schedule");
            toolbar.hidden = !config.showToolbar || daily.noSchool || !daily.blocks.length;

            if (daily.noSchool) { message(list, daily.reason || "No school today."); return; }
            if (!daily.blocks.length) { message(list, "No scheduled periods."); return; }

            const now = time.minutesOfDay;
            const activeIndex = daily.blocks.findIndex((block) => now >= block.start && now < block.end);
            const query = search.value.trim().toLowerCase();
            let shown = 0;

            daily.blocks.forEach((block, index) => {
                const past = block.end <= now && index !== activeIndex;
                if ((config.hidePassing && block.passing) || (config.hidePast && past)) return;
                if (query) {
                    const hay = `${block.name} ${kindLabel(block)} ${formatTimeRange(block.start, block.end)}`.toLowerCase();
                    if (!hay.includes(query)) return;
                }

                const row = createElement("li", "period-row");
                if (index === activeIndex) row.classList.add("is-now");
                else if (past) row.classList.add("is-past");
                if (block.passing) row.classList.add("is-passing");

                const nowChip = createElement("span", "now-chip", "Now");
                nowChip.setAttribute("aria-hidden", "true");

                row.append(
                    createElement("span", "period-time", formatTimeRange(block.start, block.end)),
                    createIcon(iconForKind(block), "period-kind-icon"),
                    createElement("strong", "period-name", block.name),
                    createElement("span", "period-kind", kindLabel(block)),
                    nowChip
                );
                list.appendChild(row);
                shown++;
            });

            if (query && !shown) message(list, `No periods match "${search.value.trim()}".`);
            count.textContent = `${shown}/${daily.blocks.length}`;
        }

        search.addEventListener("input", () => { if (lastCtx) render(lastCtx.ctx, lastCtx.config); });

        copyBtn.addEventListener("click", async () => {
            if (!lastCtx) return;
            const text = plainTextSchedule(lastCtx.ctx.daily, lastCtx.ctx.time.minutesOfDay);
            try { await navigator.clipboard.writeText(text); flash(copyBtn, "Copied"); }
            catch { /* clipboard unavailable */ }
        });

        icsBtn.addEventListener("click", () => {
            if (!lastCtx) return;
            const { ctx } = lastCtx;
            const ics = dailyScheduleToIcs(ctx.daily, {
                dateKey: ctx.time.dateKey,
                schoolName: ctx.config.school.name,
                timezone: ctx.config.settings.timezone || undefined
            });
            downloadIcs(`${ctx.config.school.name || "schedule"}-${ctx.time.dateKey}`, ics);
            flash(icsBtn, "Exported");
        });

        return {
            element: root,
            update(ctx, config) { lastCtx = { ctx, config }; render(ctx, config); }
        };
    }
};

function flash(btn, msg) {
    const orig = btn.title;
    btn.classList.add("is-flashed");
    btn.title = msg;
    setTimeout(() => { btn.classList.remove("is-flashed"); btn.title = orig; }, 1200);
}
