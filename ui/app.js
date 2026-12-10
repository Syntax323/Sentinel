// The interface. Everything it can do goes through window.wallet (see wallet-api.js),
// so the design can change without touching the Rust code that handles keys.
const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];
const api = window.wallet;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let info;
let balanceRequest = 0;
let leaving;
let trip = 0; // goes up on every move between screens, so a slow one can tell it is out of date

// ---- name and motto ----
const { name, motto } = window.BRAND;
document.title = name;
all('[data-brand]').forEach((el) => { el.textContent = name; });
document.querySelector('.motto').textContent = motto.join(' → ');
all('#ticker p').forEach((p) => { p.textContent = `${motto.join('  →  ')}  →  `.repeat(12); });

// ---- an address, drawn as blocks ----
// One cell per hex digit. The digit picks one of 4 shapes and 4 tones, so every digit looks different.
// With no address, the field is empty crosses.
function drawBlocks(canvas, address) {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (!w || !h) return;
  const dpr = devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const c = canvas.getContext('2d');
  c.scale(dpr, dpr);
  const cols = 8;
  const rows = 5;
  const gap = Math.max(3, Math.min(w / cols, h / rows) * 0.1);
  const s = Math.min((w + gap) / cols, (h + gap) / rows) - gap;
  const digits = /^0x[0-9a-f]{40}$/i.test(address) ? [...address.slice(2)].map((d) => parseInt(d, 16)) : null;
  const tones = ['#f1efe6', '#ff6a00', '#8d8992', '#4b4752'];
  for (let i = 0; i < cols * rows; i++) {
    // Empty crosses spread to fill the space; blocks stay packed.
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = digits ? col * (s + gap) : ((col + 0.5) * w) / cols - s / 2;
    const y = digits ? row * (s + gap) : ((row + 0.5) * h) / rows - s / 2;
    if (!digits) {
      c.fillStyle = '#77737c';
      const arm = Math.min(s * 0.28, 12);
      c.fillRect(x + s / 2 - arm, y + s / 2 - 0.5, arm * 2, 1);
      c.fillRect(x + s / 2 - 0.5, y + s / 2 - arm, 1, arm * 2);
      continue;
    }
    c.fillStyle = tones[digits[i] & 3];
    const shape = digits[i] >> 2;
    if (shape === 0) c.fillRect(x + s * 0.34, y + s * 0.34, s * 0.32, s * 0.32);
    if (shape === 1) c.fillRect(x, y + s / 2, s, s / 2);
    if (shape === 2) c.fillRect(x, y, s / 2, s);
    if (shape === 3) c.fillRect(x, y, s, s);
  }
}
function redraw() {
  drawBlocks($('field'), null);
  drawBlocks($('toblocks'), $('to').value.trim());
  all('[data-mine]').forEach((el) => drawBlocks(el, info?.address));
}
addEventListener('resize', redraw);

// ---- helpers ----
function say(text = '', ok = false) {
  $('message').textContent = text;
  $('message').className = ok ? 'ok' : '';
}

// Run an action with its button disabled, and show any error.
async function run(button, fn) {
  say();
  button.disabled = true;
  try { await fn(); } catch (e) { say(e.message); } finally { button.disabled = false; }
}
const onClick = (id, fn) => $(id).addEventListener('click', (e) => run(e.currentTarget, fn));
const onSubmit = (id, fn) => $(id).addEventListener('submit', (e) => {
  e.preventDefault();
  const button = e.currentTarget.querySelector('button:not([type=button])');
  if (!button.disabled) run(button, fn);
});

// ---- screens ----
function show(id) {
  clearTimeout(leaving);
  $('words').replaceChildren();
  all('input[type=password], textarea').forEach((f) => { f.value = ''; });
  say();
  const home = id === 'home';
  $('home').hidden = !home;
  $('gate').classList.toggle('leaving', home);
  $('gate').inert = home;
  if (home) {
    leaving = setTimeout(() => { $('gate').hidden = true; }, calm ? 0 : 400);
    openMenu();
    return;
  }
  $('gate').hidden = false;
  all('.screen').forEach((s) => { s.hidden = s.id !== id; });
  $('slab').scrollTop = 0;
  $(id).querySelector('input, textarea, button')?.focus();
  redraw();
}

const bars = all('nav button');
const wait = (ms) => new Promise((r) => { setTimeout(r, calm ? 0 : ms); });

function openMenu(focusOn = bars[0]) {
  trip++;
  stopLoader();
  all('.page').forEach((p) => { p.hidden = true; });
  $('menuback').hidden = true;
  bars.forEach((b, i) => { b.classList.remove('chosen'); b.style.setProperty('--d', i); });
  $('menu').className = 'enter';
  $('menu').hidden = false;
  focusOn.focus();
  redraw();
}

