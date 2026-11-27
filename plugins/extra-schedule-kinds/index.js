export function activate(app) {
  app.addScheduleKind("assembly", { label: "Assembly", icon: "Messages" });
  app.addScheduleKind("exam", { label: "Exam", icon: "Quiz" });
  app.addScheduleKind("free", { label: "Free period", icon: "Clock" });
}
