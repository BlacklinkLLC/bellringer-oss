export function activate(app) {
  app.addWidget({
    id: "today-summary",
    name: "Today at a glance",
    description: "Key facts about today's schedule.",
    icon: "Analytics",
    defaultSize: "third",
    display: true,
    schema: {},
    create() {
      const root = document.createElement("section");
      root.className = "panel widget-today-summary";
      const heading = document.createElement("h3");
      heading.className = "widget-title";
      heading.textContent = "Today at a glance";
      const grid = document.createElement("div");
      grid.className = "overview-grid";
      root.append(heading, grid);

      const cell = (label, value) => {
        const c = document.createElement("div");
        c.className = "overview-card";
        const l = document.createElement("span"); l.className = "overview-label"; l.textContent = label;
        const v = document.createElement("span"); v.className = "overview-value"; v.textContent = value;
        c.append(l, v); return c;
      };

      return {
        element: root,
        update({ daily, upcoming }) {
          const periods = (daily.blocks || []).filter((b) => !b.passing);
          const instructional = periods.reduce((sum, b) => sum + (b.end - b.start), 0);
          const lunch = (daily.blocks || []).find((b) => b.kind === "lunch");
          const fmt = (m) => `${Math.floor(m / 60)}h ${m % 60}m`;
          const lunchTime = lunch ? `${String(Math.floor(lunch.start/60)).padStart(2,"0")}:${String(lunch.start%60).padStart(2,"0")}` : "—";
          grid.replaceChildren(
            cell("Schedule", daily.noSchool ? "No school" : (daily.scheduleName || daily.scheduleKey || "Regular")),
            cell("Periods", daily.noSchool ? "0" : String(periods.length)),
            cell("Instructional", daily.noSchool ? "0h 0m" : fmt(instructional)),
            cell("Lunch", daily.noSchool ? "—" : lunchTime),
            cell("Next school day", upcoming ? upcoming.dateKey : "—")
          );
        }
      };
    }
  });
}
export default activate;
