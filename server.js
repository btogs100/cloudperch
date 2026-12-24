const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const UserToken = require('xal-node/dist/lib/tokens/usertoken').default;
const { Msal, TokenStore } = require('xal-node');

const PASS = process.env.APP_PASSCODE || '';
if (process.env.NODE_ENV === 'production' && PASS.length < 8) {
  throw new Error('Set APP_PASSCODE (8+ characters) before deploying.');
}

// Sign-in is remembered in an encrypted, HttpOnly cookie, so it survives server restarts.
function secret() {
  const set = process.env.SESSION_SECRET || PASS;
  if (set) return set;
  const file = path.join(__dirname, '.secret'); // local use without a passcode
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8');
}
const KEY = crypto.scryptSync(secret(), 'cloudperch-cookie', 32);
const DAYS30 = 30 * 864e5;
function seal(data) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(JSON.stringify(data)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}
function unseal(text) {
  try {
    const b = Buffer.from(text, 'base64url'), d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(b.subarray(12, 28));
    const data = JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]));
    return data.until > Date.now() ? data : null;
  } catch { return null; }
}
const cookie = (req, name) => new RegExp(`(?:^|; )${name}=([\\w-]+)`).exec(req.headers.cookie || '')?.[1];
const options = req => ({ httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: DAYS30 });

function restore(req, res) {
  const data = unseal(cookie(req, 'cpk') || '');
  if (!data) return;
  const store = new MemoryStore();
  store.setUserToken(new UserToken({ refresh_token: data.refresh, expires_in: 0 }));
  const id = sid(req) || crypto.randomBytes(32).toString('hex');
  const s = { msal: new Msal(store), store, signedIn: true };
  sessions.set(id, s);
  res.cookie('cp', id, options(req));
  return s;
}

// Microsoft can issue a new refresh token at any time, so save the latest one with each reply.
function remember(req, res) {
  const json = res.json.bind(res);
  res.json = body => {
    const refresh = req.s.signedIn && sessions.has(sid(req)) && req.s.store?.getUserToken()?.data.refresh_token;
    if (refresh) res.cookie('cpk', seal({ refresh, until: Date.now() + DAYS30 }), options(req));
    return json(body);
  };
}

class MemoryStore extends TokenStore { load() { return true; } save() {} removeAll() { this._userToken = undefined; } }
const sessions = new Map();
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/player.js', (req, res) => res.sendFile(require.resolve('xbox-xcloud-player/dist/assets/xCloudPlayer.min.js')));

const sid = req => /(?:^|; )cp=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(err => {
  console.error(req.path, err.status || '', err.message); // never log tokens or bodies
  res.status(err.status || 502).json({ error: err.status ? err.message : 'Xbox did not accept the request. Try again, or sign out and back in.' });
});

let attempts = 0;
setInterval(() => { attempts = 0; }, 60000).unref();
app.post('/api/unlock', wrap((req, res) => {
  if (++attempts > 10) throw fail(429, 'Too many tries. Wait a minute.');
  const hash = v => crypto.createHash('sha256').update(String(v)).digest();
  if (!crypto.timingSafeEqual(hash(req.body.passcode || ''), hash(PASS))) throw fail(401, 'Wrong passcode.');
  const id = crypto.randomBytes(32).toString('hex');
  sessions.set(id, {});
  res.cookie('cp', id, options(req)).json({ ok: true });
}));

app.use('/api', wrap((req, res, next) => {
  req.s = sessions.get(sid(req)) || restore(req, res);
  if (!req.s) throw fail(401, 'Locked');
  if (req.path !== '/signout') remember(req, res);
  next();
}));

app.get('/api/status', (req, res) => res.json({ signedIn: !!req.s.signedIn, code: req.s.code, error: req.s.authError }));

app.post('/api/signin', wrap(async (req, res) => {
  const s = req.s;
  s.store = new MemoryStore();
  s.msal = new Msal(s.store);
  const d = await s.msal.doDeviceCodeAuth();
  s.code = { userCode: d.user_code, url: d.verification_uri };
  s.signedIn = false; s.authError = undefined;
  const msal = s.msal;
  msal.doPollForDeviceCodeAuth(d.device_code, d.expires_in * 1000)
    .then(() => { if (s.msal === msal) { s.signedIn = true; s.code = undefined; } })
    .catch(() => { if (s.msal === msal) { s.code = undefined; s.authError = 'The sign-in code expired. Start again.'; } });
  res.json(s.code);
}));

