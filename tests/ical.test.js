import test from "node:test";
import assert from "node:assert/strict";
import { dailyScheduleToIcs, icsStamp } from "../src/schedule/ical.js";
import { buildDailySchedule } from "../src/schedule/schedule-engine.js";

const config = {
    school: { name: "Test School" },
    settings: { timezone: null, defaultSchedule: "regular" },
    schedules: { regular: { periods: [{ name: "Period 1", start: "08:00", end: "09:00", kind: "class" }, { name: "Lunch", start: "12:00", end: "12:30", kind: "lunch" }] } },
    calendar: {}, announcements: []
};

test("icsStamp formats date + minutes", () => {
    assert.equal(icsStamp("2026-09-21", 8 * 60 + 5), "20260921T080500");
    assert.equal(icsStamp("2026-01-02", 0), "20260102T000000");
});

test("dailyScheduleToIcs emits VCALENDAR + VEVENTs, skips passing by default", () => {
    const daily = buildDailySchedule(config, "2026-09-21", 1);
    const ics = dailyScheduleToIcs(daily, { dateKey: "2026-09-21", schoolName: "Test School" });
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.match(ics, /END:VCALENDAR/);
    assert.match(ics, /SUMMARY:Period 1/);
    assert.match(ics, /SUMMARY:Lunch/);
    assert.match(ics, /DTSTART:20260921T080000/);
    assert.match(ics, /DTEND:20260921T090000/);
    // passing blocks synthesized between periods are excluded by default
    assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 2);
    assert.doesNotMatch(ics, /Passing/);
});

test("includePassing adds passing blocks", () => {
    const daily = buildDailySchedule(config, "2026-09-21", 1);
    const ics = dailyScheduleToIcs(daily, { dateKey: "2026-09-21", includePassing: true });
    assert.ok((ics.match(/BEGIN:VEVENT/g) || []).length > 2);
});

test("escapes commas/semicolons in summary", () => {
    const daily = { blocks: [{ name: "A, B; C", start: 480, end: 540, kind: "class" }] };
    const ics = dailyScheduleToIcs(daily, { dateKey: "2026-09-21" });
    assert.match(ics, /SUMMARY:A\\, B\\; C/);
});