// The bars fly out, starting with the chosen one, then its page opens.
async function openPage(id) {
  const mine = ++trip;
  if (!$('menu').hidden) {
    const at = bars.findIndex((b) => b.dataset.page === id);
    bars.forEach((b, i) => { b.classList.toggle('chosen', i === at); b.style.setProperty('--d', Math.abs(i - at)); });
    $('menu').className = 'leave';
    await wait(460);
    if (mine !== trip) return;
    $('menu').hidden = true;
  }
  $('menuback').hidden = false;
  let problem;
  if (id === 'p-balance') problem = await loading('Checking your balance', refresh).catch((e) => e);
  if (mine !== trip) return;
  all('.page').forEach((p) => { p.hidden = (p.dataset.id || p.id) !== id; });
  const page = all('.page').find((p) => !p.hidden);
  page.scrollTop = 0;
  page.querySelector('input, select, button').focus();
  redraw();
  if (problem) say(problem.message);
}

// The loader covers real waiting only. It fills while a request runs and closes when the answer arrives.
let loaderTimer;
const cells = Array.from({ length: 28 }, () => document.createElement('i'));
$('loader').lastElementChild.append(...cells);
function stopLoader() {
  clearInterval(loaderTimer);
  $('loader').hidden = true;
}
async function loading(text, fn) {
  const mine = trip;
  let n = 0;
  cells.forEach((c) => { c.className = ''; });
  $('loader').firstElementChild.textContent = text;
  $('loader').hidden = false;
  clearInterval(loaderTimer);
  loaderTimer = setInterval(() => { if (n < 25) cells[n++].className = 'on'; }, 70);
  try {
    return await fn();
  } finally {
    if (mine === trip) {
      clearInterval(loaderTimer);
      cells.forEach((c) => { c.className = 'on'; });
      await wait(120);
      if (mine === trip) stopLoader();
    }
  }
}

bars.filter((b) => b.dataset.page).forEach((b) => b.addEventListener('click', () => { say(); openPage(b.dataset.page); }));
function backToMenu() {
  const open = all('.page').find((p) => !p.hidden);
  const id = open && (open.dataset.id || open.id);
  say();
  openMenu(bars.find((b) => b.dataset.page === id));
}
$('menuback').addEventListener('click', backToMenu);
addEventListener('keydown', (e) => {
  if ($('home').hidden) return;
  if (e.key === 'Escape' && $('menu').hidden) backToMenu();
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step || $('menu').hidden) return;
  e.preventDefault();
  bars[(bars.indexOf(document.activeElement) + step + bars.length) % bars.length].focus();
});

// ---- network and balance ----
const network = () => $('network').value;
const symbol = () => info.networks.find((n) => n.id === network()).symbol;

function setNetwork(id) {
  all('.netselect').forEach((s) => { s.value = id; });
  $('netlabel').textContent = info.networks.find((n) => n.id === id).name;
  $('netlabel').classList.toggle('test', id !== 'mainnet');
}
$('gatenet').addEventListener('change', (e) => setNetwork(e.target.value));
$('network').addEventListener('change', (e) => {
  say();
  setNetwork(e.target.value);
});

async function refresh() {
  const mine = ++balanceRequest;
  const unit = symbol();
  $('balance').className = $('balance').textContent = $('unit').textContent = '';
  try {
    const full = await api.balance(network());
    if (mine !== balanceRequest) return;
    const [whole, frac] = full.split('.');
    const short = `${whole}.${frac.slice(0, 6)}`;
    $('balance').textContent = short;
    $('balance').className = short.length > 6 ? 'long' : '';
    $('unit').textContent = unit;
    $('balance').title = full;
  } catch (e) {
    if (mine !== balanceRequest) return;
    $('balance').className = 'error';
    $('balance').textContent = 'Balance unavailable';
    throw e;
  }
}

function enterHome(state) {
  info = state;
  $('address').replaceChildren(...['0x', ...state.address.slice(2).match(/.{4}/g)].map((part) => {
    const span = document.createElement('span');
    span.textContent = part;
    return span;
  }));
  setNetwork(network());
  show('home');
}

// ---- set up ----
function addAccounts(list) {
  for (const a of list) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    Object.assign(radio, { type: 'radio', name: 'account', value: a.index });
    label.append(radio, `${a.index + 1}. ${a.address}`);
    $('accounts').append(label);
  }
}

function pickScreen(list, created) {
  $('accounts').replaceChildren();
  addAccounts(list);
  $('picktitle').textContent = created ? 'Your new wallet is ready' : 'Which account is yours?';
  $('pickhint').hidden = $('more').hidden = created;
  show('pick');
  if (!created) return;
  $('accounts').querySelector('input').checked = true;
  $('pw1').focus();
}

function showWords({ words, check }) {
  show('create');
  for (const w of words) {
    const li = document.createElement('li');
    li.textContent = w;
    $('words').append(li);
  }
  $('quiz').replaceChildren(...check.map((pos) => {
    const label = document.createElement('label');
    const tab = document.createElement('span');
    const input = document.createElement('input');
    tab.textContent = `Word ${pos + 1}`;
    Object.assign(input, { autocomplete: 'off', spellcheck: false });
    label.append(tab, input);
    return label;
  }));
}

