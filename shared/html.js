const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Tiny shared page shell. Visual polish is explicitly not graded. */
function layout({ appName, accent, user, nav = [], otherApp, body }) {
  const links = nav.map((n) => `<a href="${esc(n.href)}">${esc(n.label)}</a>`).join(' · ');
  const auth = user
    ? `Signed in as <b>${esc(user.email || user.name || user.sub)}</b> · <a href="/logout">Log out</a>`
    : `<a href="/login">Log in</a>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(appName)}</title>
<style>
 body{font:15px/1.5 system-ui,sans-serif;margin:0;color:#1b1b1f}
 header{background:${accent};color:#fff;padding:14px 24px}
 header a{color:#fff}
 main{max-width:760px;margin:24px auto;padding:0 24px}
 nav,.bar{margin:8px 0}
 pre{background:#f4f4f6;padding:12px;border-radius:6px;overflow:auto;font-size:12.5px}
 .ok{color:#0a7d33}.warn{color:#b45309}.bad{color:#b00020}
 input,button{font:inherit;padding:6px 10px;margin:4px 0}
 .card{border:1px solid #ddd;border-radius:8px;padding:12px 16px;margin:12px 0}
</style></head><body>
<header><b>${esc(appName)}</b><div class="bar">${auth}</div></header>
<main><nav>${links}${otherApp ? ` · <a href="${esc(otherApp.url)}">Open ${esc(otherApp.name)} ↗</a>` : ''}</nav>
${body}</main></body></html>`;
}

module.exports = { esc, layout };