app.post('/api/signout', (req, res) => { sessions.delete(sid(req)); res.clearCookie('cp').clearCookie('cpk').json({ ok: true }); });

async function host(s, kind) {
  if (!s.signedIn) throw fail(401, 'Sign in with Microsoft first.');
  if (!s.tokens || s.tokens.xHomeToken.getSecondsValid() < 60) s.tokens = await s.msal.getStreamingTokens();
  const token = kind === 'home' ? s.tokens.xHomeToken : s.tokens.xCloudToken;
  if (!token) throw fail(403, 'Cloud gaming is not available for this account. Remote play may still work.');
  const region = token.getDefaultRegion() || token.getRegions()[0];
  return { host: region.baseUri, key: token.data.gsToken, region: region.name };
}

async function xbox(s, url, method = 'GET', body, kind = url.includes('/home') ? 'home' : 'cloud') {
  const { host: base, key } = await host(s, kind);
  for (let i = 0; i < 40; i++) {
    const r = await fetch(base + url, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json',
        'X-MS-Device-Info': JSON.stringify({ appInfo: { env: { clientAppId: 'Microsoft.GamingApp', clientAppType: 'native', clientSdkVersion: '8.5.2', httpEnvironment: 'prod' } },
          dev: { os: { name: 'Windows 11' }, hw: { make: 'Microsoft', model: 'Surface Pro' }, displayInfo: { dimensions: { widthInPixels: 1920, heightInPixels: 1080 } } } }) }
    });
    if (r.status === 204 && method === 'GET') { await new Promise(ok => setTimeout(ok, 750)); continue; }
    if (!r.ok) throw new Error(`Xbox ${method} ${r.status}`);
    const text = await r.text();
    try { return JSON.parse(text); } catch { return text; }
  }
  throw fail(504, 'Xbox took too long to answer.');
}