onClick('gocreate', async () => showWords(await api.beginCreate()));
onClick('goimport', () => show('import'));
onClick('importback', () => show('start'));
onClick('createback', async () => { await api.cancelSetup(); show('start'); });
onClick('written', () => show('verify'));
onClick('showwords', async () => showWords(await api.createdWords()));
onSubmit('verify', async () => {
  const list = await api.confirmBackup([...$('quiz').querySelectorAll('input')].map((i) => i.value));
  $('quiz').replaceChildren();
  pickScreen(list, true);
});
onSubmit('import', async () => pickScreen(await api.beginImport($('phrase').value), false));
onClick('more', async () => addAccounts(await api.draftAccounts($('accounts').children.length)));
onClick('back', async () => { await api.cancelSetup(); show('start'); });
onSubmit('pick', async () => {
  const chosen = document.querySelector('input[name=account]:checked');
  if (!chosen) throw new Error('Pick the account that matches your current wallet.');
  if ($('pw1').value !== $('pw2').value) throw new Error('The passwords do not match.');
  enterHome(await api.finishSetup(Number(chosen.value), $('pw1').value));
});

// ---- unlock, lock, remove ----
onSubmit('unlock', async () => enterHome(await api.unlock($('pw').value)));
onClick('lock', () => api.lock());
async function remove() {
  if (!(await api.forget())) return;
  wipe();
  $('txs').replaceChildren();
  $('noactivity').hidden = false;
  show('start');
}
onClick('forget', remove);
onClick('remove', remove);

function wipe() {
  balanceRequest++;
  info.address = null;
  $('balance').textContent = $('balance').title = $('unit').textContent = $('address').textContent = '';
  trip++;
  stopLoader();
  $('sendform').reset();
  $('amount').disabled = false;
  $('quiz').replaceChildren();
}
api.onLocked(async () => {
  wipe();
  show((await api.state()).hasWallet ? 'unlock' : 'start');
});

// ---- everyday use ----
onClick('refresh', () => openPage('p-balance'));
onClick('copy', async () => { await api.copyAddress(); say('Address copied.', true); });
onClick('explore', () => api.openExplorer(network(), 'address', info.address));
$('to').addEventListener('input', redraw);
$('max').addEventListener('change', () => { $('amount').disabled = $('max').checked; });

onSubmit('sendform', async () => {
  const request = { network: network(), to: $('to').value.trim(), amount: $('amount').value.trim(), max: $('max').checked };
  const what = `${request.max ? 'Everything' : request.amount} ${symbol()} to ${request.to.slice(0, 8)}…${request.to.slice(-6)}`;
  const r = await loading('Preparing your transaction', () => api.send(request));
  if (r.status === 'cancelled') return say('Cancelled. Nothing was sent.', true);
  $('sendform').reset();
  $('amount').disabled = false;
  track(request.network, what, r);
  if (info.address && $('menu').hidden) openPage('p-activity');
});

function track(net, what, { hash, status }) {
  const row = document.createElement('li');
  const title = document.createElement('p');
  const state = document.createElement('p');
  const id = document.createElement('p');
  const link = document.createElement('button');
  title.textContent = what;
  state.className = 'status';
  state.textContent = status === 'unknown'
    ? 'The network did not answer, so this may or may not have gone through. Check Etherscan before trying again.'
    : 'Sent. Waiting for confirmation.';
  id.className = 'mono';
  id.textContent = hash;
  link.type = 'button';
  link.textContent = 'View on Etherscan';
  link.addEventListener('click', () => api.openExplorer(net, 'tx', hash).catch((e) => say(e.message)));
  row.append(title, state, id, link);
  $('txs').prepend(row);
  $('noactivity').hidden = true;
  const timer = setInterval(async () => {
    const s = await api.txStatus(net, hash).catch(() => 'pending');
    if (s === 'pending') return;
    clearInterval(timer);
    state.textContent = s === 'confirmed' ? 'Confirmed.' : 'Failed. The amount was not sent, but the fee was used.';
    if (!$('home').hidden && !$('p-balance').hidden) refresh().catch(() => {});
  }, 5000);
}

// ---- start ----
// The logo plays once. Any key or click skips it.
function boot() {
  return new Promise((done) => {
    const end = () => { clearTimeout(timer); removeEventListener('keydown', end); removeEventListener('pointerdown', end); done(); };
    const timer = setTimeout(end, calm ? 0 : 1700);
    addEventListener('keydown', end);
    addEventListener('pointerdown', end);
  });
}
Promise.all([api.state(), boot(), document.fonts.ready]).then(([s]) => {
  info = s;
  for (const n of s.networks) all('.netselect').forEach((sel) => sel.add(new Option(n.name, n.id)));
  setNetwork(s.networks[0].id);
  $('boot').hidden = true;
  if (s.unlocked) enterHome(s); else show(s.hasWallet ? 'unlock' : 'start');
}).catch((e) => say(e.message));
