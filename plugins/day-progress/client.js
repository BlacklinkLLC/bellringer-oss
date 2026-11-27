/** @param {any} app BellRinger client plugin API */
export function activate(app) {
  app.addWidget({
    id: "day-progress",
    name: "Day progress",
    description: "How far through the school day, plus time left.",
    icon: "Speedometer",
    defaultSize: "half",
    display: true,
    schema: {},
    create() {
      const root = document.createElement("section");
      root.className = "panel widget-day-progress";
      const heading = document.createElement("h3");
      heading.className = "widget-title";
      heading.textContent = "Day progress";
      const bar = document.createElement("div");
      bar.className = "progress-bar";
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-valuemin", "0");
      bar.setAttribute("aria-valuemax", "100");
      bar.setAttribute("aria-valuenow", "0");
      const fill = document.createElement("div");
      fill.className = "progress-fill";
      bar.appendChild(fill);
      const meta = document.createElement("div");
      meta.className = "progress-meta";
      root.append(heading, bar, meta);

      return {
        element: root,
        update({ daily, time, snapshot }) {
          const blocks = (daily.blocks || []).filter((b) => !b.passing);
          const start = daily.blocks.length ? daily.blocks[0].start : null;
          const end = daily.blocks.length ? daily.blocks[daily.blocks.length - 1].end : null;
          let pct = 0, leftMin = 0;
          if (start != null && end != null && end > start) {
            const now = time.minutesOfDay;
            pct = Math.max(0, Math.min(100, ((now - start) / (end - start)) * 100));
            leftMin = Math.max(0, end - now);
          }
          fill.style.width = pct.toFixed(1) + "%";
          bar.setAttribute("aria-valuenow", String(Math.round(pct)));
          meta.textContent = daily.noSchool
            ? "No school today"
            : `${Math.round(pct)}% · ${leftMin} min left · ${blocks.length} periods`;
        }
      };
    }
  });
}
export default activate;
