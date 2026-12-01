import { html, layout, fmtDate } from './html.js';
import { STANDINGS, STATES, LEVELS } from './typed.js';
import { pad, short, shortSol } from './requests.js';

const explorerAddr = (cfg, a) => `${cfg.explorerUrl}/address/${a}`;
const explorerTx = (cfg, h) => `${cfg.explorerUrl}/tx/${h}`;

function mrz(m) {
  const fill = (s, len) => (s + '<'.repeat(len)).slice(0, len);
  const line1 = fill(`AE<ALT<${pad(m.id)}<<${(STANDINGS[m.standing] || 'MEMBER').toUpperCase()}`, 36);
  const line2 = fill(`${(LEVELS[m.level] || '').toUpperCase()}<<${(STATES[m.state] || '').toUpperCase()}<<${new Date(m.admittedAt * 1000).toISOString().slice(2, 10).replace(/-/g, '')}`, 36);
  return [line1, line2];
}

export function card(m, { compact = false } = {}) {
  const [l1, l2] = mrz(m);
  return html`<section class="card ${compact ? 'compact' : ''} state-${STATES[m.state]?.toLowerCase()}" aria-label="AlterEgo card">
  <div class="card-head">
    <img src="/static/crest.svg" alt="" width="34" height="34">
    <div><span class="card-kicker">The Alternet</span><span class="card-title">AlterEgo</span></div>
    <span class="card-status">${STATES[m.state]}</span>
  </div>
  <p class="card-no"><span>No.</span> ${pad(m.id)}</p>
  <dl class="card-facts">
    <div><dt>Standing</dt><dd>${STANDINGS[m.standing] || m.standing}</dd></div>
    <div><dt>Assurance</dt><dd>${LEVELS[m.level] || m.level}</dd></div>
    <div><dt>Admitted</dt><dd>${fmtDate(m.admittedAt)}</dd></div>
    <div><dt>Invited by</dt><dd>${m.invitedBy ? `No. ${pad(m.invitedBy)}` : 'The Office'}</dd></div>
  </dl>
  <p class="mrz" aria-hidden="true">${l1}<br>${l2}</p>
</section>`;
}

const signInBox = (text = 'Sign in to see your card.') => html`<section class="panel">
  <p>${text}</p>
  <p><a class="btn" href="/login">Sign in</a></p>
</section>`;

const ICONS = {
  login: 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3',
  verify: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  sign: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  share: 'M20 7H4v12h16zM8 7V5h8v2M4 12h16',
};
const icon = (d) => html`<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"></path></svg>`;

function phone(m) {
  const no = m ? pad(m.id) : '0000';
  const standing = m ? STANDINGS[m.standing] || '' : 'Citizen';
  const state = m ? STATES[m.state] || '' : 'Active';
  return html`<div class="phone" aria-hidden="true"><div class="phone-screen">
  <div class="phone-top"><span>AlterEgo</span></div>
  <div class="mini-card">
    <div class="mini-kicker">The Alternet · AlterEgo</div>
    <div class="mini-no"><span>No.</span> ${no}</div>
    <div class="mini-facts"><div><span>Standing</span>${standing}</div><div><span>State</span>${state}</div></div>
    <div class="mini-mrz">AE&lt;ALT&lt;${no}&lt;&lt;${standing.toUpperCase()}&lt;&lt;&lt;&lt;&lt;&lt;&lt;&lt;</div>
  </div>
  <div class="phone-actions"><div>Log in</div><div>Verify</div><div>Sign</div></div>
  <div class="phone-label">Recent</div>
  <div class="phone-row">Logged in to the Library</div>
  <div class="phone-row">Signed an invitation</div>
</div></div>`;
}

function setupNotice(user, cfg) {
  if (!user || user.member) return '';
  if (user.office && !cfg.registryAddress)
    return html`<section class="notice"><div><p class="kicker">Setting up</p><h2>The register doesn't exist yet</h2><p>You're the initial owner, so you start it. Deploy the registry contract from the Identity Office; the relayer pays the gas and your wallet becomes its owner. Then admit yourself as No. 0001.</p></div><a class="btn" href="/office">Go to the Identity Office</a></section>`;
  if (user.office)
    return html`<section class="notice"><div><p class="kicker">Identity Office</p><h2>You run the Office but aren't a member yet</h2><p>${user.address ? html`The wallet <code>${user.address}</code>` : 'This sign-in'} is in the Identity Office but not in the register. Admit yourself under <em>Admit someone directly</em>, then sign both parts.</p></div><a class="btn" href="/office">Go to the Identity Office</a></section>`;
  if (!cfg.registryAddress)
    return html`<section class="notice"><div><h2>Not open yet</h2><p>The register hasn't been set up yet. Check back soon, or ask whoever invited you.</p></div></section>`;
  return html`<section class="notice"><div><h2>Not in the register yet</h2><p>${user.address ? html`The wallet <code>${user.address}</code>` : 'This sign-in'} does not belong to an AlterEgo member. To join, apply to the Identity Office, or ask a member to invite this wallet.</p></div><p><a class="btn" href="/apply">Apply</a> <button class="btn ghost" data-action="signout">Log out</button></p></section>`;
}

export function home({ user, cfg }) {
  const m = user?.member || null;
  const features = [
    { i: ICONS.login, t: 'Log in', p: 'One log-in for Alternet services. Each service learns only that you are a member, and your standing.', s: 'Available' },
    { i: ICONS.verify, t: 'Verify', p: 'Show your card to prove you are a member. A QR code for checking in person is on the way.', s: 'Card available · QR coming' },
    { i: ICONS.sign, t: 'Sign', p: 'Sign the Founding Agreement and other Alternet documents with your AlterEgo.', s: 'Coming' },
    { i: ICONS.share, t: 'Share details', p: 'Share verified details with a service, one at a time, only when you agree.', s: 'Later' },
  ];
  const services = [
    { k: 'L', n: 'Library', note: 'Readings the community shelves', url: 'https://library.silos.alternet.sh' },
    { k: 'M', n: 'Museum', note: 'Pieces held in the public vault', url: 'https://museum.silos.alternet.sh' },
    { k: 'W', n: 'wyd', note: 'Updates and ideas', url: 'https://wyd.silos.alternet.sh' },
    { k: 'F', n: 'Founder portal', note: 'Founding Agreement and escrow', url: null },
    { k: 'T', n: 'Treasury', note: 'The public purse, in the open', url: null },
    { k: 'B', n: 'Ballot', note: 'One member, one vote', url: null },
  ];
  const faqs = [
    { id: 'invitation', q: 'How do I get AlterEgo?', a: 'Apply at alterego.silos.alternet.sh/apply with an EVM wallet. People in the Identity Office review your application; once you’re approved, you sign your acceptance with that wallet and get your number. If a member invites you instead, just open the link they send you.' },
    { id: 'wallets', q: 'Which wallets can I use?', a: 'Any EVM wallet that can sign messages, such as MetaMask, Rabby or Coinbase Wallet. Once you’re a member you can also link a Solana wallet such as Phantom.' },
    { id: 'passkeys', q: 'Do I need my wallet every time?', a: 'No. Once you’re a member, add a passkey (your face, fingerprint or device PIN) or a username and password from your card. Your wallet is only needed for changes to your entry, such as inviting someone or adding a wallet.' },
    { id: 'see', q: 'What do services learn about me?', a: 'That you are an active member, your standing and your assurance level. Each service sees a different ID for you, so services can’t match you up. They see your member number only if you allow it, and never your wallets.' },
    { id: 'lost', q: 'I lost access to my wallet. What now?', a: 'Ask the Identity Office. They can move your entry to a new wallet you control; your number stays the same. If you still have a passkey or password, you can keep logging in meanwhile.' },
  ];
  const body = html`
<section class="h-hero"><div class="h-in h-hero-in">
  <div class="h-hero-text">
    ${m
      ? html`<h1>Welcome back, No. ${pad(m.id)}</h1>
        <p class="lede">Your AlterEgo is ready. Open your card to manage your wallets, ways to log in and invitations.</p>
        <p class="h-ctas"><a class="btn big" href="/me">Open my card</a></p>`
      : html`<h1>Your trusted identity on the Alternet</h1>
        <p class="lede">Log in to Alternet services, prove you are a member and sign agreements, with the wallet you already use.</p>
        <p class="h-ctas"><a class="btn big" href="/login">Log in</a> <a class="btn big ghost" href="/apply">Apply</a></p>
        <p class="small">Log in with a passkey, a username and password, or an EVM or Solana wallet.</p>`}
  </div>
  <div class="h-hero-art">${phone(m)}</div>
</div></section>

${setupNotice(user, cfg) ? html`<div class="h-in">${setupNotice(user, cfg)}</div>` : ''}

<section class="h-in h-section">
  <h2>What you can do with AlterEgo</h2>
  <div class="h-features">
    ${features.map((f) => html`<div class="h-feature"><span class="h-icon">${icon(f.i)}</span><h3>${f.t}</h3><p>${f.p}</p><span class="h-status">${f.s}</span></div>`)}
  </div>
</section>

<section class="h-in h-section" id="services">
  <h2>Alternet services</h2>
  <p class="small">Log in with AlterEgo is coming to each of these.</p>
  <div class="h-services">
    ${services.map((sv) =>
      sv.url
        ? html`<a class="h-service" href="${sv.url}"><span class="h-mark">${sv.k}</span><strong>${sv.n}</strong><span>${sv.note}</span></a>`
        : html`<div class="h-service soon"><span class="h-mark">${sv.k}</span><strong>${sv.n}</strong><span>${sv.note}</span><span class="h-status">Coming</span></div>`,
    )}
  </div>
</section>

<section class="h-safe"><div class="h-in h-safe-in">
  <div><h2>Stay safe</h2><p>Your wallet is your AlterEgo. Treat every signature like a signature on paper.</p></div>
  <div class="h-safe-grid">
    <div><strong>We never ask for your seed phrase</strong><span>No one from the Alternet will ask for it, by message or on any page.</span></div>
    <div><strong>Check the address</strong><span>Only sign in at alterego.silos.alternet.sh. Logging in sends no transaction and costs nothing.</span></div>
    <div><strong>Read what you sign</strong><span>Every change shows who is signing what. If a request looks wrong, don't sign it.</span></div>
  </div>
</div></section>

<section class="h-in h-section h-faq" id="help">
  <h2>Common questions</h2>
  <div>
    ${faqs.map((f) => html`<details id="${f.id}"><summary>${f.q}</summary><p>${f.a}</p></details>`)}
  </div>
</section>`;
  return layout({ title: null, user, body, bare: true });
}

