// Server-rendered HTML. `html` escapes every interpolated value unless it is
// already a SafeHtml (from another `html` call or `raw`).
class SafeHtml {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}

export const raw = (s) => new SafeHtml(String(s));

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function render(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

export function layout({ title, user, body, wide = false, nav = true, scripts = [] }) {
  const signedIn = Boolean(user);
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title ? `${title} · AlterEgo` : 'AlterEgo'}</title>
<link rel="stylesheet" href="/static/style.css">
<link rel="icon" href="/static/crest.svg" type="image/svg+xml">
${scripts.map((src) => html`<script src="${src}" defer></script>
`)}<script src="/static/app.js" defer></script>
</head>
<body>
<header class="top">
  <div class="top-in">
    <a class="brand" href="/"><img src="/static/crest.svg" alt="" width="28" height="28"><span>AlterEgo</span></a>
    ${nav
      ? html`<nav>
      ${signedIn && user.member ? html`<a href="/me">My card</a>` : ''}
      <a href="/registry">Registry</a>
      <a href="/developers">Developers</a>
      ${user?.office ? html`<a href="/office">Office</a>` : ''}
      ${signedIn
        ? html`<button class="link" data-action="signout">Sign out</button>`
        : html`<a href="/login">Sign in</a>`}
    </nav>`
      : ''}
  </div>
</header>
<main class="${wide ? 'wide' : ''}">
${body}
</main>
<footer class="foot">
  <p>AlterEgo is the Alternet's official identity. Your keys stay with you; the register lives on-chain.</p>
  <p class="msg" data-msg role="status" aria-live="polite"></p>
</footer>
</body>
</html>`;
}

export function fmtDate(unixOrDate) {
  const d = typeof unixOrDate === 'number' ? new Date(unixOrDate * 1000) : new Date(unixOrDate);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