app.get('/api/games', wrap(async (req, res) => {
  const titles = (await xbox(req.s, '/v2/titles')).results.filter(t => t.details?.hasEntitlement && t.details.productId);
  const products = {};
  for (let i = 0; i < titles.length; i += 100) {
    const r = await fetch('https://catalog.gamepass.com/v3/products?market=US&language=en-US&hydration=RemoteHighSapphire0', {
      method: 'POST', body: JSON.stringify({ Products: titles.slice(i, i + 100).map(t => t.details.productId) }),
      headers: { 'Content-Type': 'application/json', 'ms-cv': '0', 'calling-app-name': 'Xbox Cloud Gaming Web', 'calling-app-version': '21.0.0' }
    });
    if (r.ok) Object.assign(products, (await r.json()).Products);
  }
  res.json(titles.map(t => {
    const p = products[t.details.productId] || {};
    const art = (p.Image_Poster || p.Image_Tile)?.URL;
    return { id: t.titleId, name: p.ProductTitle || t.titleId, art: art ? art.replace(/^\/\//, 'https://') : '' };
  }).sort((a, b) => a.name.localeCompare(b.name)));
}));

app.get('/api/consoles', wrap(async (req, res) => {
  const r = await xbox(req.s, '/v6/servers/home');
  res.json((r.results || []).map(c => ({ id: c.serverId, name: c.deviceName, type: c.consoleType, power: c.powerState })));
}));

app.get('/api/account', wrap(async (req, res) => {
  if (!req.s.signedIn) throw fail(401, 'Sign in with Microsoft first.');
  const t = await req.s.msal.getWebToken();
  const r = await fetch('https://profile.xboxlive.com/users/me/profile/settings?settings=Gamertag,Gamerscore,GameDisplayPicRaw', {
    headers: { Authorization: `XBL3.0 x=${t.data.DisplayClaims.xui[0].uhs};${t.data.Token}`, 'x-xbl-contract-version': '3' } });
  if (!r.ok) throw new Error('Profile ' + r.status);
  const p = Object.fromEntries((await r.json()).profileUsers[0].settings.map(x => [x.id, x.value]));
  const region = await host(req.s, 'cloud').then(h => h.region, () => null);
  res.json({ gamertag: p.Gamertag, score: p.Gamerscore, picture: p.GameDisplayPicRaw, cloudRegion: region });
}));

// Remote play away from home needs the address hidden inside Teredo IPv6 candidates.
function teredo(list) {
  return list.flatMap(c => {
    const ip = String(c.candidate).split(' ')[4] || '';
    if (!/^2001:0{0,4}:/.test(ip)) return [c];
    const [head, tail] = ip.split('::');
    const a = head.split(':'), b = tail ? tail.split(':') : [];
    const g = (tail === undefined ? a : [...a, ...Array(8 - a.length - b.length).fill('0'), ...b]).map(x => parseInt(x || '0', 16));
    const v4 = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].map(x => x ^ 255).join('.');
    const make = port => ({ ...c, candidate: `a=candidate:10 1 UDP 1 ${v4} ${port} typ host ` });
    return [make(9002), make(g[5] ^ 0xffff), c];
  });
}

const live = s => { if (!s.path) throw fail(409, 'No game is running.'); return '/' + s.path; };
async function stop(s) {
  const p = s.path;
  s.path = undefined;
  if (p) await xbox(s, '/' + p, 'DELETE');
}

app.post('/api/stream/start', wrap(async (req, res) => {
  const serverId = String(req.body.consoleId || ''), titleId = serverId ? '' : String(req.body.titleId || '');
  if (!/^[\w.-]{1,100}$/.test(serverId || titleId)) throw fail(400, 'Unknown game or console.');
  const kind = serverId ? 'home' : 'cloud';
  await stop(req.s).catch(() => {});
  const r = await xbox(req.s, `/v5/sessions/${kind}/play`, 'POST', { titleId, systemUpdateGroup: '', clientSessionId: '', serverId, fallbackRegionNames: [],
    settings: { nanoVersion: 'V3;WebrtcTransport.dll', enableTextToSpeech: false, highContrast: 0, locale: 'en-US', useIceConnection: false, timezoneOffsetMinutes: 0, sdkType: 'web', osName: 'windows' } });
  req.s.path = r.sessionPath; req.s.connected = false;
  res.json({ ok: true });
}));

app.get('/api/stream/state', wrap(async (req, res) => {
  const p = live(req.s);
  const r = await xbox(req.s, p + '/state');
  if (r.state === 'ReadyToConnect' && !req.s.connected) {
    req.s.connected = true;
    const t = await req.s.msal.getMsalToken();
    await xbox(req.s, p + '/connect', 'POST', { userToken: t.data.lpt });
  }
  res.json({ state: r.state });
}));

const range = (min, max) => ({ minVersion: min, maxVersion: max });
app.post('/api/stream/sdp', wrap(async (req, res) => {
  const p = live(req.s);
  const configuration = req.body.chat ? { isMediaStreamsChatRenegotiation: true } : {
    chatConfiguration: { bytesPerSample: 2, expectedClipDurationMs: 20, format: { codec: 'opus', container: 'webm' }, numChannels: 1, sampleFrequencyHz: 24000 },
    chat: range(1, 1), control: range(1, 3), input: range(1, 8), message: range(1, 1) };
  await xbox(req.s, p + '/sdp', 'POST', { messageType: 'offer', sdp: req.body.sdp, configuration });
  res.json(JSON.parse((await xbox(req.s, p + '/sdp')).exchangeResponse));
}));

app.post('/api/stream/ice', wrap(async (req, res) => {
  const p = live(req.s);
  await xbox(req.s, p + '/ice', 'POST', { messageType: 'iceCandidate', candidate: req.body.candidates });
  const found = Object.values(JSON.parse((await xbox(req.s, p + '/ice')).exchangeResponse));
  res.json(p.includes('/home/') ? teredo(found) : found);
}));

app.post('/api/stream/keepalive', wrap(async (req, res) => { await xbox(req.s, live(req.s) + '/keepalive', 'POST', {}); res.json({ ok: true }); }));
app.post('/api/stream/stop', wrap(async (req, res) => { await stop(req.s); res.json({ ok: true }); }));

app.listen(process.env.PORT || 3000, () => console.log('Cloudperch on port ' + (process.env.PORT || 3000)));