export function privacyPage({ user }) {
  const body = html`
<section class="panel prose">
  <p class="kicker">Privacy</p>
  <h1 class="h2">What AlterEgo keeps</h1>
  <ul>
    <li><strong>On-chain, public:</strong> your member number, standing, assurance level, state, who invited you, the dates, and the wallets linked to your entry. Anyone can read the registry contract, so anyone can see which wallets belong to the same member.</li>
    <li><strong>On the AlterEgo server, private:</strong> your passkeys' public keys; if you set one, your username, a scrambled (hashed) password and your authenticator secret; your sign-in sessions; changes waiting for signatures; and which apps you have allowed to log you in.</li>
    <li><strong>If you apply, private to the Identity Office:</strong> the name, reasons, links and contact you give, and the Office's vouches and notes. Declined or withdrawn applications are deleted after 90 days; once you're admitted, everything but your name is cleared after 90 days.</li>
    <li><strong>Not kept at all:</strong> documents, and (unless you put them in an application) your name, email address or phone number.</li>
  </ul>
  <h2>What apps learn</h2>
  <p>When you log in to an app with AlterEgo, it learns that you are an active member, your standing and your assurance level, under an ID made only for that app. It learns your member number only if you allow it. It never learns your wallets, passkeys or password.</p>
  <h2>What the Identity Office can do</h2>
  <p>The Office can see the register like anyone else, and approves admissions, suspensions and recoveries. Every one of those is signed and recorded on-chain.</p>
</section>`;
  return layout({ title: 'Privacy', user, body });
}

