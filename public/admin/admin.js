/* Administrator Panel client. Talks to /api/admin/* (auth-gated) + /auth/*. */

const $ = (id) => document.getElementById(id);
const api = async (path, opts = {}) => {
    const res = await fetch(path, {
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
        ...opts,
        body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { ok: res.ok, status: res.status, data };
};

function toast(msg) {
    const el = document.createElement("div");
    el.className = "copy-toast show";
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1800);
}

/* ------------------------------ tabs ------------------------------ */
document.getElementById("admin-tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab-nav-item");
    if (!btn) return;
    document.querySelectorAll(".tab-nav-item").forEach((b) => b.classList.toggle("active", b === btn));
    const tab = btn.dataset.tab;
    document.querySelectorAll(".tab-panel").forEach((p) => { p.hidden = p.dataset.panel !== tab; });
    if (tab === "plugins") loadPlugins();
    if (tab === "users") loadUsers();
    if (tab === "auth") loadAuth();
    if (tab === "system") loadSystem();
});

/* ------------------------------ auth ------------------------------ */
async function checkAuth() {
    const { data } = await api("/auth/me");
    if (data && data.authenticated && data.user?.roles?.includes("admin")) {
        $("login-view").hidden = true;
        $("admin-view").hidden = false;
        $("logout-button").hidden = false;
        loadConfig();
        return true;
    }
    $("login-view").hidden = false;
    $("admin-view").hidden = true;
    $("logout-button").hidden = true;
    return false;
}

$("login-button").addEventListener("click", async () => {
    $("login-error").textContent = "";
    const { ok, data } = await api("/auth/login", { method: "POST", body: { login: $("login-user").value, password: $("login-pass").value } });
    if (ok) { await checkAuth(); } else { $("login-error").textContent = data?.error || "Sign in failed."; }
});

$("register-button").addEventListener("click", async () => {
    $("login-error").textContent = "";
    const { ok, data } = await api("/auth/register", { method: "POST", body: { username: $("login-user").value, password: $("login-pass").value, email: "" } });
    if (ok) { await checkAuth(); } else { $("login-error").textContent = data?.error || "Registration failed."; }
});

$("logout-button").addEventListener("click", async () => { await api("/auth/logout", { method: "POST" }); await checkAuth(); });

/* ------------------------------ config ------------------------------ */
async function loadConfig() {
    const { data } = await api("/api/admin/config");
    if (!data?.ok) return;
    $("config-editor").value = JSON.stringify(data.raw ?? {}, null, 2);
    $("config-path").textContent = data.configPath || "";
    renderConfigErrors(data.validation?.errors || [], data.validation?.valid);
}

function renderConfigErrors(errors, valid) {
    const el = $("config-errors");
    if (!errors.length) { el.innerHTML = `<span class="form-hint">${valid ? "Valid." : ""}</span>`; return; }
    el.innerHTML = `<ul class="error-list">${errors.map((e) => `<li class="error-item">${escapeHtml(e)}</li>`).join("")}</ul>`;
}

$("config-reload").addEventListener("click", loadConfig);
$("config-validate").addEventListener("click", async () => {
    let candidate;
    try { candidate = JSON.parse($("config-editor").value); }
    catch (e) { renderConfigErrors([`Invalid JSON: ${e.message}`], false); return; }
    const { data } = await api("/api/admin/config/validate", { method: "POST", body: { config: candidate } });
    renderConfigErrors(data?.validation?.errors || [], data?.validation?.valid);
});
$("config-save").addEventListener("click", async () => {
    let candidate;
    try { candidate = JSON.parse($("config-editor").value); }
    catch (e) { renderConfigErrors([`Invalid JSON: ${e.message}`], false); return; }
    const { ok, data } = await api("/api/admin/config", { method: "PUT", body: { config: candidate } });
    if (ok) { toast("Saved config.json"); renderConfigErrors([], true); $("config-status").textContent = "Saved. Reload the dashboard to apply."; }
    else { renderConfigErrors(data?.validation?.errors || [data?.error || "Save failed."], false); }
});

