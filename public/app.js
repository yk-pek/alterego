// AlterEgo's wallet glue. Pages are plain HTML; this script only asks the
// wallet to sign things and posts the signatures back.
(function () {
  'use strict';

  var config = null;

  function msgBox(el) {
    var box = el && el.closest ? el.closest('section, .panel, form') : null;
    while (box) {
      var m = box.querySelector('[data-msg]');
      if (m) return m;
      box = box.parentElement ? box.parentElement.closest('section, .panel') : null;
    }
    return document.querySelector('[data-msg]');
  }
  function say(el, text, tone) {
    var m = msgBox(el);
    if (!m) return;
    m.textContent = text || '';
    m.className = 'msg' + (tone ? ' ' + tone : '');
  }

  function toHex(bytes) {
    var hex = '0x';
    for (var i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
    return hex;
  }
  function textHex(text) {
    return toHex(new TextEncoder().encode(text));
  }

  async function api(method, url, body) {
    var res = await fetch(url, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || 'Something went wrong (' + res.status + ').');
    return data;
  }

  function friendly(err) {
    if (!err) return 'Something went wrong.';
    if (err.code === 4001 || /reject|denied|cancel/i.test(err.message || '')) return 'Cancelled in the wallet.';
    return err.message || String(err);
  }

  // ---------- EVM ----------

  function evm() {
    if (!window.ethereum) throw new Error('No EVM wallet found. Open this page in a browser with a wallet such as MetaMask or Rabby.');
    return window.ethereum;
  }

  async function getConfig() {
    if (!config) config = await api('GET', '/api/config');
    return config;
  }

  async function ensureChain() {
    var c = await getConfig();
    var want = '0x' + Number(c.chainId).toString(16);
    var have = await evm().request({ method: 'eth_chainId' });
    if (String(have).toLowerCase() === want) return;
    try {
      await evm().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] });
    } catch (err) {
      if (err && (err.code === 4902 || /unrecognized|not added/i.test(err.message || ''))) {
        await evm().request({
          method: 'wallet_addEthereumChain',
          params: [{ chainId: want, chainName: c.chainName, rpcUrls: [c.rpcUrl], nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, blockExplorerUrls: [c.explorerUrl] }],
        });
      } else throw err;
    }
  }

  async function account() {
    var accounts = await evm().request({ method: 'eth_requestAccounts' });
    if (!accounts || !accounts[0]) throw new Error('The wallet did not share an account.');
    return accounts[0];
  }

  async function signIn(el) {
    try {
      say(el, 'Waiting for your wallet…');
      var address = await account();
      var ch = await api('POST', '/api/auth/nonce', { kind: 'evm', address: address });
      var signature = await evm().request({ method: 'personal_sign', params: [textHex(ch.message), address] });
      await api('POST', '/api/auth/verify', { nonce: ch.nonce, signature: signature });
      afterLogin(el);
    } catch (err) {
      say(el, friendly(err), 'bad');
    }
  }

  // ---------- Solana ----------

  function sol() {
    var p = (window.phantom && window.phantom.solana) || window.solana || window.solflare;
    if (!p) throw new Error('No Solana wallet found. Open this page in a browser with Phantom or Solflare.');
    return p;
  }
  async function solConnect() {
    var p = sol();
    var r = await p.connect();
    var key = (r && r.publicKey) || p.publicKey;
    return key.toString();
  }
  async function solSign(text) {
    var r = await sol().signMessage(new TextEncoder().encode(text), 'utf8');
    return toHex(r.signature || r);
  }

  async function signInSolana(el) {
    try {
      say(el, 'Waiting for your Solana wallet…');
      var address = await solConnect();
      var ch = await api('POST', '/api/auth/nonce', { kind: 'sol', address: address });
      var signature = await solSign(ch.message);
      await api('POST', '/api/auth/verify', { nonce: ch.nonce, signature: signature });
      afterLogin(el);
    } catch (err) {
      say(el, friendly(err), 'bad');
    }
  }


  // ---------- passkeys and passwords ----------

  function afterLogin(el) {
    var box = el.closest('[data-next]');
    var next = box ? box.getAttribute('data-next') : null;
    if (next) location.href = next;
    else location.reload();
  }

  function webauthn() {
    if (!window.SimpleWebAuthnBrowser || !window.PublicKeyCredential) throw new Error('This browser does not support passkeys. Use a password or your wallet instead.');
    return window.SimpleWebAuthnBrowser;
  }

  async function passkeyLogin(el) {
    try {
      var wa = webauthn();
      say(el, 'Waiting for your passkey…');
      var o = await api('POST', '/api/auth/passkey/options', {});
      var response = await wa.startAuthentication({ optionsJSON: o.options });
      await api('POST', '/api/auth/passkey/verify', { challengeId: o.challengeId, response: response });
      afterLogin(el);
    } catch (err) {
      say(el, err && err.name === 'NotAllowedError' ? 'Cancelled, or no passkey for AlterEgo on this device.' : friendly(err), 'bad');
    }
  }

  async function addPasskey(form) {
    try {
      var wa = webauthn();
      say(form, 'Follow your device\'s prompt…');
      var o = await api('POST', '/api/passkeys/options', {});
      var response = await wa.startRegistration({ optionsJSON: o.options });
      await api('POST', '/api/passkeys/register', { challengeId: o.challengeId, response: response, name: new FormData(form).get('name') || '' });
      location.reload();
    } catch (err) {
      say(form, err && err.name === 'InvalidStateError' ? 'This device already has a passkey for your entry.' : err && err.name === 'NotAllowedError' ? 'Cancelled.' : friendly(err), 'bad');
    }
  }

  // ---------- signing parts of a request ----------

  async function signPart(el, id, key, expect) {
    var part = await api('GET', '/api/requests/' + encodeURIComponent(id) + '/parts/' + encodeURIComponent(key));
    if (part.kind === 'solana') {
      say(el, 'Sign with your Solana wallet…');
      var addr = await solConnect();
      if (part.who && part.who.solana && part.who.solana !== addr) throw new Error('Switch your Solana wallet to ' + part.who.solana + ' and try again.');
      var ssig = await solSign(part.text);
      return api('POST', '/api/requests/' + encodeURIComponent(id) + '/parts/' + encodeURIComponent(key), { signer: addr, signature: ssig });
    }
    say(el, 'Waiting for your wallet…');
    await ensureChain();
    var who = await account();
    var want = expect || (part.who && part.who.address);
    if (want && who.toLowerCase() !== want.toLowerCase()) {
      throw new Error('Switch your wallet to ' + want + ', then press Sign again.');
    }
    var signature = await evm().request({ method: 'eth_signTypedData_v4', params: [who, JSON.stringify(part.typedData)] });
    say(el, 'Checking the signature…');
    return api('POST', '/api/requests/' + encodeURIComponent(id) + '/parts/' + encodeURIComponent(key), { signer: who, signature: signature });
  }

  function afterSign(el, out, fallbackUrl) {
    if (out && out.status === 'done') say(el, 'Done. Updating…', 'good');
    var url = (out && out.url) || fallbackUrl;
    if (url && location.pathname !== url) location.href = url;
    else location.reload();
  }

  function fieldsFromData(el) {
    var body = {};
    for (var i = 0; i < el.attributes.length; i++) {
      var a = el.attributes[i];
      if (a.name.indexOf('data-field-') === 0) body[a.name.slice(11)] = a.value;
    }
    return body;
  }
  function fieldsFromForm(form) {
    var body = {};
    new FormData(form).forEach(function (v, k) { body[k] = v; });
    return body;
  }

  async function startAndSign(el, endpoint, body) {
    var confirmText = el.getAttribute('data-confirm');
    if (confirmText && !window.confirm(confirmText)) return;
    el.setAttribute('aria-busy', 'true');
    try {
      say(el, 'Preparing…');
      var created = await api('POST', endpoint, body);
      if (created.reload) return location.reload();
      if (created.sign) {
        var out = await signPart(el, created.id, created.sign);
        return afterSign(el, out, created.url);
      }
      location.href = created.url || location.href;
    } catch (err) {
      say(el, friendly(err), 'bad');
    } finally {
      el.removeAttribute('aria-busy');
    }
  }

  async function linkSolana(el) {
    try {
      say(el, 'Connect the Solana wallet you want to link…');
      var addr = await solConnect();
      var created = await api('POST', '/api/solana/link', { solana: addr });
      say(el, 'Sign with your Solana wallet…');
      var ssig = await solSign(created.solanaText);
      await api('POST', '/api/requests/' + created.id + '/parts/solana', { signer: addr, signature: ssig });
      say(el, 'Now sign with one of your EVM wallets…');
      var out = await signPart(el, created.id, 'member');
      afterSign(el, out, created.url);
    } catch (err) {
      say(el, friendly(err), 'bad');
    }
  }

  // ---------- wiring ----------

  document.addEventListener('click', function (event) {
    var el = event.target.closest('[data-action]');
    if (!el || el.tagName === 'FORM') return;
    var action = el.getAttribute('data-action');
    if (action === 'signin') return signIn(el);
    if (action === 'signin-solana') return signInSolana(el);
    if (action === 'signout') {
      return api('POST', '/api/auth/logout', {}).finally(function () { location.reload(); });
    }
    if (action === 'link-solana') return linkSolana(el);
    if (action === 'passkey-login') return passkeyLogin(el);
    if (action === 'start') return startAndSign(el, el.getAttribute('data-endpoint'), fieldsFromData(el));
    if (action === 'post') {
      var c = el.getAttribute('data-confirm');
      if (c && !window.confirm(c)) return;
      say(el, 'Working…');
      return api('POST', el.getAttribute('data-endpoint'), fieldsFromData(el))
        .then(function (out) { if (out.url) location.href = out.url; else location.reload(); })
        .catch(function (err) { say(el, friendly(err), 'bad'); });
    }
    if (action === 'sign') {
      return signPart(el, el.getAttribute('data-request'), el.getAttribute('data-part'), el.getAttribute('data-expect'))
        .then(function (out) { afterSign(el, out); })
        .catch(function (err) { say(el, friendly(err), 'bad'); });
    }
    if (action === 'sign-solana') {
      return signPart(el, el.getAttribute('data-request'), el.getAttribute('data-part'))
        .then(function (out) { afterSign(el, out); })
        .catch(function (err) { say(el, friendly(err), 'bad'); });
    }
    if (action === 'copy') {
      var target = document.getElementById(el.getAttribute('data-target'));
      var text = target ? target.textContent : '';
      var done = function () { el.textContent = 'Copied'; setTimeout(function () { el.textContent = 'Copy'; }, 2000); };
      if (navigator.clipboard) return navigator.clipboard.writeText(text).then(done).catch(function () { say(el, 'Select the text and copy it.', 'bad'); });
      return say(el, 'Select the text and copy it.', 'bad');
    }
    if (action === 'app-secret') {
      var conf = el.getAttribute('data-confirm');
      if (conf && !window.confirm(conf)) return;
      return api('POST', el.getAttribute('data-endpoint'), {})
        .then(function (out) {
          var box = el.closest('[data-secret-box]');
          box.textContent = '';
          var c = document.createElement('code');
          c.textContent = out.secret;
          var note = document.createElement('p');
          note.className = 'small warn';
          note.textContent = 'Copy this now and put it in your app\u2019s secrets. It won\u2019t be shown again.';
          box.appendChild(c);
          box.appendChild(note);
        })
        .catch(function (err) { say(el, friendly(err), 'bad'); });
    }
    if (action === 'cancel') {
      if (!window.confirm(el.getAttribute('data-confirm') || 'Cancel?')) return;
      return api('POST', '/api/requests/' + el.getAttribute('data-request') + '/cancel', {})
        .then(function () { location.reload(); })
        .catch(function (err) { say(el, friendly(err), 'bad'); });
    }
  });

  // A link to a question (#invitation) opens it.
  function openTarget() {
    var id = decodeURIComponent(location.hash.slice(1));
    var el = id && document.getElementById(id);
    if (el && el.tagName === 'DETAILS') el.open = true;
  }
  window.addEventListener('hashchange', openTarget);
  document.addEventListener('DOMContentLoaded', openTarget);

  document.addEventListener('submit', function (event) {
    var form = event.target;
    var action = form.getAttribute('data-action');
    if (!action) return;
    event.preventDefault();
    if (action === 'start-form') return startAndSign(form, form.getAttribute('data-endpoint'), fieldsFromForm(form));
    if (action === 'add-passkey') return addPasskey(form);
    if (action === 'password-login') {
      say(form, 'Checking…');
      return api('POST', '/api/auth/password', fieldsFromForm(form))
        .then(function () { afterLogin(form); })
        .catch(function (err) { say(form, friendly(err), 'bad'); });
    }
    if (action === 'password-start') {
      say(form, 'Saving…');
      return api('POST', '/api/password/start', fieldsFromForm(form))
        .then(function (out) {
          var box = document.querySelector('[data-totp]');
          box.querySelector('[data-qr]').innerHTML = out.qr;
          box.querySelector('[data-secret]').textContent = out.secret;
          box.hidden = false;
          form.hidden = true;
          say(form, '');
          box.querySelector('input').focus();
        })
        .catch(function (err) { say(form, friendly(err), 'bad'); });
    }
    if (action === 'password-confirm') {
      say(form, 'Checking the code…');
      return api('POST', '/api/password/confirm', fieldsFromForm(form))
        .then(function () { location.reload(); })
        .catch(function (err) { say(form, friendly(err), 'bad'); });
    }
    if (action === 'post-form') {
      var body = fieldsFromForm(form);
      if (event.submitter && event.submitter.name) body[event.submitter.name] = event.submitter.value;
      say(form, 'Working…');
      return api('POST', form.getAttribute('data-endpoint'), body)
        .then(function (out) { if (out.url) location.href = out.url; else location.reload(); })
        .catch(function (err) { say(form, friendly(err), 'bad'); });
    }
    if (action === 'standing-then-sign') {
      var id = form.getAttribute('data-request');
      var part = form.getAttribute('data-part');
      say(form, 'Preparing…');
      return api('POST', '/api/office/requests/' + encodeURIComponent(id) + '/standing', { standing: Number(new FormData(form).get('standing')) })
        .then(function () { return signPart(form, id, part); })
        .then(function (out) { afterSign(form, out); })
        .catch(function (err) { say(form, friendly(err), 'bad'); });
    }
  });
})();
