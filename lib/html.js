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

const crest = (size) => html`<img src="/static/crest.svg" alt="" width="${size}" height="${size}">`;

export function layout({ title, user, body, wide = false, nav = true, scripts = [], bare = false }) {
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
<body class="${bare ? 'bare' : ''}">
<div class="official">
  <div class="official-in">
    ${crest(14)}<span>An official service of the Alternet</span>
    <details><summary>How to tell</summary>
      <div class="official-more">
        <p><strong>Check the address.</strong> The real AlterEgo is only at <code>alterego.silos.alternet.sh</code>.</p>
        <p><strong>Signing in is free.</strong> It never asks for a transaction, a payment or your seed phrase.</p>
      </div>
    </details>
  </div>
</div>
<header class="top">
  <div class="top-in">
    <a class="brand" href="/">${crest(30)}<span>AlterEgo</span></a>
    ${nav
      ? html`<nav aria-label="Main">
      <a href="${user?.member ? '/me' : user ? '/' : '/login?next=/me'}">Your card</a>
      <a href="/#services">Services</a>
      ${user?.member ? '' : html`<a href="/apply">Apply</a>`}
      <a href="/#help">Help</a>
      <a href="/developers">For developers</a>
      ${user?.office ? html`<a href="/office">Office</a>` : ''}
      ${signedIn
        ? html`<button class="link" data-action="signout">Log out</button>`
        : html`<a class="btn" href="/login">Log in</a>`}
    </nav>`
      : ''}
  </div>
</header>
${bare ? body : html`<main class="${wide ? 'wide' : ''}">
${body}
</main>`}
<footer class="foot">
  <div class="foot-in">
    <div><span class="foot-name">AlterEgo</span><span>Run by the Identity Office of the Alternet</span></div>
    <nav aria-label="Footer"><a href="/registry">Public registry</a><a href="/developers">For developers</a><a href="/privacy">Privacy</a></nav>
  </div>
  <p class="msg" data-msg role="status" aria-live="polite"></p>
</footer>
</body>
</html>`;
}

export function fmtDate(unixOrDate) {
  const d = typeof unixOrDate === 'number' ? new Date(unixOrDate * 1000) : new Date(unixOrDate);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
