/* Fintrack bank link
   A small private server between Fintrack and your bank. It runs in your own Cloudflare account and can only read:
   there is no code here that can start a payment. Balances and bookings pass straight through and are never stored.
   What it does keep, in one private storage object inside the EU, is your Enable Banking key and the list of linked accounts. */

const API = 'https://api.enablebanking.com';
const BANKS = ['ING', 'Revolut'];
const DAY = 86400000;
const enc = new TextEncoder();

const b64u = buf => btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));

export default {
  async fetch(req, env) {
    const ns = env.REGION ? env.LINK.jurisdiction(env.REGION) : env.LINK;
    return ns.get(ns.idFromName('me')).fetch(req);
  }
};

class Problem extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

/* The key file from Enable Banking, as raw PKCS8. An older "RSA PRIVATE KEY" file is wrapped so it works too. */
function keyBytes(pem) {
  const text = String(pem).replace(/\\n/g, '\n'), old = /BEGIN RSA PRIVATE KEY/.test(text);
  if (!old && !/BEGIN PRIVATE KEY/.test(text)) throw new Problem(400, 'BAD_KEY', 'This is not the private key file. Choose the .pem file that Enable Banking downloaded to your computer.');
  let der; try { der = unb64(text.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')); } catch (e) { throw new Problem(400, 'BAD_KEY', 'The key file is damaged.'); }
  if (!old) return der;
  const len = n => n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255], tlv = (t, b) => [t].concat(len(b.length), b);
  return new Uint8Array(tlv(0x30, [2, 1, 0, 0x30, 13, 6, 9, 42, 134, 72, 134, 247, 13, 1, 1, 1, 5, 0].concat(tlv(4, Array.from(der)))));
}

export class BankLink {
  constructor(ctx, env) { this.store = ctx.storage; this.env = env; this.jwt = null; }

  async fetch(req) {
    const url = new URL(req.url), site = this.env.SITE, from = req.headers.get('Origin');
    const cors = from === site ? { 'Access-Control-Allow-Origin': site, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '86400', 'Vary': 'Origin' } : { 'Vary': 'Origin' };
    const json = (o, status) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const path = req.method + ' ' + url.pathname;
    try {
      if (path === 'GET /') return this.page('Fintrack bank link', '<p>The server is running. Copy the address of this page into Fintrack.</p>');
      if (path === 'GET /setup') return this.setupPage(url);
      if (path === 'GET /privacy' || path === 'GET /terms') return this.page('Private use only', '<p>This application reads the bank accounts of its owner for the owner’s own budget. Nobody else uses it. Balances and bookings are passed to the owner’s own device and are not stored on this server or shared with anyone.</p>');
      if (path === 'GET /callback') return await this.callback(url, req);

      if (!(await this.allowed(req))) throw new Problem(401, 'WRONG_CODE', 'The Fintrack code does not match the one on the server.');
      if (path === 'POST /key') return json(await this.saveKey(await req.json(), url));
      if (path === 'GET /status') return json(await this.status());
      if (path === 'POST /connect') return json(await this.connect(await req.json(), url, req));
      if (path === 'POST /forget') return json(await this.forget(await req.json()));
      if (path === 'GET /balances' || path === 'GET /transactions') return json(await this.read(url, req));
      throw new Problem(404, 'NOT_FOUND', 'Unknown address.');
    } catch (e) {
      const known = e instanceof Problem;
      if (path === 'GET /callback') return this.page('That did not work', '<p>' + esc(known ? e.message : 'Something went wrong. Try to connect again from Fintrack.') + '</p>' + this.back(), known ? e.status : 500);
      return json({ error: known ? e.code : 'SERVER_ERROR', message: known ? e.message : 'Something went wrong on the server.' }, known ? e.status : 500);
    }
  }

  /* ---- who may ask ---- */
  code() {
    const c = String(this.env.FINTRACK_CODE || '').trim();
    if (!/^[\w-]{40,}$/.test(c)) throw new Problem(503, 'NO_CODE', 'The server has no Fintrack code yet. Set FINTRACK_CODE in Cloudflare.');
    return c;
  }
  async allowed(req) {
    const given = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''), hash = s => crypto.subtle.digest('SHA-256', enc.encode(s));
    const [a, b] = (await Promise.all([hash(given), hash(this.code())])).map(x => new Uint8Array(x));
    let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
  }
  hmac() { return crypto.subtle.importKey('raw', enc.encode('state|' + this.code()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']); }

  /* ---- Enable Banking ---- */
  async token(cfg) {
    const c = cfg || await this.store.get('cfg');
    if (!c) throw new Problem(409, 'NO_KEY', 'The Enable Banking key is not on the server yet.');
    if (!cfg && this.jwt && this.jwt.until > Date.now()) return this.jwt.value;
    let key; try { key = await crypto.subtle.importKey('pkcs8', keyBytes(c.pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']); }
    catch (e) { if (e instanceof Problem) throw e; throw new Problem(400, 'BAD_KEY', 'The key file could not be read.'); }
    const now = Math.floor(Date.now() / 1000), part = o => b64u(enc.encode(JSON.stringify(o)));
    const head = part({ typ: 'JWT', alg: 'RS256', kid: c.app }) + '.' + part({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: now, exp: now + 3600 });
    const value = head + '.' + b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(head)));
    if (!cfg) this.jwt = { value, until: Date.now() + 50 * 60000 };
    return value;
  }
  async api(path, opt) {
    const o = opt || {}, h = { Authorization: 'Bearer ' + (await this.token(o.cfg)) };
    if (o.body) h['Content-Type'] = 'application/json';
    /* the owner is there and asked for this, which is what these headers tell the bank */
    if (o.req) [['Psu-Ip-Address', 'CF-Connecting-IP'], ['Psu-User-Agent', 'User-Agent'], ['Psu-Accept-Language', 'Accept-Language']].forEach(p => { const v = o.req.headers.get(p[1]); if (v) h[p[0]] = v; });
    let r; try { r = await fetch((this.env.API_BASE || API) + path, { method: o.method || 'GET', headers: h, body: o.body ? JSON.stringify(o.body) : undefined, signal: AbortSignal.timeout(45000) }); }
    catch (e) { throw new Problem(504, 'TIMEOUT', 'The bank did not answer in time. Try again in a minute.'); }
    const text = await r.text(); if (r.ok) return text;
    let b = {}; try { b = JSON.parse(text); } catch (e) {}
    const code = typeof b.error === 'string' && b.error ? b.error : r.status === 401 || r.status === 403 ? 'UNAUTHORIZED_ACCESS' : r.status === 429 ? 'ASPSP_RATE_LIMIT_EXCEEDED' : 'HTTP_' + r.status;
    throw new Problem(r.status >= 500 ? 502 : r.status === 401 ? 403 : r.status, code, String(b.message || 'Enable Banking answered with an error.').slice(0, 300));
  }

  async saveKey(b, url) {
    const app = String(b.app || '').trim(), pem = String(b.pem || '');
    if (!/^[0-9a-f-]{30,40}$/i.test(app)) throw new Problem(400, 'BAD_APP', 'The application ID looks like 1a2b3c4d-1234-1234-1234-1234567890ab. You find it in the Enable Banking control panel.');
    const a = JSON.parse(await this.api('/application', { cfg: { app, pem } }));
    const old = await this.store.get('cfg'); if (old && old.app !== app) await this.store.delete('links');
    await this.store.put('cfg', { app, pem }); this.jwt = null;
    return this.appInfo(a, url.origin);
  }
  appInfo(a, origin) { return { name: a.name || '', active: a.active !== false, production: String(a.environment || '').toUpperCase() !== 'SANDBOX', redirect: !origin || (a.redirect_urls || []).indexOf(origin + '/callback') >= 0 }; }

  async links() { return (await this.store.get('links')) || []; }
  async status() {
    const cfg = await this.store.get('cfg'), now = Date.now();
    return { ready: !!cfg, banks: BANKS, links: (await this.links()).map(l => ({ id: l.id, bank: l.bank, since: l.since, until: l.until, expired: Date.parse(l.until) < now, accounts: l.accounts })) };
  }

  /* ---- linking a bank ---- */
  async connect(b, url, req) {
    const name = BANKS.filter(x => x === b.bank)[0]; if (!name) throw new Problem(400, 'BAD_BANK', 'Unknown bank.');
    const all = JSON.parse(await this.api('/aspsps?country=NL&psu_type=personal')).aspsps || [], bank = all.filter(x => x.name === name && x.country === 'NL')[0];
    if (!bank) throw new Problem(404, 'NO_BANK', name + ' is not on the Dutch list of Enable Banking right now.');
    const secs = Math.min(bank.maximum_consent_validity || 180 * 86400, 180 * 86400) - 600, until = new Date(Date.now() + secs * 1000).toISOString();
    const body = b64u(enc.encode(JSON.stringify({ b: name, x: Date.now() + 3600000, n: crypto.randomUUID().slice(0, 8) })));
    const state = body + '.' + b64u(await crypto.subtle.sign('HMAC', await this.hmac(), enc.encode(body)));
    const r = JSON.parse(await this.api('/auth', { method: 'POST', req, body: { access: { valid_until: until, balances: true, transactions: true }, aspsp: { name, country: 'NL' }, state, redirect_url: url.origin + '/callback', psu_type: 'personal' } }));
    if (!/^https:\/\//.test(r.url || '')) throw new Problem(502, 'NO_URL', 'Enable Banking gave no login page.');
    return { url: r.url };
  }
  async callback(url, req) {
    const q = url.searchParams, st = (q.get('state') || '').split('.');
    let s = null; try { if (await crypto.subtle.verify('HMAC', await this.hmac(), unb64(st[1] || ''), enc.encode(st[0]))) s = JSON.parse(new TextDecoder().decode(unb64(st[0]))); } catch (e) {}
    if (!s) throw new Problem(400, 'BAD_STATE', 'This page only works when you start in Fintrack.');
    if (s.x < Date.now()) throw new Problem(400, 'OLD_STATE', 'The login took longer than an hour. Start again in Fintrack.');
    if (q.get('error')) throw new Problem(400, 'DENIED', q.get('error') === 'access_denied' ? 'You cancelled at ' + s.b + '. Nothing was linked.' : s.b + ' answered: ' + (q.get('error_description') || q.get('error')));
    if (!q.get('code')) throw new Problem(400, 'NO_CODE', 'The bank sent no approval back. Start again in Fintrack.');
    const r = JSON.parse(await this.api('/sessions', { method: 'POST', req, body: { code: q.get('code') } }));
    const accounts = (r.accounts || []).filter(a => a && a.uid).map(a => ({ uid: a.uid, key: a.identification_hash || (a.account_id && a.account_id.iban) || a.uid, iban: (a.account_id && a.account_id.iban) || null, name: a.name || a.details || a.product || '', currency: a.currency || 'EUR' }));
    if (!accounts.length) throw new Problem(409, 'NO_ACCOUNTS', s.b + ' said yes, but no accounts came through. In the Enable Banking control panel, open your application, choose Link accounts, link ' + s.b + ' there and then connect again in Fintrack.');
    /* a renewed account replaces its old link, other accounts at the same bank stay */
    const fresh = {}; accounts.forEach(a => { fresh[a.key] = 1; });
    const keep = (await this.links()).map(l => ({ ...l, accounts: l.accounts.filter(a => !fresh[a.key]) })).filter(l => l.accounts.length);
    await this.store.put('links', keep.concat([{ id: r.session_id, bank: s.b, since: new Date().toISOString(), until: (r.access && r.access.valid_until) || new Date(Date.now() + 90 * DAY).toISOString(), accounts }]));
    return this.page(s.b + ' is linked', '<p>' + (accounts.length === 1 ? 'One account' : accounts.length + ' accounts') + ' can now be read by Fintrack.</p><p><b>Go back to Fintrack and press Sync now.</b> Do it within the hour: after that most banks only give the last 90 days.</p>' + this.back());
  }
  async forget(b) {
    const all = await this.links(), l = all.filter(x => x.id === b.id)[0]; if (!l) return { ok: true };
    try { await this.api('/sessions/' + encodeURIComponent(l.id), { method: 'DELETE' }); }
    catch (e) { if (!/SESSION|HTTP_404/.test(e.code || '')) throw e; }                       // already ended at the bank is fine
    await this.store.put('links', all.filter(x => x.id !== b.id)); return { ok: true };
  }

  /* ---- reading, only for accounts linked above ---- */
  async read(url, req) {
    const q = url.searchParams, uid = q.get('uid') || '', known = (await this.links()).some(l => l.accounts.some(a => a.uid === uid));
    if (!known) throw new Problem(404, 'UNKNOWN_ACCOUNT', 'This account is not linked.');
    const base = '/accounts/' + encodeURIComponent(uid);
    if (url.pathname === '/balances') return this.api(base + '/balances', { req });
    const p = new URLSearchParams(), from = q.get('from') || ''; if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Problem(400, 'BAD_DATE', 'A start date is needed.');
    p.set('date_from', from); p.set('transaction_status', 'BOOK'); if (q.get('longest')) p.set('strategy', 'longest'); if (q.get('next')) p.set('continuation_key', q.get('next'));
    return this.api(base + '/transactions?' + p, { req });
  }

  /* ---- pages ---- */
  back() { return '<p><a href="' + esc(this.env.APP_URL) + '">Open Fintrack</a></p>'; }
  page(title, body, status, script) {
    const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
    return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title><style nonce="' + nonce + '">' + CSS + '</style><main><h1>' + esc(title) + '</h1>' + body + '</main>' + (script ? '<script nonce="' + nonce + '">' + script + '</script>' : '') + '</html>',
      { status: status || 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" } });
  }
  setupPage(url) {
    const copy = (label, v) => '<div class="c"><span>' + label + '</span><code>' + esc(v) + '</code><button type="button" data-copy="' + esc(v) + '">Copy</button></div>';
    return this.page('Add your Enable Banking key', '<p>Register your application at Enable Banking with these three addresses.</p>' + copy('Redirect URL', url.origin + '/callback') + copy('Privacy policy URL', url.origin + '/privacy') + copy('Terms of service URL', url.origin + '/terms')
      + '<p>Then choose the .pem file it downloads. The file goes to this server of yours and nowhere else.</p><label>Key file<input type="file" id="f" accept=".pem,.key,.txt"></label><label>Application ID<input id="a" autocomplete="off" spellcheck="false" placeholder="filled in from the file name"></label><label id="cl">Fintrack code<input id="c" type="password" autocomplete="off"></label><button id="s" class="go" type="button">Save key</button><p id="m" role="status"></p>', 200, SETUP);
  }
}

const CSS = '[hidden]{display:none!important}body{margin:0;background:#F4EEE2;color:#2B211B;font:16px/1.55 system-ui,sans-serif}main{max-width:560px;margin:0 auto;padding:40px 20px}h1{font-size:26px;line-height:1.2}a{color:#4A1F1A}label{display:block;margin:16px 0;font-weight:600}input{display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:11px;border:1px solid #CFC4AE;border-radius:9px;background:#fff;color:inherit;font:inherit}button{font:inherit;padding:8px 13px;border:1px solid #CFC4AE;border-radius:9px;background:#fff;color:inherit;cursor:pointer}.go{background:#4A1F1A;color:#fff;border-color:#4A1F1A;padding:12px 20px}.c{display:grid;grid-template-columns:1fr auto;gap:4px 10px;align-items:center;padding:10px 0;border-bottom:1px solid #DDD2BD}.c span{grid-column:1/3;font-size:14px}.c code{overflow-wrap:anywhere}.bad{color:#A3261C}.ok{color:#3F6B2A}:focus-visible{outline:2px solid #2F5D8A;outline-offset:2px}@media(prefers-color-scheme:dark){body{background:#1B1614;color:#EDE4D6}a{color:#E8B48C}input,button{background:#2A2320;border-color:#4A403A}.go{background:#E8B48C;color:#1B1614;border-color:#E8B48C}.c{border-color:#3A312C}.bad{color:#FF9A8C}.ok{color:#A9CF8E}}';

const SETUP = `var $=function(i){return document.getElementById(i)},m=$('m'),say=function(t,c){m.textContent=t;m.className=c||''};
if(location.hash.length>20){$('c').value=decodeURIComponent(location.hash.slice(1));$('cl').hidden=true;history.replaceState(null,'',location.pathname)}
document.querySelectorAll('[data-copy]').forEach(function(b){b.onclick=function(){navigator.clipboard.writeText(b.dataset.copy).then(function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy'},1500)})}});
$('f').onchange=function(){var f=$('f').files[0],x=f&&f.name.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);if(x)$('a').value=x[0]};
$('s').onclick=function(){var f=$('f').files[0];if(!f)return say('Choose the key file first.','bad');say('Checking with Enable Banking');$('s').disabled=true;
f.text().then(function(t){return fetch('/key',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+$('c').value.trim()},body:JSON.stringify({app:$('a').value,pem:t})})}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message);return j})}).then(function(j){
if(!j.production)say('The key works, but this is a sandbox application. Register one for production instead.','bad');else if(!j.redirect)say('The key works, but the redirect URL is missing in your application. Add the address above at Enable Banking.','bad');else if(!j.active)say('The key works. One thing left: at Enable Banking choose Link accounts for this application and link ING and Revolut. Then go back to Fintrack.','ok');else say('All set. Go back to Fintrack and connect your bank.','ok')}).catch(function(e){say(e.message||'That did not work.','bad')}).then(function(){$('s').disabled=false})}`;
