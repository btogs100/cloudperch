const $ = id => document.getElementById(id);
const wait = ms => new Promise(ok => setTimeout(ok, ms));
const say = text => { $('msg').textContent = text || ''; };
const saved = key => { try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; } };
const save = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} };
let games = [], view = 'all', player, run = 0, keepalive;

async function api(url, body) {
  const r = await fetch('/api/' + url, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Request failed (' + r.status + ')');
  return data;
}
const show = id => ['lock', 'signin', 'library'].forEach(x => { $(x).hidden = x !== id; });

async function refresh() {
  let s;
  try { s = await api('status'); } catch (e) { show('lock'); return say(e.message === 'Locked' ? '' : e.message); }
  if (s.signedIn) {
    show('library'); say('Loading your games…');
    try { games = await api('games'); say(games.length ? '' : 'Xbox returned no playable cloud games for this account.'); render(); }
    catch (e) { say(e.message); render(); }
    return;
  }
  show('signin'); say(s.error);
  $('code').textContent = s.code?.userCode || '';
  $('link').textContent = s.code ? 'Enter this code at ' + s.code.url : '';
  if (s.code) { $('link').href = s.code.url; await wait(3000); return refresh(); }
}

let picked;
function select(g) {
  picked = g;
  const isFav = saved('fav').includes(g.id);
  $('title').textContent = g.name;
  $('backdrop').style.backgroundImage = g.art ? 'url(' + JSON.stringify(g.art) + ')' : 'none';
  $('fav').textContent = isFav ? 'Remove favorite' : 'Add favorite';
  document.querySelectorAll('.tile').forEach(t => t.classList.toggle('on', t.dataset.id === g.id));
}

function tile(g) {
  const b = document.createElement('button'), name = document.createElement('span');
  b.className = 'tile'; b.dataset.id = g.id; name.textContent = g.name;
  if (g.art) { const img = new Image(); img.src = g.art; img.alt = ''; img.loading = 'lazy'; b.append(img); }
  b.append(name);
  b.onclick = b.onfocus = () => select(g);
  b.ondblclick = () => launch(g);
  return b;
}

const el = (tag, text, props) => Object.assign(document.createElement(tag), { textContent: text || '' }, props);
const row = (label, action) => { const r = el('div', '', { className: 'row' }); r.append(el('span', label), action); return r; };

async function panel() {
  const at = view, box = $('panel'), put = (...n) => { if (view === at) box.replaceChildren(...n); };
  if (at === 'controls') return put(
    el('h2', 'Keyboard controls'), el('p', 'Used when no controller is connected and a game is set to "act as controller". Click a key, then press the new one. Esc cancels.'),
    ...ACTIONS.map(([id, label]) => {
      const b = el('button', keyName(keys[id]));
      b.onclick = () => {
        b.textContent = 'Press a key…';
        addEventListener('keydown', e => {
          e.preventDefault(); e.stopImmediatePropagation();
          if (e.code !== 'Escape') setKey(id, e.code);
          panel();
        }, { once: true, capture: true });
      };
      return row(label, b);
    }),
    el('button', 'Reset to defaults', { onclick: () => { resetKeys(); panel(); } }));
  put(el('p', 'Loading…'));
  try {
    if (at === 'remote') {
      const list = await api('consoles');
      put(el('h2', 'Your consoles'),
        ...(list.length ? list.map(c => row(c.name + ' (' + c.power + ')', el('button', 'Connect', { className: 'go', onclick: () => launch(c, true) })))
          : [el('p', 'No consoles found. On your Xbox, turn on remote features and sign in with this account.')]),
        el('button', 'Refresh', { onclick: panel }));
    } else {
      const a = await api('account');
      put(el('img', '', { src: a.picture || '', alt: '' }), el('h2', a.gamertag), el('p', 'Gamerscore: ' + a.score),
        el('p', a.cloudRegion ? 'Cloud gaming region: ' + a.cloudRegion : 'Cloud gaming is not available for this account.'),
        el('button', 'Sign out', { onclick: () => api('signout', {}).then(refresh).catch(e => say(e.message)) }));
    }
  } catch (e) { put(el('p', e.message)); }
}

function render() {
  const isPanel = ['remote', 'controls', 'account'].includes(view);
  $('panel').hidden = !isPanel; $('games').hidden = $('search').hidden = isPanel;
  if (isPanel) return panel();
  const favs = saved('fav'), q = $('search').value.toLowerCase();
  const recent = saved('recent').map(id => games.find(g => g.id === id)).filter(Boolean);
  let list = view === 'recent' ? recent : view === 'fav' ? games.filter(g => favs.includes(g.id)) : games;
  list = list.filter(g => g.name.toLowerCase().includes(q));
  $('recent').hidden = view !== 'all' || !!q || !recent.length;
  $('recentRow').replaceChildren(...recent.map(tile));
  $('grid').replaceChildren(...list.map(tile));
  $('heading').textContent = !list.length ? 'No games here yet' : view === 'fav' ? 'Favorites' : view === 'recent' ? 'Recently played' : 'All games';
  const first = list.includes(picked) ? picked : (view === 'all' && !q && recent[0]) || list[0];
  $('hero').hidden = !first;
  if (first) select(first);
}

$('play').onclick = () => picked && launch(picked);
$('fav').onclick = () => {
  const favs = saved('fav');
  save('fav', favs.includes(picked.id) ? favs.filter(x => x !== picked.id) : [...favs, picked.id]);
  render();
};

let playing;
function setMode(on) {
  nativeInput = on; held.clear();
  if (!on && document.pointerLockElement) document.exitPointerLock();
  $('mode').textContent = on ? 'Keys: keyboard and mouse' : 'Keys: act as controller';
  $('hint').textContent = on ? 'Click the video to capture the mouse.' : '';
}

async function launch(game, remote) {
  const me = ++run, status = t => { $('state').textContent = t; };
  playing = game.id; setMode(saved('native').includes(game.id));
  const check = () => { if (me !== run) throw new Error('cancelled'); };
  $('stage').hidden = false; status('Asking Xbox to start ' + game.name + '…');
  try {
    await api('stream/start', remote ? { consoleId: game.id } : { titleId: game.id }); check();
    for (let i = 0; ; i++) {
      const { state } = await api('stream/state'); check();
      if (state === 'Provisioned') break;
      if (state === 'Failed' || i > 600) throw new Error(remote ? 'Could not reach your console. Check that it is on or in sleep mode.' : 'Xbox could not start this game.');
      status(state === 'WaitingForResources' ? 'Waiting in the queue…' : 'Preparing your game…');
      await wait(1000);
    }
    player = new (xCloudPlayer.default || xCloudPlayer)('video', { input_driver: inputDriver(), input_mousekeyboard_config: { keymapping: {} },
      input_mousekeyboard: true, input_touch: navigator.maxTouchPoints > 0 });
    player.bind();
    player.setSdpHandler(async (_, offer) => player.setRemoteOffer((await api('stream/sdp', { sdp: offer.sdp, chat: true })).sdp));
    player.getEventBus().on('connectionstate', e => {
      if (me !== run) return;
      status(e.state === 'connected' ? game.name : 'Connection: ' + e.state);
      if (e.state === 'connected' && !remote) save('recent', [game.id, ...saved('recent').filter(x => x !== game.id)].slice(0, 12));
      if (e.state === 'failed') status('Connection lost. Leave the game and start it again.');
    });
    const offer = await player.createOffer();
    hookNative(player.getChannelProcessor('input'), $('video'));
    const answer = await api('stream/sdp', { sdp: offer.sdp }); check();
    player.setRemoteOffer(answer.sdp);
    await wait(1500); check();
    const candidates = Object.values(player.getIceCandidates()).map(c => ({ candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex }));
    const theirs = await api('stream/ice', { candidates }); check();
    player.setIceCandidates(theirs);
    keepalive = setInterval(() => api('stream/keepalive', {}).catch(() => status('Xbox stopped answering.')), 30000);
  } catch (e) { if (me === run) status(e.message); }
}

async function leave() {
  run++; clearInterval(keepalive); unhook();
  if (document.pointerLockElement) document.exitPointerLock();
  try { player?.close(); } catch {}
  player = undefined; $('video').replaceChildren(); $('stage').hidden = true;
  render();
  await api('stream/stop', {}).catch(e => say(e.message));
}

$('unlock').onclick = () => api('unlock', { passcode: $('pass').value }).then(refresh).catch(e => say(e.message));
$('start').onclick = () => api('signin', {}).then(refresh).catch(e => say(e.message));
$('stop').onclick = leave;
$('mode').onclick = () => {
  setMode(!nativeInput);
  const others = saved('native').filter(id => id !== playing);
  save('native', nativeInput ? [...others, playing] : others);
  $('mode').blur();
};
$('full').onclick = () => $('stage').requestFullscreen?.();
$('search').oninput = render;
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => {
  view = b.dataset.view;
  document.querySelectorAll('[data-view]').forEach(x => x.setAttribute('aria-pressed', x === b));
  render();
});
addEventListener('pagehide', () => { if (!$('stage').hidden) navigator.sendBeacon('/api/stream/stop'); });
setInterval(() => {
  const pad = [...navigator.getGamepads()].find(Boolean);
  $('pad').textContent = pad ? 'Controller: ' + pad.id.slice(0, 40) : 'Keyboard mode (no controller)';
}, 1000);
refresh();