/* ------------------------------ plugins ------------------------------ */
async function loadPlugins() {
    const { data } = await api("/api/admin/plugins");
    const list = data?.plugins || [];
    $("plugin-count").textContent = `${list.length} plugins`;
    $("plugins-list").innerHTML = list.map((p) => `
      <article class="list-item">
        <div class="list-item-row">
          <div>
            <div class="list-item-title"><strong>${escapeHtml(p.title || p.name)}</strong> <span class="chip">v${escapeHtml(p.version)}</span> ${p.builtin ? '<span class="badge-pill default">built-in</span>' : '<span class="badge-pill info">installed</span>'} ${p.enabled ? '<span class="badge-pill success">enabled</span>' : '<span class="badge-pill danger">disabled</span>'}</div>
            <div class="list-item-meta">${escapeHtml(p.name)} · ${escapeHtml(p.description || "")}</div>
            ${providesHtml(p.provides)}
            ${p.error ? `<div class="list-item-meta" style="color:var(--danger)">Error: ${escapeHtml(p.error)}</div>` : ""}
          </div>
          <div class="list-item-actions">
            ${p.enabled
              ? `<button class="btn" data-name="${escapeHtml(p.name)}" data-action="disable">Disable</button>`
              : `<button class="btn primary" data-name="${escapeHtml(p.name)}" data-action="enable">Enable</button>`}
          </div>
        </div>
      </article>`).join("");

    $("plugins-list").querySelectorAll("button[data-action]").forEach((b) => b.addEventListener("click", async () => {
        await api(`/api/admin/plugins/${encodeURIComponent(b.dataset.name)}/${b.dataset.action}`, { method: "POST" });
        loadPlugins();
    }));

    const { data: sec } = await api("/api/admin/sections");
    $("plugin-sections").innerHTML = (sec?.sections || []).map((s) => `<section class="sec-panel"><h3 class="sec-panel-title"><blacklink-icon name="${escapeHtml(s.icon || "Puzzle")}" variant="mono" aria-hidden="true"></blacklink-icon> ${escapeHtml(s.title)}</h3><div>${s.html || ""}</div></section>`).join("");
}

function providesHtml(provides = {}) {
    const bits = [];
    for (const [k, v] of Object.entries(provides || {})) {
        const vals = Array.isArray(v) ? v.join(", ") : v;
        bits.push(`<span class="chip">${escapeHtml(k)}: ${escapeHtml(String(vals))}</span>`);
    }
    return bits.length ? `<div class="list-item-tags">${bits.join("")}</div>` : "";
}

/* ------------------------------ users ------------------------------ */
async function loadUsers() {
    const { data } = await api("/api/admin/users");
    const users = data?.users || [];
    $("users-list").innerHTML = users.map((u) => `
      <article class="list-item" data-id="${u.id}">
        <div class="list-item-row">
          <div>
            <div class="list-item-title"><strong>${escapeHtml(u.username)}</strong> ${(u.roles || []).map((r) => `<span class="badge-pill accent">${escapeHtml(r)}</span>`).join(" ")}</div>
            <div class="list-item-meta">${escapeHtml(u.email || "no email")}${u.samlNameId ? ` · SAML ${escapeHtml(u.samlNameId)}` : ""}</div>
          </div>
          <div class="list-item-actions">
            <button class="btn" data-action="role" data-id="${u.id}">Toggle admin</button>
            <button class="btn" data-action="pw" data-id="${u.id}">Reset password</button>
            <button class="btn btn-danger" data-action="del" data-id="${u.id}">Delete</button>
          </div>
        </div>
      </article>`).join("");

    $("users-list").querySelectorAll("button[data-action]").forEach((b) => b.addEventListener("click", async () => {
        const id = b.dataset.id;
        if (b.dataset.action === "del") { await api(`/api/admin/users/${id}`, { method: "DELETE" }); }
        else if (b.dataset.action === "pw") { const pw = prompt("New password:"); if (pw) await api(`/api/admin/users/${id}/password`, { method: "POST", body: { password: pw } }); }
        else if (b.dataset.action === "role") {
            const u = users.find((x) => x.id === id);
            const roles = (u.roles || []).includes("admin") ? (u.roles || []).filter((r) => r !== "admin") : [...(u.roles || []), "admin"];
            await api(`/api/admin/users/${id}`, { method: "PATCH", body: { roles: roles.length ? roles : ["user"] } });
        }
        loadUsers();
    }));
}