export function me({ user, cfg, requests, inviter, signIn }) {
  const m = user.member;
  const active = m.state === 1;
  const body = html`
<div class="split">
  ${card(m)}
  <section class="panel">
    <h2>Your card</h2>
    <p>This is your entry in the register. Services that use <em>Log in with AlterEgo</em> can see that you are a member, your standing and your assurance level. They see your number only if you allow it.</p>
    ${!active ? html`<p class="warn">Your entry is ${STATES[m.state].toLowerCase()}. You can't change wallets or invite until the Office reinstates it.</p>` : ''}
    ${inviter ? html`<p class="small">Invited by member No. ${pad(inviter)}.</p>` : ''}
  </section>
</div>

<section class="panel">
  <h2>Wallets</h2>
  <p class="small">Any of these signs you in. Wallets in the register are public on-chain, so anyone can see they belong to the same member. Only add a wallet you are happy to have linked.</p>
  <ul class="rows">
    ${m.wallets.map((w) => html`<li><code title="${w}">${w}</code>${w === user.address ? html` <span class="tag">signed in</span>` : ''}
      ${active && m.wallets.length > 1 ? html`<button class="btn small ghost" data-action="start" data-endpoint="/api/wallets/remove" data-field-wallet="${w}" data-confirm="Remove this wallet from your entry?">Remove</button>` : ''}</li>`)}
  </ul>
  ${active && m.wallets.length < 8
    ? html`<form class="inline" data-action="start-form" data-endpoint="/api/wallets/add">
      <label>Add an EVM wallet <input name="wallet" placeholder="0x…" required pattern="0x[0-9a-fA-F]{40}" autocomplete="off"></label>
      <button class="btn">Add</button>
    </form>
    <p class="small">You sign with this wallet first, then switch to the new wallet and sign again.</p>`
    : ''}
  <h3>Solana</h3>
  <ul class="rows">
    ${m.solanaAddresses.length
      ? m.solanaAddresses.map((s) => html`<li><code title="${s}">${s}</code>${active ? html`<button class="btn small ghost" data-action="start" data-endpoint="/api/solana/unlink" data-field-solana="${s}" data-confirm="Unlink this Solana wallet?">Unlink</button>` : ''}</li>`)
      : html`<li class="muted">No Solana wallet linked.</li>`}
  </ul>
  ${active && m.solanaAddresses.length < 4 ? html`<p><button class="btn ghost" data-action="link-solana">Link a Solana wallet</button></p>` : ''}
  <p class="msg" data-msg role="status"></p>
</section>

<section class="panel" id="sign-in">
  <h2>Ways to sign in</h2>
  <p class="small">Passkeys and passwords only sign you in. Inviting people, adding wallets and any other change to your entry still needs a wallet signature.</p>
  ${!signIn.fresh ? html`<p class="warn small">To add or remove a way of signing in, sign out and sign in again first. This stops a session left open somewhere from adding its own.</p>` : ''}
  <h3>Passkeys <span class="tag">recommended</span></h3>
  <p class="small">Sign in with your face, fingerprint or device PIN. Nothing to remember, and it can't be phished.</p>
  <ul class="rows">
    ${signIn.passkeys.length
      ? signIn.passkeys.map((k) => html`<li><span>${k.name}</span> <span class="small muted">added ${fmtDate(k.created_at)}${k.last_used_at ? html` · last used ${fmtDate(k.last_used_at)}` : ''}</span>
        ${signIn.fresh ? html`<button class="btn small ghost" data-action="post" data-endpoint="/api/passkeys/${k.id}/remove" data-confirm="Remove the passkey “${k.name}”?">Remove</button>` : ''}</li>`)
      : html`<li class="muted">No passkeys yet.</li>`}
  </ul>
  ${signIn.fresh ? html`<form class="inline" data-action="add-passkey"><label>Name it <input name="name" maxlength="40" placeholder="e.g. My phone"></label><button class="btn">Add a passkey</button></form>` : ''}
  <h3>Username and password</h3>
  ${signIn.password?.enabled
    ? html`<p>Username <code>${signIn.password.username}</code>, with a code from your authenticator app. Set ${fmtDate(signIn.password.updated_at)}.</p>`
    : html`<p class="small">Optional. You also need an authenticator app (such as Google Authenticator, 1Password or Authy) for a six-digit code each time.</p>`}
  ${signIn.fresh
    ? html`<form class="stack" data-action="password-start">
        <label>Username <input name="username" required minlength="3" maxlength="24" autocomplete="username" value="${signIn.password?.username || ''}"></label>
        <label>${signIn.password?.enabled ? 'New password' : 'Password'} <input name="password" type="password" required minlength="12" autocomplete="new-password"></label>
        <button class="btn">${signIn.password?.enabled ? 'Change password' : 'Set up'}</button>
      </form>
      <div class="totp" data-totp hidden>
        <p>Scan this with your authenticator app, or type the key in, then enter the six-digit code it shows.</p>
        <div class="qr" data-qr></div>
        <p class="small">Key: <code data-secret></code></p>
        <form class="inline" data-action="password-confirm"><label>Code <input name="code" inputmode="numeric" pattern="[0-9 ]{6,7}" required autocomplete="one-time-code"></label><button class="btn">Confirm</button></form>
      </div>
      ${signIn.password?.enabled ? html`<p><button class="btn small ghost" data-action="post" data-endpoint="/api/password/remove" data-confirm="Turn off username and password sign-in?">Turn off password sign-in</button></p>` : ''}`
    : ''}
  <p class="small">Forgot your password or lost your authenticator? Sign in with a passkey or wallet and set a new one here.</p>
  <p class="msg" data-msg role="status"></p>
</section>

${active
  ? html`<section class="panel">
  <h2>Invite someone</h2>
  <p>Enter the EVM wallet of the person you are inviting. You sign the invitation, they accept with that wallet, and the Identity Office approves. The link lasts 14 days.</p>
  <form class="inline" data-action="start-form" data-endpoint="/api/invite">
    <label>Their wallet <input name="invitee" placeholder="0x…" required pattern="0x[0-9a-fA-F]{40}" autocomplete="off"></label>
    <button class="btn">Sign the invitation</button>
  </form>
  <p class="msg" data-msg role="status"></p>
</section>`
  : ''}

${requests.length
  ? html`<section class="panel">
  <h2>Waiting for signatures</h2>
  <ul class="rows">${requests.map((r) => html`<li><a href="/r/${r.id}">${r.title}</a> <span class="tag">${r.parts.filter((p) => p.signed).length}/${r.parts.length} signed</span></li>`)}</ul>
</section>`
  : ''}`;
  return layout({ title: 'My card', user, body, scripts: ['/static/vendor/simplewebauthn-browser.min.js'] });
}

export function requestPage({ user, cfg, r }) {
  const done = r.status === 'done';
  const statusText = { open: 'Waiting for signatures', relaying: 'Sending to the chain…', done: 'Done', failed: 'Failed', expired: 'Expired', cancelled: 'Cancelled' }[r.status];
  const linkNote = r.status === 'open'
    ? html`<p class="small">Share this page's address with whoever still has to sign. Each person signs with their own wallet; nothing here costs them anything.</p>`
    : '';
  const body = html`
<section class="panel">
  <p class="kicker">Change to the register</p>
  <h1 class="h2">${r.title}</h1>
  <p><span class="tag status-${r.status}">${statusText}</span></p>
  ${r.error ? html`<p class="warn">${r.error}</p>` : ''}
  <ol class="parts">
    ${r.parts.map((p) => html`<li class="${p.signed ? 'signed' : ''}">
      <span class="part-label">${p.label}</span>
      ${p.signed
        ? html`<span class="tick">Signed${p.signer && p.type !== 'solana' ? html` by <code>${short(p.signer)}</code>` : ''}</span>`
        : r.status === 'open'
          ? p.needsStanding
            ? user?.office
              ? html`<form class="inline" data-action="standing-then-sign" data-request="${r.id}" data-part="${p.key}">
                  <label>Admit as <select name="standing">${Object.entries(STANDINGS).map(([v, name]) => html`<option value="${v}">${name}</option>`)}</select></label>
                  <button class="btn small">Approve and sign</button></form>`
              : html`<span class="muted">Waiting for the Office</span>`
            : p.type === 'solana'
              ? html`<button class="btn small" data-action="sign-solana" data-request="${r.id}" data-part="${p.key}">Sign with Solana</button>`
              : html`<button class="btn small" data-action="sign" data-request="${r.id}" data-part="${p.key}" ${p.who.address ? html`data-expect="${p.who.address}"` : ''}>Sign</button>`
          : html`<span class="muted">Not signed</span>`}
    </li>`)}
  </ol>
  ${done && r.data.result?.member && r.kind === 'admit' ? html`<p class="ok">Admitted as member No. ${pad(r.data.result.member)}. ${user?.address?.toLowerCase() === r.data.invitee.toLowerCase() ? html`<a href="/me">Open your card</a>.` : html`They can now sign in with that wallet.`}</p>` : ''}
  ${done && r.kind !== 'admit' ? html`<p class="ok">Done. ${user?.member ? html`<a href="/me">Back to your card</a>.` : ''}</p>` : ''}
  ${r.txHash ? html`<p class="small">Transaction <a href="${explorerTx(cfg, r.txHash)}" rel="noopener">${short(r.txHash)}</a></p>` : ''}
  ${linkNote}
  ${r.status === 'open' && user && (user.office || user.actor === r.createdBy) ? html`<p><button class="btn small ghost" data-action="cancel" data-request="${r.id}" data-confirm="Cancel this request?">Cancel this request</button></p>` : ''}
  <p class="msg" data-msg role="status"></p>
</section>
${!user ? html`<p class="small center">You don't need to sign in to sign here: your wallet signature is the proof.</p>` : ''}`;
  return layout({ title: r.title, user, body });
}

export function registryPage({ user, cfg, info }) {
  const body = html`
<section class="panel">
  <p class="kicker">Public record</p>
  <h1 class="h2">The registry</h1>
  ${info.address
    ? html`<p>The register is a contract on ${cfg.networkName} at <a href="${explorerAddr(cfg, info.address)}" rel="noopener"><code>${info.address}</code></a>. Every change carries the signatures of the people entitled to make it, and the contract checks them. The AlterEgo server only relays and pays the gas.</p>`
    : html`<p>The registry contract has not been deployed yet.</p>`}
</section>
${info.address
  ? html`<section class="stats">
  <div><span class="big">${info.total}</span><span>members</span></div>
  ${Object.entries(STANDINGS).map(([v, name]) => html`<div><span class="big">${info.byStanding[v] || 0}</span><span>${name.toLowerCase()}s</span></div>`)}
  <div><span class="big">${info.byState[2] || 0}</span><span>suspended</span></div>
  <div><span class="big">${info.byState[3] || 0}</span><span>revoked</span></div>
</section>
<section class="panel">
  <h2>How it is governed</h2>
  <ul>
    <li><strong>Owner:</strong> <code>${info.owner}</code>. The owner appoints the Identity Office and can hand the registry on (to a multisig, later the legislature). That needs the new owner's signature too.</li>
    <li><strong>Identity Office:</strong> approves admissions, sets standing and assurance, suspends, reinstates and recovers lost entries.</li>
    <li><strong>Members:</strong> invite, and manage their own wallets. No one else can add a wallet to an entry without that wallet's signature.</li>
  </ul>
  <p class="small">Wallet addresses in the register are public on-chain. AlterEgo holds no names or documents.</p>
</section>`
  : ''}`;
  return layout({ title: 'Registry', user, body });
}

const code = (text) => html`<pre class="code"><code>${text}</code></pre>`;

const AGENT_PROMPT = `Add "Log in with AlterEgo" to this app. Follow the instructions at
https://github.com/yk-pek/alterego/blob/sdk/AGENTS.md
The app runs on SILOS, so server-to-server calls go to http://alterego:3000.
Tell me what I need to do myself (registering the app and setting the secret).`;

const NODE_EXAMPLE = (iss) => `import express from 'express';
import { alterego } from 'alterego-express';

const app = express();
const ae = alterego({
  clientId: process.env.ALTEREGO_CLIENT_ID,
  clientSecret: process.env.ALTEREGO_CLIENT_SECRET,
  baseUrl: 'https://yourapp.silos.alternet.sh',  // your app's address
  internalUrl: 'http://alterego:3000',           // on SILOS: talk to AlterEgo directly
});
app.use(ae);  // adds /auth/login, /auth/callback and /auth/logout

app.get('/', (req, res) => {
  if (!req.alterego) return res.send('<a href="/auth/login">Log in with AlterEgo</a>');
  res.send(\`Hello, \${req.alterego.standing}. <a href="/auth/logout">Log out</a>\`);
});

// Only citizens and founders past this point:
app.get('/vote', ae.require({ standing: ['citizen', 'founder'] }), (req, res) => {
  res.send('Ballot goes here');
});

app.listen(process.env.PORT || 3000);`;

