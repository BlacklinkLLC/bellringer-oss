export function activate(app) {
  app.addAdminSection({
    id: "admin-note",
    title: "Admin note",
    icon: "Document",
    html: "<p class=\"form-hint\">This section was contributed by the <strong>admin-note</strong> plugin. Plugins can add admin sections, API routes, widgets, themes, schedule kinds and config transforms.</p>"
  });
}