$("create-user").addEventListener("click", async () => {
    const roles = $("new-user-roles").value.split(",").map((s) => s.trim()).filter(Boolean);
    await api("/api/admin/users", { method: "POST", body: { username: $("new-user-name").value, email: $("new-user-email").value, password: $("new-user-pass").value, roles } });
    $("new-user-name").value = $("new-user-email").value = $("new-user-pass").value = "";
    loadUsers();
});

/* ------------------------------ auth/saml ------------------------------ */
async function loadAuth() {
    const { data } = await api("/api/admin/auth");
    const a = data?.auth || {};
    const s = a.saml || {};
    $("auth-allow-registration").checked = Boolean(a.allowRegistration);
    $("saml-enabled").checked = Boolean(s.enabled);
    $("saml-idp-sso").value = s.idpSsoUrl || "";
    $("saml-idp-issuer").value = s.idpIssuer || "";
    $("saml-idp-cert").value = s.idpCert === "(configured)" ? "" : (s.idpCert || "");
    $("saml-idp-cert").placeholder = s.idpCert === "(configured)" ? "(configured — leave blank to keep)" : "-----BEGIN CERTIFICATE-----…";
    $("saml-entity").value = s.entityId || "";
    $("saml-acs").value = s.acsUrl || "";
    $("saml-nameid").value = s.nameIdFormat || "urn:oasis:names:tc:SAML:2.0:nameid-format:emailAddress";
    $("saml-role-attr").value = s.roleAttribute || "role";
    $("saml-admin-roles").value = (s.adminRoles || ["admin"]).join(",");
    $("saml-autoprovision").checked = s.autoProvision !== false;

    const base = location.origin;
    $("saml-metadata-url").textContent = `${base}/auth/saml/metadata`;
    $("saml-acs-url").textContent = s.acsUrl || `${base}/auth/saml/acs`;
    $("saml-entity-id").textContent = s.entityId || `${base}/auth/saml/metadata`;
    const samlBtn = $("saml-button");
    if (samlBtn) samlBtn.hidden = !s.enabled;
}

$("save-auth").addEventListener("click", async () => {
    const cert = $("saml-idp-cert").value.trim();
    const body = {
        allowRegistration: $("auth-allow-registration").checked,
        saml: {
            enabled: $("saml-enabled").checked,
            idpSsoUrl: $("saml-idp-sso").value.trim(),
            idpIssuer: $("saml-idp-issuer").value.trim(),
            idpCert: cert || "(configured)",
            entityId: $("saml-entity").value.trim(),
            acsUrl: $("saml-acs").value.trim(),
            nameIdFormat: $("saml-nameid").value.trim(),
            roleAttribute: $("saml-role-attr").value.trim(),
            adminRoles: $("saml-admin-roles").value.split(",").map((s) => s.trim()).filter(Boolean),
            autoProvision: $("saml-autoprovision").checked
        }
    };
    const { ok } = await api("/api/admin/auth", { method: "PUT", body });
    toast(ok ? "Saved auth & SAML" : "Save failed");
    loadAuth();
});

/* ------------------------------ system ------------------------------ */
async function loadSystem() {
    const { data } = await api("/api/admin/system");
    if (!data?.ok) return;
    $("system-info").innerHTML = Object.entries(data).filter(([k]) => k !== "ok").map(([k, v]) =>
        `<div class="overview-card"><span class="overview-label">${escapeHtml(k)}</span><span class="overview-value">${escapeHtml(String(v))}</span></div>`).join("");
}

/* ------------------------------ util ------------------------------ */
function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

checkAuth();