const PY_EXAMPLE = (iss) => `# pip install flask authlib requests
from flask import Flask, session, redirect, url_for
from authlib.integrations.flask_client import OAuth
import os

app = Flask(__name__)
app.secret_key = os.environ["FLASK_SECRET"]
oauth = OAuth(app)
oauth.register(
    "alterego",
    client_id=os.environ["ALTEREGO_CLIENT_ID"],
    client_secret=os.environ["ALTEREGO_CLIENT_SECRET"],
    # The browser goes to the public address; your server talks to
    # AlterEgo directly on SILOS.
    authorize_url="${iss}/oidc/auth",
    access_token_url="http://alterego:3000/oidc/token",
    jwks_uri="http://alterego:3000/oidc/jwks",
    userinfo_endpoint="http://alterego:3000/oidc/userinfo",
    client_kwargs={"scope": "openid alterego", "code_challenge_method": "S256"},
)

@app.route("/auth/login")
def login():
    return oauth.alterego.authorize_redirect(url_for("callback", _external=True))

@app.route("/auth/callback")
def callback():
    token = oauth.alterego.authorize_access_token()
    info = oauth.alterego.userinfo(token=token)
    session["member"] = {"id": info["sub"], "standing": info["alterego_standing"]}
    return redirect("/")`;

const BUTTON_HTML = (iss) => `<a class="alterego-button" href="/auth/login">
  <img src="${iss}/static/crest.svg" alt="" width="22" height="22">
  Log in with AlterEgo
</a>`;

const BUTTON_CSS = `.alterego-button {
  display: inline-flex; align-items: center; gap: 10px;
  background: #14213d; color: #fff; text-decoration: none;
  font: 600 15px/1 system-ui, sans-serif;
  padding: 12px 18px 12px 14px; border-radius: 6px;
}
.alterego-button:hover { background: #24365e; }`;

export function developersPage({ user, cfg, demo }) {
  const iss = cfg.publicUrl;
  const body = html`
<section class="dev-hero">
  <p class="kicker">For developers</p>
  <h1 class="h2">Add Log in with AlterEgo to your app</h1>
  <p class="lede">Let Alternet members log in to your app, and check their standing, in about ten minutes. AlterEgo uses OpenID Connect, the same standard behind most "Log in with…" buttons, so any login library works. For Node there's a ready-made package.</p>
  <p class="h-ctas"><a class="btn" href="/developers/apps">Register an app</a> <a class="btn ghost" href="/developers/try">Try it now</a> <a class="btn ghost" href="#ai">Using an AI agent?</a></p>
</section>

<section class="panel prose agent-box" id="ai">
  <h2>Coding with an AI agent?</h2>
  <p>Your agent can do most of this for you. Paste this into Claude Code, Cursor, Codex or similar, in your app's folder:</p>
  <div class="copy-wrap">
    <pre class="code" id="agent-prompt"><code>${AGENT_PROMPT}</code></pre>
    <button class="btn small" data-action="copy" data-target="agent-prompt">Copy</button>
  </div>
  <p>It will tell you the parts only you can do: registering the app, getting it approved and setting the secret.</p>
  <ul>
    <li><strong>Instructions for agents:</strong> <a href="https://github.com/yk-pek/alterego/blob/sdk/AGENTS.md" rel="noopener">AGENTS.md on GitHub</a> (agents can reach GitHub; this site is behind the checkpoint). Also <a href="/developers/AGENTS.md">here</a>. It ships inside the package too, so agents that open the package find it.</li>
    <li><strong>Claude users:</strong> add the <a href="/static/downloads/integrate-alterego.zip" download>integrate-alterego skill</a> once (upload it under Skills in Claude's settings) and just say "add AlterEgo login". <a href="/developers/SKILL.md">Read the skill</a>.</li>
  </ul>
</section>

<section class="panel prose" id="steps">
  <h2>Four steps</h2>
  <ol class="steps">
    <li><strong>Register your app.</strong> Sign in, go to <a href="/developers/apps">Your apps</a> and give its name and return address, for example <code>https://yourapp.silos.alternet.sh/auth/callback</code>. The Identity Office approves it, usually the same day. Then you see your client ID and, once, your client secret.</li>
    <li><strong>Install the package</strong> (Node). It has no dependencies.
      ${code('npm install github:yk-pek/alterego#sdk')}
      Or copy <a href="/sdk/alterego-express.js">this one file</a> into your app.</li>
    <li><strong>Add it to your app</strong> and put the client ID and secret in your app's environment (on SILOS, as secrets).
      ${code(NODE_EXAMPLE(iss))}</li>
    <li><strong>Add the button</strong> wherever people log in.
      <p><a class="alterego-button" href="/developers/try/login"><img src="/static/crest.svg" alt="" width="22" height="22"> Log in with AlterEgo</a></p>
      ${code(BUTTON_HTML(iss))}
      ${code(BUTTON_CSS)}</li>
  </ol>
</section>

<section class="panel prose">
  <h2>What you get</h2>
  <p>After someone logs in, <code>req.alterego</code> is set on every request (or <code>null</code> if nobody is logged in):</p>
  <table>
    <thead><tr><th>Field</th><th>What it is</th></tr></thead>
    <tbody>
      <tr><td><code>id</code></td><td>The member's ID for your app only. Use it as their user ID. Each app sees a different ID for the same person, so apps can't match people up.</td></tr>
      <tr><td><code>standing</code></td><td><code>builder</code>, <code>citizen</code> or <code>founder</code>. See below.</td></tr>
      <tr><td><code>level</code></td><td>How sure AlterEgo is that the person is unique: <code>invited</code> now, <code>verified</code> once identity checks exist.</td></tr>
      <tr><td><code>state</code></td><td>Always <code>active</code> at log-in: suspended or revoked members can't log in.</td></tr>
      <tr><td><code>number</code></td><td>The member number, only if you ask for the <code>alterego.number</code> scope and the member agrees. Usually <code>null</code>.</td></tr>
    </tbody>
  </table>
  <p>You never see anyone's wallets, passkeys or password.</p>
  <h3>Standing</h3>
  <ul>
    <li><strong>Builder</strong>: someone building the Alternet in the pre-alpha, before the first hundred.</li>
    <li><strong>Citizen</strong>: a full member with a vote.</li>
    <li><strong>Founder</strong>: one of the first hundred who signed the Founding Agreement. Founders are citizens too.</li>
  </ul>
  <p>Use <code>ae.require({ standing: [...] })</code> on any route that's only for some members. Without <code>standing</code> it lets any member through.</p>
  <h3>Options</h3>
  <table>
    <thead><tr><th>Option</th><th>Default</th><th></th></tr></thead>
    <tbody>
      <tr><td><code>clientId</code>, <code>clientSecret</code></td><td></td><td>From Your apps. Required.</td></tr>
      <tr><td><code>baseUrl</code></td><td></td><td>Your app's public address. Required.</td></tr>
      <tr><td><code>internalUrl</code></td><td>none</td><td><code>http://alterego:3000</code> for apps on SILOS (see below).</td></tr>
      <tr><td><code>scope</code></td><td><code>openid alterego</code></td><td>Add <code>alterego.number</code> to ask for the member number.</td></tr>
      <tr><td><code>paths</code></td><td><code>/auth/login</code>, <code>/auth/callback</code>, <code>/auth/logout</code></td><td>Change if those clash with your routes.</td></tr>
      <tr><td><code>sessionDays</code></td><td>7</td><td>How long someone stays logged in to your app.</td></tr>
      <tr><td><code>afterLogin</code>, <code>afterLogout</code></td><td><code>/</code></td><td>Where people land. <code>/auth/login?returnTo=/somewhere</code> also works.</td></tr>
      <tr><td><code>onLogin(member, req)</code></td><td>none</td><td>Called after each log-in, e.g. to create a user row.</td></tr>
    </tbody>
  </table>
</section>

<section class="panel prose">
  <h2>Where your app runs</h2>
  <p><strong>On SILOS</strong> (recommended): set <code>internalUrl: 'http://alterego:3000'</code>. Visitors' browsers use AlterEgo's public address as usual; your server talks to AlterEgo directly over the SILOS network.</p>
  <p class="warn"><strong>Not on SILOS yet:</strong> the Alternet checkpoint in front of <code>${iss}</code> turns away server-to-server calls ("papers required"). Until it lets AlterEgo's log-in addresses through, apps outside SILOS, and apps on your own computer, can't finish a log-in. Use SILOS, or <a href="/developers/try">Try it</a> to see the flow.</p>
</section>

<section class="panel prose" id="demo">
  <h2>Test app for your computer</h2>
  <p>A ready-made app you can use without registering. It only sends people back to <code>http://localhost:3000/auth/callback</code>, so it's useless to anyone else, and these details are public on purpose.</p>
  <dl class="kv"><dt>Client ID</dt><dd><code>${demo.client_id}</code></dd><dt>Client secret</dt><dd><code>${demo.client_secret}</code></dd><dt>Return address</dt><dd><code>${demo.redirect_uris[0]}</code></dd></dl>
  <p>Run the Node example above with <code>baseUrl: 'http://localhost:3000'</code> and no <code>internalUrl</code>. This needs the checkpoint change above to finish a log-in.</p>
</section>

<section class="panel prose">
  <h2>Python</h2>
  <p>With Flask and Authlib. This outline hasn't been run against AlterEgo yet; tell the Identity Office if something doesn't match.</p>
  ${code(PY_EXAMPLE(iss))}
</section>

<section class="panel prose">
  <h2>Any other language</h2>
  <dl class="kv">
    <dt>Issuer</dt><dd><code>${iss}</code></dd>
    <dt>Settings</dt><dd><code>${iss}/.well-known/openid-configuration</code></dd>
    <dt>Flow</dt><dd>Authorization code with PKCE (S256, required). Client authentication: <code>client_secret_basic</code>. ID tokens are signed ES256.</dd>
    <dt>Scopes</dt><dd><code>openid</code>; <code>alterego</code> (claims <code>alterego_member</code>, <code>alterego_standing</code>, <code>alterego_level</code>, <code>alterego_state</code>); <code>alterego.number</code> (<code>alterego_number</code>).</dd>
  </dl>
  <h3>Checking a wallet</h3>
  <p>If you already have a wallet signature, <code>GET ${iss}/api/lookup?wallet=0x…</code> (or <code>?solana=…</code>) says whether it belongs to an active member and their standing, never the number. The registry contract is at <code>${cfg.registryAddress || '(not deployed)'}</code> on ${cfg.networkName}; call <code>lookup(address)</code>. ABI: <a href="/registry.abi.json"><code>/registry.abi.json</code></a>.</p>
</section>`;
  return layout({ title: 'Developers', user, body, wide: true });
}

