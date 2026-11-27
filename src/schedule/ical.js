/**
 * iCalendar (RFC 5545) export — generate `.ics` for a day's schedule.
 * No dependencies. Floating local times (school-local, matching the app).
 */

function pad2(n) { return String(n).padStart(2, "0"); }

/** "YYYY-MM-DD" + minutes -> "YYYYMMDDTHHMMSS". */
export function icsStamp(dateKey, minutes) {
    const [y, m, d] = String(dateKey).split("-").map(Number);
    const hh = Math.floor(minutes / 60);
    const mm = minutes % 60;
    return `${y}${pad2(m)}${pad2(d)}T${pad2(hh)}${pad2(mm)}00`;
}

function icsEscape(s) {
    return String(s ?? "")
        .replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

function nowStamp() {
    const d = new Date();
    return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
}

/**
 * Build an .ics calendar from a resolved daily schedule.
 * @param {object} daily output of buildDailySchedule
 * @param {{ dateKey: string, schoolName?: string, timezone?: string, includePassing?: boolean, uidDomain?: string }} opts
 */
export function dailyScheduleToIcs(daily, { dateKey, schoolName = "School", timezone = null, includePassing = false, uidDomain = "bellringer.local" } = {}) {
    const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//BellRinger Open//Schedule//EN",
        "CALSCALE:GREGORIAN",
        `X-WR-CALNAME:${icsEscape(schoolName + " Schedule")}`,
        `X-WR-TIMEZONE:${icsEscape(timezone || "")}`.replace(/X-WR-TIMEZONE:\s*$/, "X-WR-TIMEZONE:UTC"),
        "METHOD:PUBLISH"
    ];

    const stamp = nowStamp();
    const blocks = (daily.blocks || []).filter((b) => includePassing || !b.passing);

    for (const block of blocks) {
        const kind = block.passing ? "Passing" : "";
        lines.push(
            "BEGIN:VEVENT",
            `UID:${icsEscape(`${dateKey}-${block.start}-${block.name}@${uidDomain}`)}`,
            `DTSTAMP:${stamp}`,
            `DTSTART:${icsStamp(dateKey, block.start)}`,
            `DTEND:${icsStamp(dateKey, block.end)}`,
            `SUMMARY:${icsEscape(block.name + (kind ? ` (${kind})` : ""))}`,
            `DESCRIPTION:${icsEscape(`${schoolName} · ${block.kind || "class"}${block.passing ? " · passing" : ""}`)}`,
            "TRANSP:TRANSPARENT",
            "END:VEVENT"
        );
    }

    lines.push("END:VCALENDAR");
    return lines.join("\r\n") + "\r\n";
}

/** Trigger a browser download of an .ics string (DOM environments). */
export function downloadIcs(filename, icsText) {
    if (typeof document === "undefined") return;
    const blob = new Blob([icsText], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename.endsWith(".ics") ? filename : `${filename}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