export function tryPage({ user, cfg, result, error }) {
  const body = html`
<section class="panel narrow">
  <p class="kicker">For developers</p>
  <h1 class="h2">Try Log in with AlterEgo</h1>
  <p>This page is an app like yours, using the same package. Log in and it shows exactly what an app receives.</p>
  ${error ? html`<p class="warn">The log-in ended with: <code>${error}</code>.</p>` : ''}
  ${result
    ? html`<p class="ok">You're logged in to this test app.</p>
      ${code(JSON.stringify(result, null, 2))}
      <p class="small">The <code>id</code> here differs from what any other app would see for you. <code>number</code> is filled only because this test app asks for it and you allowed it.</p>
      <p><a class="btn ghost" href="/developers/try/logout">Log out of the test app</a></p>`
    : html`<p><a class="alterego-button" href="/developers/try/login"><img src="/static/crest.svg" alt="" width="22" height="22"> Log in with AlterEgo</a></p>
      <p class="small">You need to be an AlterEgo member. You'll be asked to allow the test app.</p>`}
  <p class="small"><a href="/developers">Back to the developer guide</a></p>
</section>`;
  return layout({ title: 'Try it', user, body });
}

export function appsPage({ user, cfg, apps }) {
  const STATUS = { pending: 'Waiting for the Office', approved: 'Approved', rejected: 'Not approved' };
  const body = html`
<section class="panel">
  <p class="kicker">For developers</p>
  <h1 class="h2">Your apps</h1>
  <p>Apps you've registered for Log in with AlterEgo. <a href="/developers">How to add it to your app</a>.</p>
  ${apps.length
    ? apps.map((a) => html`<div class="app-row">
      <div class="app-head"><strong>${a.name}</strong> <span class="tag status-${a.status === 'approved' && !a.disabled ? 'done' : a.status === 'pending' ? 'open' : 'failed'}">${a.disabled && a.status === 'approved' ? 'Disabled by the Office' : STATUS[a.status] || a.status}</span></div>
      ${a.description ? html`<p class="small">${a.description}</p>` : ''}
      <dl class="kv">
        <dt>Return address</dt><dd>${a.metadata.redirect_uris.map((u) => html`<code>${u}</code> `)}</dd>
        ${a.status === 'approved' ? html`<dt>Client ID</dt><dd><code>${a.client_id}</code></dd>` : ''}
        ${a.status === 'approved' && !a.disabled
          ? html`<dt>Client secret</dt><dd data-secret-box="${a.client_id}">${a.secret_shown
              ? html`<span class="muted">Shown once already.</span> <button class="btn small ghost" data-action="app-secret" data-endpoint="/api/apps/${a.client_id}/rotate" data-confirm="Make a new secret? The old one stops working at once, so update your app straight away.">Make a new one</button>`
              : html`<button class="btn small" data-action="app-secret" data-endpoint="/api/apps/${a.client_id}/secret">Show the secret (once)</button>`}</dd>`
          : ''}
        ${a.review_note ? html`<dt>Office note</dt><dd>${a.review_note}</dd>` : ''}
      </dl>
      ${a.status !== 'rejected' ? html`<button class="btn small ghost" data-action="post" data-endpoint="/api/apps/${a.client_id}/withdraw" data-confirm="Withdraw ${a.name}? It will stop being able to log people in.">Withdraw</button>` : ''}
    </div>`)
    : html`<p class="muted">No apps yet.</p>`}
  <p class="msg" data-msg role="status"></p>
</section>

<section class="panel">
  <h2>Register an app</h2>
  <form class="stack wide-form" data-action="post-form" data-endpoint="/api/apps">
    <label>Name, as members will see it <input name="name" required maxlength="60" placeholder="Alternet Library"></label>
    <label>What it does (for the Office) <input name="description" maxlength="300" placeholder="A shared library of readings"></label>
    <label>Return address(es), one per line <textarea name="redirect_uris" rows="2" required placeholder="https://yourapp.silos.alternet.sh/auth/callback"></textarea></label>
    <label>Where to send people after logging out (optional) <textarea name="post_logout_redirect_uris" rows="1" placeholder="https://yourapp.silos.alternet.sh/"></textarea></label>
    <button class="btn">Send to the Identity Office</button>
  </form>
  <p class="small">With the package, the return address is your app's address plus <code>/auth/callback</code>. All return addresses must be on one site.</p>
  <p class="msg" data-msg role="status"></p>
</section>`;
  return layout({ title: 'Your apps', user, body });
}

export function officePage({ user, cfg, info, waiting, members, clients, log, offices, newClient, apply }) {
  const memberRow = (m) => html`<tr>
    <td>No. ${pad(m.id)}</td><td>${STANDINGS[m.standing] || m.standing}</td><td>${LEVELS[m.level] || m.level}</td>
    <td><span class="tag state-${STATES[m.state]?.toLowerCase()}">${STATES[m.state]}</span></td>
    <td>${m.invitedBy ? pad(m.invitedBy) : 'Office'}</td>
    <td>${m.wallets.map((w) => html`<code title="${w}">${short(w)}</code> `)}${m.solana.length ? html`<span class="tag">+${m.solana.length} Solana</span>` : ''}</td>
    <td><details><summary>Manage</summary>
      <form class="stack" data-action="start-form" data-endpoint="/api/office/member/${m.id}/standing" data-sign="office">
        <label>Standing <select name="standing">${Object.entries(STANDINGS).map(([v, name]) => html`<option value="${v}" ${Number(v) === m.standing ? html`selected` : ''}>${name}</option>`)}</select></label><button class="btn small">Set</button></form>
      <form class="stack" data-action="start-form" data-endpoint="/api/office/member/${m.id}/level" data-sign="office">
        <label>Assurance <select name="level">${Object.entries(LEVELS).map(([v, name]) => html`<option value="${v}" ${Number(v) === m.level ? html`selected` : ''}>${name}</option>`)}</select></label><button class="btn small">Set</button></form>
      <form class="stack" data-action="start-form" data-endpoint="/api/office/member/${m.id}/state" data-sign="office" data-confirm="Change this member's state?">
        <label>State <select name="state">${Object.entries(STATES).map(([v, name]) => html`<option value="${v}" ${Number(v) === m.state ? html`selected` : ''}>${name}</option>`)}</select></label><button class="btn small">Set</button></form>
      <form class="stack" data-action="start-form" data-endpoint="/api/office/member/${m.id}/recover" data-sign="office" data-confirm="Recovery removes every wallet and Solana link from this entry and adds the new wallet. Continue?">
        <label>Recover to wallet <input name="wallet" placeholder="0x…" pattern="0x[0-9a-fA-F]{40}" required></label><button class="btn small">Start recovery</button></form>
      ${m.solanaAddresses.map((s) => html`<button class="btn small ghost" data-action="start" data-endpoint="/api/solana/unlink" data-field-solana="${s}" data-field-member="${m.id}" data-sign="member" data-confirm="Unlink ${shortSol(s)}?">Unlink ${shortSol(s)}</button>`)}
    </details></td>
  </tr>`;

  const body = html`
<h1 class="h2">Identity Office</h1>

<section class="panel">
  <h2>Registry</h2>
  ${info.address
    ? html`<dl class="kv">
      <dt>Contract</dt><dd><a href="${explorerAddr(cfg, info.address)}" rel="noopener"><code>${info.address}</code></a> on ${cfg.networkName}</dd>
      <dt>Owner</dt><dd><code>${info.owner}</code>${user.owner ? html` <span class="tag">you</span>` : ''}</dd>
    </dl>`
    : html`<p>The registry is not deployed yet. Deploying makes <code>${cfg.initialOwner}</code> its owner and first Office member; the relayer pays the gas.</p>
      ${cfg.relayer ? html`<p><button class="btn" data-action="post" data-endpoint="/api/office/deploy" data-confirm="Deploy the registry contract to ${cfg.networkName}?">Deploy the registry</button></p>` : html`<p class="warn">No relayer key is set (RELAYER_KEY).</p>`}`}
  <dl class="kv">
    <dt>Relayer</dt><dd>${cfg.relayer ? html`<a href="${explorerAddr(cfg, cfg.relayer)}" rel="noopener"><code>${cfg.relayer}</code></a> · ${info.relayerBalance ?? '?'} ETH` : 'not set'}</dd>
  </dl>
  <p class="small">The relayer only pays gas. Top it up with test ETH when it runs low.</p>
  <p class="msg" data-msg role="status"></p>
</section>

${info.address ? officeApplications({ user, apply }) : ''}

${info.address
  ? html`
<section class="panel">
  <h2>Waiting for signatures</h2>
  ${waiting.length
    ? html`<ul class="rows">${waiting.map((r) => html`<li><a href="/r/${r.id}">${r.title}</a> <span class="tag">${r.parts.filter((p) => p.signed).length}/${r.parts.length} signed</span>${r.error ? html` <span class="warn small">${r.error}</span>` : ''}</li>`)}</ul>`
    : html`<p class="muted">Nothing waiting.</p>`}
</section>

<section class="panel">
  <h2>Admit someone directly</h2>
  <p>For people the Office admits without an inviter (the first member, for one). You approve here; they accept on the link.</p>
  <form class="inline" data-action="start-form" data-endpoint="/api/office/admit">
    <label>Their wallet <input name="invitee" placeholder="0x…" required pattern="0x[0-9a-fA-F]{40}" value="${info.total === 0 ? user.address || '' : ''}"></label>
    <label>Standing <select name="standing">${Object.entries(STANDINGS).map(([v, name]) => html`<option value="${v}">${name}</option>`)}</select></label>
    <button class="btn">Create</button>
  </form>
  <p class="msg" data-msg role="status"></p>
</section>

<section class="panel wide-table">
  <h2>Members</h2>
  ${members.length
    ? html`<table class="members"><thead><tr><th>No.</th><th>Standing</th><th>Assurance</th><th>State</th><th>Invited by</th><th>Wallets</th><th></th></tr></thead><tbody>${members.map(memberRow)}</tbody></table>`
    : html`<p class="muted">No members yet. Admit yourself first.</p>`}
  <p class="msg" data-msg role="status"></p>
</section>

<section class="panel">
  <h2>Office members</h2>
  <ul class="rows">${offices.map((a) => html`<li><code>${a}</code>${a === info.owner ? html` <span class="tag">owner</span>` : ''}
    ${user.owner && a !== info.owner ? html`<button class="btn small ghost" data-action="start" data-endpoint="/api/office/office" data-field-account="${a}" data-field-enabled="false" data-sign="owner" data-confirm="Remove from the Office?">Remove</button>` : ''}</li>`)}</ul>
  ${user.owner
    ? html`<form class="inline" data-action="start-form" data-endpoint="/api/office/office" data-sign="owner">
      <input type="hidden" name="enabled" value="true">
      <label>Add to the Office <input name="account" placeholder="0x…" pattern="0x[0-9a-fA-F]{40}" required></label><button class="btn">Add</button></form>
    <details><summary>Hand the registry to a new owner</summary>
      <form class="inline" data-action="start-form" data-endpoint="/api/office/transfer" data-sign="owner" data-confirm="Start handing the registry to a new owner? They must sign too.">
        <label>New owner <input name="newOwner" placeholder="0x…" pattern="0x[0-9a-fA-F]{40}" required></label><button class="btn">Start</button></form>
    </details>`
    : html`<p class="small">Only the owner can change the Office.</p>`}
  <p class="msg" data-msg role="status"></p>
</section>`
  : ''}

<section class="panel">
  <h2>Apps using Log in with AlterEgo</h2>
  ${newClient
    ? html`<div class="ok"><p>App registered. Copy the secret now; it is not shown again.</p>
      <dl class="kv"><dt>Client ID</dt><dd><code>${newClient.client_id}</code></dd><dt>Client secret</dt><dd><code>${newClient.client_secret}</code></dd></dl></div>`
    : ''}
  ${clients.filter((c) => c.status === 'pending').length
    ? html`<h3>Waiting for approval</h3>
      ${clients.filter((c) => c.status === 'pending').map((c) => html`<div class="app-row">
        <div class="app-head"><strong>${c.name}</strong> <span class="small muted">from No. ${pad(c.owner_member)} · ${fmtDate(c.created_at)}</span></div>
        ${c.description ? html`<p class="small">${c.description}</p>` : ''}
        <p class="small">Returns to ${c.metadata.redirect_uris.map((u) => html`<code>${u}</code> `)}</p>
        <form class="inline" data-action="post-form" data-endpoint="/api/office/apps/${c.client_id}/review">
          <label>Note (optional) <input name="note" maxlength="300"></label>
          <button class="btn small" name="decision" value="approve" data-decision="approve">Approve</button>
          <button class="btn small ghost" name="decision" value="reject" data-decision="reject">Turn down</button>
        </form>
      </div>`)}`
    : ''}
  <h3>Approved</h3>
  ${clients.filter((c) => c.status === 'approved').length
    ? html`<table><thead><tr><th>App</th><th>Client ID</th><th>From</th><th>Returns to</th><th></th></tr></thead><tbody>
      ${clients.filter((c) => c.status === 'approved').map((c) => html`<tr class="${c.disabled ? 'muted' : ''}"><td>${c.name}</td><td><code>${c.client_id}</code></td><td>${c.owner_member ? html`No. ${pad(c.owner_member)}` : c.created_by === 'system' ? 'built in' : 'the Office'}</td><td>${c.metadata.redirect_uris.map((u) => html`<code>${u}</code> `)}</td>
        <td>${c.disabled ? 'disabled' : c.created_by === 'system' ? '' : html`<button class="btn small ghost" data-action="post" data-endpoint="/api/office/clients/${c.client_id}/disable" data-confirm="Disable ${c.name}? It will no longer be able to log people in.">Disable</button>`}</td></tr>`)}
    </tbody></table>`
    : html`<p class="muted">None yet.</p>`}
  <details><summary>Register an app directly</summary>
  <form class="stack" data-action="post-form" data-endpoint="/api/office/clients">
    <label>App name <input name="name" required maxlength="60" placeholder="Alternet Library"></label>
    <label>Redirect URIs, one per line <textarea name="redirect_uris" required rows="2" placeholder="https://library.silos.alternet.sh/auth/callback"></textarea></label>
    <label>Where to send people after logging out (optional) <textarea name="post_logout_redirect_uris" rows="1" placeholder="https://library.silos.alternet.sh/"></textarea></label>
    <button class="btn">Register app</button>
  </form></details>
  <p class="msg" data-msg role="status"></p>
</section>

${log.length
  ? html`<section class="panel"><h2>Recent changes</h2><ul class="rows">${log.map((l) => html`<li><span>${l.kind.replace('_', ' ')}${l.member ? ` · No. ${pad(l.member)}` : ''}</span> <a href="${explorerTx(cfg, l.tx_hash)}" rel="noopener"><code>${short(l.tx_hash)}</code></a> <span class="small muted">${fmtDate(l.created_at)}</span></li>`)}</ul></section>`
  : ''}`;
  return layout({ title: 'Office', user, body, wide: true });
}

function signInOptions(next) {
  return html`<div class="signin" data-next="${next}">
  <button class="btn wide" data-action="passkey-login">Sign in with a passkey</button>
  <details class="pw">
    <summary>Username and password</summary>
    <form class="stack" data-action="password-login">
      <label>Username <input name="username" required autocomplete="username"></label>
      <label>Password <input name="password" type="password" required autocomplete="current-password"></label>
      <label>Code from your authenticator app <input name="code" inputmode="numeric" pattern="[0-9 ]{6,7}" required autocomplete="one-time-code"></label>
      <button class="btn">Sign in</button>
    </form>
  </details>
  <div class="or"><span>or use your wallet</span></div>
  <p class="wallets"><button class="btn ghost" data-action="signin">EVM wallet</button> <button class="btn ghost" data-action="signin-solana">Solana wallet</button></p>
  <p class="small muted">New here? <a href="/apply">Apply for AlterEgo</a>, or open the invitation link a member sent you.</p>
  <p class="msg" data-msg role="status"></p>
</div>`;
}

export function loginPage({ user, cfg, next }) {
  const body = html`
<section class="panel narrow">
  <p class="kicker">AlterEgo</p>
  <h1 class="h2">Sign in</h1>
  ${user && !user.member ? html`<p class="warn">${user.address ? html`The wallet <code>${user.address}</code> is not in the register.` : 'That sign-in is not linked to an active entry.'} Try another way below.</p>` : ''}
  ${signInOptions(next)}
</section>`;
  return layout({ title: 'Sign in', user, body, scripts: ['/static/vendor/simplewebauthn-browser.min.js'] });
}

export function interactionPage({ user, client, details, scopes, needsLogin, problem }) {
  const SCOPE_TEXT = {
    openid: 'Know that you are an AlterEgo member (with an ID only this app sees)',
    alterego: 'See your standing and assurance level',
    'alterego.number': 'See your member number',
  };
  const active = user?.member && user.member.state === 1;
  const body = html`
<section class="panel narrow">
  <p class="kicker">Log in with AlterEgo</p>
  <h1 class="h2">${client.clientName || client.clientId} wants to know you are a member</h1>
  ${problem ? html`<p class="warn">${problem}</p>` : ''}
  ${needsLogin
    ? active
      ? html`<p>You are signed in as member No. ${pad(user.member.id)}.</p>
        <form method="post" action="/interaction/${details.uid}/login"><button class="btn">Continue as No. ${pad(user.member.id)}</button></form>
        <p class="small"><button class="link" data-action="signout">Use a different sign-in</button></p>`
      : html`${user ? html`<p class="warn">${user.address ? html`The wallet <code>${user.address}</code> is not an active AlterEgo member.` : 'Your AlterEgo entry is not active.'}</p>` : ''}
        ${signInOptions('/interaction/' + details.uid)}`
    : html`<p>It is asking to:</p>
      <ul class="checks">${scopes.map((s) => html`<li>${SCOPE_TEXT[s] || s}</li>`)}</ul>
      <p class="small muted">It won't see your wallets.</p>
      <form method="post" action="/interaction/${details.uid}/consent"><button class="btn">Allow</button></form>`}
  <form method="post" action="/interaction/${details.uid}/abort"><button class="link">Cancel and go back</button></form>
</section>`;
  return layout({ title: 'Log in', user, body, nav: false, scripts: ['/static/vendor/simplewebauthn-browser.min.js'] });
}

export function errorPage({ user, status, message }) {
  const body = html`<section class="panel narrow"><h1 class="h2">${status === 404 ? 'Not found' : 'Something went wrong'}</h1><p>${message}</p><p><a href="/">Back to AlterEgo</a></p></section>`;
  return layout({ title: status === 404 ? 'Not found' : 'Error', user, body });
}

// ---------- applying ----------

const APPLY_STEPS = [
  ['Apply', 'Sign in with your wallet and tell the Identity Office a little about yourself.'],
  ['Review', 'People in the Office read your application and vouch for you.'],
  ['Accept', 'Once you’re approved, sign your acceptance with the same wallet. It costs nothing.'],
  ['Your number', 'You’re in the register. Add a passkey or a password so you don’t need your wallet to log in.'],
];

function applySteps(at) {
  return html`<ol class="steps">${APPLY_STEPS.map(([t, p], i) => html`<li class="${i < at ? 'done' : i === at ? 'now' : ''}"><strong>${t}</strong><span>${p}</span></li>`)}</ol>`;
}

function applyForm(a, { endpoint, button }) {
  return html`<form class="stack wide-form" data-action="post-form" data-endpoint="${endpoint}">
  <label>Your name, or the name you go by <input name="name" required maxlength="80" autocomplete="name" value="${a?.name || ''}"></label>
  <label>Why do you want to join the Alternet? <textarea name="about" required maxlength="1500" rows="5">${a?.about || ''}</textarea></label>
  <label>What do you build or bring? Links welcome (optional) <textarea name="work" maxlength="1000" rows="3" placeholder="GitHub, a silo you run, writing, things you've made">${a?.work || ''}</textarea></label>
  <label>How can the Office reach you? <input name="contact" required maxlength="200" placeholder="Email, Telegram or Signal" value="${a?.contact || ''}"></label>
  <p class="small">Only the Identity Office sees this. None of it goes on-chain.</p>
  <button class="btn">${button}</button>
</form>`;
}

export function applyPage({ user, cfg, application: a, edit }) {
  let body;
  const signedOut = !user;
  if (signedOut) {
    body = html`
<section class="panel">
  <p class="kicker">Join the Alternet</p>
  <h1 class="h2">Apply for AlterEgo</h1>
  <p>AlterEgo is your identity on the Alternet: one number, in a public register, that Alternet services can trust. Anyone can apply.</p>
  ${applySteps(0)}
  <div class="signin" data-next="/apply">
    <p><button class="btn big" data-action="signin">Sign in with your wallet to apply</button></p>
    <p class="small muted">You need an EVM wallet such as MetaMask, Rabby or Coinbase Wallet. Signing in proves you hold it; it sends no transaction and costs nothing.</p>
    <p class="msg" data-msg role="status"></p>
  </div>
  <p class="small">Have an invitation from a member? You don’t need to apply: open the link they sent you.</p>
</section>`;
  } else if (user.member) {
    body = html`<section class="panel"><p class="kicker">AlterEgo</p><h1 class="h2">You’re already a member</h1>
      <p>You’re No. ${pad(user.member.id)}. <a href="/me">Open your card</a>.</p></section>`;
  } else if (user.kind !== 'evm' || !user.address) {
    body = html`<section class="panel"><p class="kicker">Apply for AlterEgo</p><h1 class="h2">Use an EVM wallet to apply</h1>
      <p>You’re signed in with a Solana wallet. Applications are made with an EVM wallet (such as MetaMask or Rabby), because that’s the wallet you’ll sign your acceptance with. You can link your Solana wallet once you’re a member.</p>
      <p><button class="btn" data-action="signout">Log out</button></p></section>`;
  } else if (!cfg.registryAddress) {
    body = html`<section class="panel"><h1 class="h2">Not open yet</h1><p>The register hasn’t been set up yet. Check back soon.</p></section>`;
  } else if (!a || a.status === 'withdrawn' || a.status === 'declined') {
    body = html`
<section class="panel">
  <p class="kicker">Apply for AlterEgo</p>
  <h1 class="h2">Your application</h1>
  ${a?.status === 'declined'
    ? html`<div class="warn"><p>Your last application was not approved${a.decided_at ? html` (${fmtDate(a.decided_at)})` : ''}.</p>${a.decision_note ? html`<p>From the Office: ${a.decision_note}</p>` : ''}<p>You can apply again below.</p></div>`
    : ''}
  ${applySteps(0)}
  <p>Applying with <code>${user.address}</code>. This is the wallet your number will belong to. <button class="btn small ghost" data-action="signout">Use another wallet</button></p>
  ${applyForm(null, { endpoint: '/api/apply', button: 'Send my application' })}
  <p class="msg" data-msg role="status"></p>
</section>`;
  } else if (a.status === 'pending') {
    body = edit
      ? html`<section class="panel"><p class="kicker">Apply for AlterEgo</p><h1 class="h2">Change your application</h1>
          ${applyForm(a, { endpoint: '/api/apply/update', button: 'Save changes' })}
          <p><a href="/apply">Cancel</a></p><p class="msg" data-msg role="status"></p></section>`
      : html`
<section class="panel">
  <p class="kicker">Apply for AlterEgo</p>
  <h1 class="h2">Your application is with the Identity Office</h1>
  <p><span class="tag status-open">Waiting for review</span> <span class="small muted">Sent ${fmtDate(a.created_at)}</span></p>
  ${applySteps(1)}
  <p>The Office will contact you at <strong>${a.contact}</strong> if they have questions. Come back to this page, signed in with the same wallet, to see where it’s up to.</p>
  <details><summary>What you sent</summary>
    <dl class="kv"><dt>Name</dt><dd>${a.name}</dd><dt>Why</dt><dd class="pre">${a.about}</dd>${a.work ? html`<dt>Brings</dt><dd class="pre">${a.work}</dd>` : ''}<dt>Contact</dt><dd>${a.contact}</dd><dt>Wallet</dt><dd><code>${a.address}</code></dd></dl>
  </details>
  <p><a class="btn small ghost" href="/apply?edit=1">Change it</a> <button class="btn small ghost" data-action="post" data-endpoint="/api/apply/withdraw" data-confirm="Withdraw your application?">Withdraw</button></p>
  <p class="msg" data-msg role="status"></p>
</section>`;
  } else if (a.status === 'approved') {
    body = html`
<section class="panel">
  <p class="kicker">Apply for AlterEgo</p>
  <h1 class="h2">You’ve been approved</h1>
  <p><span class="tag status-done">Approved</span> as ${STANDINGS[a.standing] || 'a member'}</p>
  ${applySteps(2)}
  <p>One step left: sign your acceptance with this wallet. It sends no transaction and costs you nothing; the Office pays to write it to the register.</p>
  <p><a class="btn big" href="/r/${a.request_id}">Accept and get my number</a></p>
</section>`;
  } else {
    body = html`
<section class="panel">
  <p class="kicker">Apply for AlterEgo</p>
  <h1 class="h2">Welcome to the Alternet</h1>
  ${applySteps(4)}
  <p>You’re in the register${a.member ? html` as No. ${pad(a.member)}` : ''}. Sign in again to open your card.</p>
  <p><button class="btn" data-action="signout">Sign in again</button></p>
</section>`;
  }
  return layout({ title: 'Apply', user, body });
}

function applicationRow(a, { user, needed, me }) {
  const mine = a.vouches.some((v) => v.key === me);
  const who = (v) => (v.member ? `No. ${pad(v.member)}` : short(v.address || v.key || ''));
  return html`<div class="app-row" id="application-${a.id}">
  <div class="app-head"><strong>${a.name}</strong> <span class="small muted">applied ${fmtDate(a.created_at)} · <code title="${a.address}">${short(a.address)}</code></span>
    ${a.status === 'approved' ? html` <span class="tag status-done">Approved as ${STANDINGS[a.standing]}</span>` : html` <span class="tag">${a.vouches.length}/${needed} vouches</span>`}</div>
  <dl class="kv">
    <dt>Why</dt><dd class="pre">${a.about}</dd>
    ${a.work ? html`<dt>Brings</dt><dd class="pre">${a.work}</dd>` : ''}
    <dt>Contact</dt><dd>${a.contact}</dd>
    ${a.vouches.length ? html`<dt>Vouched by</dt><dd>${a.vouches.map((v) => html`<span class="tag">${who(v)}</span>${v.note ? html` <span class="small">${v.note}</span>` : ''} `)}</dd>` : ''}
    ${a.notes.length ? html`<dt>Office notes</dt><dd>${a.notes.map((n) => html`<p class="small"><strong>${n.by === 'system' ? 'AlterEgo' : who(n)}</strong> · ${fmtDate(n.at)}: ${n.text}</p>`)}</dd>` : ''}
  </dl>
  ${a.status === 'approved'
    ? html`<p class="small">Waiting for the signatures on <a href="/r/${a.request_id}">the admission request</a>. The applicant sees an “Accept” button on their application page.</p>`
    : html`
  <div class="app-actions">
    ${mine
      ? html`<button class="btn small ghost" data-action="post" data-endpoint="/api/office/applications/${a.id}/unvouch">Take back my vouch</button>`
      : html`<form class="inline" data-action="post-form" data-endpoint="/api/office/applications/${a.id}/vouch">
          <label>Why you vouch (optional) <input name="note" maxlength="300"></label><button class="btn small">Vouch</button></form>`}
    <form class="inline" data-action="start-form" data-endpoint="/api/office/applications/${a.id}/approve" data-confirm="Approve ${a.name}? Your wallet signs the admission next.">
      <label>Admit as <select name="standing">${Object.entries(STANDINGS).map(([v, name]) => html`<option value="${v}" ${Number(v) === 2 ? html`selected` : ''}>${name}</option>`)}</select></label>
      <button class="btn small">${a.vouches.length + (mine ? 0 : 1) >= needed ? 'Approve and sign' : 'Vouch and approve'}</button></form>
    <details><summary>Note or decline</summary>
      <form class="inline" data-action="post-form" data-endpoint="/api/office/applications/${a.id}/note">
        <label>Note for the Office <input name="text" maxlength="1000" required></label><button class="btn small ghost">Add note</button></form>
      <form class="inline" data-action="post-form" data-endpoint="/api/office/applications/${a.id}/decline" data-confirm="Decline ${a.name}'s application?">
        <label>Message to the applicant (optional) <input name="message" maxlength="600"></label><button class="btn small ghost">Decline</button></form>
    </details>
  </div>`}
  <p class="msg" data-msg role="status"></p>
</div>`;
}

export function officeApplications({ user, apply }) {
  if (!apply) return '';
  const pending = apply.open.filter((a) => a.status === 'pending');
  const approved = apply.open.filter((a) => a.status === 'approved');
  const STATUS = { admitted: 'Admitted', declined: 'Declined', withdrawn: 'Withdrawn' };
  return html`<section class="panel" id="applications">
  <h2>Applications ${pending.length ? html`<span class="tag status-open">${pending.length} to review</span>` : ''}</h2>
  <p class="small">Anyone can apply at <a href="/apply">/apply</a>. Each needs ${apply.needed} ${apply.needed === 1 ? 'vouch' : 'vouches'} from people in the Office before it can be approved; approving counts as your vouch. Applicants never see who vouched.</p>
  ${pending.length ? pending.map((a) => applicationRow(a, { user, needed: apply.needed, me: apply.me })) : html`<p class="muted">No applications waiting.</p>`}
  ${approved.length ? html`<h3>Approved, waiting to accept</h3>${approved.map((a) => applicationRow(a, { user, needed: apply.needed, me: apply.me }))}` : ''}
  ${apply.recent.length
    ? html`<details><summary>Recently closed</summary><ul class="rows">${apply.recent.map((a) => html`<li>${a.name} <span class="tag">${STATUS[a.status]}${a.member ? ` · No. ${pad(a.member)}` : ''}</span> <span class="small muted">${fmtDate(a.updated_at)}</span></li>`)}</ul></details>`
    : ''}
</section>`;
}
