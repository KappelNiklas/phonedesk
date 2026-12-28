'use strict';
const $ = (id) => document.getElementById(id);
const STATES = { stopped: 'Ausgeschaltet', starting: 'Startet', booting: 'Startet', running: 'Läuft', stopping: 'Wird gespeichert' };
const REAL_STATES = { stopped: 'Nicht verbunden', starting: 'Wartet auf deine Erlaubnis am Handy', running: 'Verbunden' };
const SIZES = {
  phone: { name: 'Mein Handy', width: 1080, height: 2400, radius: .1 },
  compact: { name: 'Mein kleines Handy', width: 1080, height: 2160, radius: .085 },
  tablet: { name: 'Mein Tablet', width: 1600, height: 2560, radius: .035 },
};
const DEFAULT_VERSION = '36';

let devices = [];
let versions = [];
let selected = localStorage.getItem('selected');
let view = '';
let level; // download progress in percent, undefined when nothing is loading

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const gigabytes = (bytes) => `${(bytes / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} GB`;
const current = () => devices.find((d) => d.id === selected);
const checked = (name) => document.querySelector(`[name=${name}]:checked`).value;

function notice(text) { $('notice').textContent = text || ''; $('notice').hidden = !text; }
async function run(channel, ...args) {
  try { notice(''); return await api.invoke(channel, ...args); } catch (e) { notice(e.message); return undefined; }
}

/* ---------- views ---------- */

function show(next) {
  if (view === 'pair' && next !== 'pair') endPairing();
  view = next;
  document.body.dataset.view = next;
  for (const id of ['home', 'create', 'pair', 'license', 'working']) $(id).hidden = id !== next;
  $('kind').hidden = next !== 'create' && next !== 'pair';
  $('kind-emulator').setAttribute('aria-pressed', String(next === 'create'));
  $('kind-real').setAttribute('aria-pressed', String(next === 'pair'));
  $('create-close').hidden = $('pair-close').hidden = !devices.length;
  draw();
}

/* ---------- the big device ---------- */

const hero = new DeviceView({ depth: 32 });
$('tilt').append(hero.root);
let heroKey = '';

function heroData() {
  const d = current();
  if (view === 'home' && d) {
    const off = d.state === 'stopped';
    return { ...d, image: d.thumbnail, landscape: d.landscape, off, face: off ? 'asleep' : d.state === 'running' ? '' : 'busy', version: d.version };
  }
  if (view === 'pair') return { width: 1500, height: 2130, radius: .07, color: 'mandarine', face: code ? '' : 'asleep' };
  return { ...SIZES[checked('profile')], color: checked('color'), version: versions.find((v) => v.api === $('version').value)?.title.split(' ')[1] || '', face: view === 'working' ? 'busy' : '', level };
}

function draw() {
  if (!view) return;
  const data = heroData();
  hero.show(data);
  const box = $('hero').getBoundingClientRect();
  hero.fit(box.width * (data.landscape ? .84 : .78), box.height * .84);

  // A different device swings in, changes to the same one stay calm.
  const key = view === 'home' ? data.id : view === 'pair' ? 'pair' : 'new';
  if (heroKey && heroKey !== key) {
    hero.root.animate([{ transform: 'translateX(90px) rotateY(34deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 480, easing: 'cubic-bezier(.2,.9,.3,1)' });
  }
  heroKey = key;
}

addEventListener('resize', draw);

// The device leans towards the pointer.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const lean = { x: 0, y: 0, tx: 0, ty: 0, frame: 0 };
function follow() {
  lean.x += (lean.tx - lean.x) * .09;
  lean.y += (lean.ty - lean.y) * .09;
  $('tilt').style.setProperty('--rx', lean.x.toFixed(3));
  $('tilt').style.setProperty('--ry', lean.y.toFixed(3));
  lean.frame = Math.abs(lean.tx - lean.x) + Math.abs(lean.ty - lean.y) > .02 ? requestAnimationFrame(follow) : 0;
}
addEventListener('pointermove', (e) => {
  if (calm.matches) return;
  lean.tx = (e.clientX / innerWidth - .5) * 20;
  lean.ty = (.5 - e.clientY / innerHeight) * 9;
  lean.frame ||= requestAnimationFrame(follow);
});
$('tilt').addEventListener('click', () => { if (view === 'home') $('start').click(); });

/* ---------- start page ---------- */

const minis = new Map();
const addButton = el('button', { title: 'Neues Gerät' }, el('span', { className: 'add' }));
addButton.firstChild.dataset.icon = 'plus';
addButton.setAttribute('aria-label', 'Neues Gerät');
addButton.addEventListener('click', openCreate);
$('dock').append(addButton);

function drawDock() {
  for (const [id, m] of minis) if (!devices.some((d) => d.id === id)) { m.button.remove(); minis.delete(id); }
  for (const d of devices) {
    if (!minis.has(d.id)) {
      const mini = new DeviceView();
      const button = el('button', {}, mini.root);
      button.addEventListener('click', () => select(d.id));
      button.addEventListener('dblclick', () => $('start').click());
      minis.set(d.id, { mini, button });
      addButton.before(button);
    }
    const { mini, button } = minis.get(d.id);
    mini.show({ ...d, image: d.thumbnail, off: d.state === 'stopped', face: d.state === 'stopped' ? 'asleep' : '' });
    mini.fit(d.landscape ? 110 : 62, d.profile === 'compact' ? 74 : 82);
    button.title = d.name;
    button.setAttribute('aria-label', `${d.name}, ${stateOf(d)}`);
    button.setAttribute('aria-current', String(d.id === selected));
    button.classList.toggle('running', d.state !== 'stopped');
  }
}

const stateOf = (d) => (d.real ? REAL_STATES : STATES)[d.state];

function drawHome() {
  const d = current();
  if (!d) return;
  const off = d.state === 'stopped';
  const running = d.state === 'running';
  $('name').textContent = d.name;
  $('name').className = d.name.length > 16 ? 'long' : '';
  $('facts').textContent = d.real ? off ? 'Öffne auf dem Handy die App PhoneEmulator und tippe auf „Verbinden“.' : `${d.android}, echtes Handy` : `${d.android}${d.playStore ? ' mit Play Store' : ''}, ${Math.round(d.ram / 1024)} GB RAM`;
  $('state').textContent = stateOf(d);
  $('state').className = running ? 'on' : off ? '' : 'busy';
  $('start').querySelector('span').textContent = off ? 'Einschalten' : 'Fenster zeigen';
  if ($('start').dataset.icon !== (off ? 'play' : 'window')) { $('start').dataset.icon = off ? 'play' : 'window'; drawIcons($('start').parentNode); }
  $('start').disabled = d.state === 'stopping';
  $('start').hidden = off && Boolean(d.real);
  $('show-code').hidden = !(off && d.real);
  $('stop').hidden = off;
  $('stop').disabled = d.state === 'stopping';
  $('stop').querySelector('span').textContent = d.real ? 'Trennen' : 'Ausschalten';
  $('more').hidden = !off;
}

function select(id) {
  selected = id;
  localStorage.setItem('selected', id);
  notice('');
  drawDock();
  drawHome();
  draw();
}

/** Pictures arrive with their real shape, a landscape one shows the device lying down. */
async function measure(list) {
  await Promise.all(list.filter((d) => d.thumbnail).map(async (d) => {
    const image = new Image();
    image.src = d.thumbnail;
    await image.decode().catch(() => { d.thumbnail = null; });
    d.landscape = image.naturalWidth > image.naturalHeight;
  }));
  return list;
}

async function update(list) {
  const known = new Set(devices.map((d) => d.id));
  const connected = new Set(devices.filter((d) => d.real && d.state !== 'stopped').map((d) => d.id));
  devices = await measure(list);
  const added = known.size ? devices.find((d) => !known.has(d.id)) : null;
  if (added) selected = added.id;
  if (!current()) selected = devices[0]?.id ?? null;
  drawDock();
  drawHome();
  // The phone that was just scanned is there.
  const arrived = view === 'pair' && devices.find((d) => d.real && d.state !== 'stopped' && !connected.has(d.id));
  if (arrived) { select(arrived.id); show('home'); }
  if (!devices.length && (view === 'home' || !view)) openCreate();
  else if (!view) show('home');
  else draw();
}

$('start').addEventListener('click', () => { const d = current(); if (d && d.state !== 'stopping' && !(d.real && d.state === 'stopped')) run('start', d.id); });
$('show-code').addEventListener('click', openPair);
$('stop').addEventListener('click', () => run('stop', selected));
addEventListener('keydown', (e) => {
  if ((view === 'create' || view === 'pair') && e.key === 'Escape' && devices.length) show('home');
  if (view !== 'home' || $('confirm').open || $('menu').matches(':popover-open')) return;
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (step && devices.length > 1) select(devices[(devices.findIndex((d) => d.id === selected) + step + devices.length) % devices.length].id);
});

/* ---------- menu ---------- */

$('more').addEventListener('click', () => {
  const menu = $('menu');
  const real = Boolean(current()?.real);
  for (const button of menu.children) button.hidden = Boolean(button.dataset.real) !== real;
  menu.showPopover();
  const r = $('more').getBoundingClientRect();
  menu.style.left = `${Math.min(innerWidth - menu.offsetWidth - 12, r.left)}px`;
  menu.style.top = `${r.bottom + 8 + menu.offsetHeight > innerHeight ? r.top - 8 - menu.offsetHeight : r.bottom + 8}px`;
  menu.querySelector('button:not([hidden])').focus();
});
$('menu').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = [...$('menu').children].filter((b) => !b.hidden);
  items[(items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
  e.preventDefault();
});
$('menu').addEventListener('click', async (e) => {
  const action = e.target.closest('button')?.dataset.action;
  const device = current();
  if (!action || !device) return;
  $('menu').hidePopover();
  if (action === 'cold') run('start', device.id, 'cold');
  if (action === 'wipe' && await confirmed(`${device.name} zurücksetzen?`, 'Alle Apps, Konten und Dateien auf dem Gerät werden gelöscht. Danach startet es wie neu.', 'Zurücksetzen')) run('start', device.id, 'wipe');
  if (action === 'delete' && await confirmed(`${device.name} löschen?`, 'Das Gerät wird mit allen Apps und Dateien endgültig gelöscht.', 'Löschen')) run('delete', device.id);
  if (action === 'forget' && await confirmed(`${device.name} entfernen?`, 'Danach kann es sich erst wieder mit diesem PC verbinden, wenn du den Code neu scannst. Auf dem Handy selbst wird nichts gelöscht.', 'Entfernen')) run('delete', device.id);
});

function confirmed(title, text, action) {
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = action;
  const dialog = $('confirm');
  dialog.returnValue = '';
  dialog.showModal();
  $('confirm-no').focus();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true }));
}
$('confirm-yes').addEventListener('click', () => $('confirm').close('yes'));
$('confirm-no').addEventListener('click', () => $('confirm').close(''));

/* ---------- real phone ---------- */

// The code is shown on the screen of the big device.
let code = null;
const codeCard = el('div', { id: 'code', hidden: true });
hero.root.querySelector('.screen').append(codeCard);

async function openPair() {
  notice('');
  $('pair-error').hidden = $('pair-retry').hidden = true;
  show('pair');
  try {
    const { size, path } = await api.invoke('pair');
    if (view !== 'pair') { endPairing(); return; }
    code = { size, path };
    codeCard.innerHTML = `<svg viewBox="-4 -4 ${size + 8} ${size + 8}" shape-rendering="crispEdges" role="img" aria-label="QR-Code zum Verbinden"><path d="${path}"/></svg>`;
    codeCard.hidden = false;
  } catch (e) {
    $('pair-error').textContent = e.message;
    $('pair-error').hidden = $('pair-retry').hidden = false;
  }
  draw();
}
function endPairing() {
  code = null;
  codeCard.hidden = true;
  api.invoke('pair-end');
}
$('kind-emulator').addEventListener('click', () => { if (view !== 'create') openCreate(); });
$('kind-real').addEventListener('click', () => { if (view !== 'pair') openPair(); });
$('pair-retry').addEventListener('click', openPair);
$('pair-close').addEventListener('click', () => show('home'));

/* ---------- new device ---------- */

$('colors').append(...Object.entries(COLORS).map(([id, label]) => {
  const input = el('input', { type: 'radio', name: 'color', value: id, checked: id === 'mandarine' });
  input.setAttribute('aria-label', label);
  const swatch = el('label', { title: label }, input);
  swatch.dataset.color = id;
  return swatch;
}), el('output'));

function formError(text) { $('form-error').textContent = text || ''; $('form-error').hidden = !text; }

async function openCreate() {
  formError('');
  show('create');
  updateForm();
  const result = await api.invoke('images').catch(() => ({ offline: true, images: [] }));
  // One entry per Android version, the switch picks the variant.
  const byApi = new Map();
  for (const i of result.images) {
    if (!byApi.has(i.api)) byApi.set(i.api, { api: i.api, title: i.title });
    byApi.get(i.api)[i.tag === 'google_apis_playstore' ? 'play' : 'plain'] = i;
  }
  versions = [...byApi.values()].filter((v) => v.play || v.plain);
  const keep = $('version').value;
  $('version').replaceChildren(...versions.map((v) => el('option', { value: v.api, textContent: v.title })));
  $('version').disabled = !versions.length;
  $('version').value = [keep, DEFAULT_VERSION, versions[0]?.api].find((api) => byApi.has(api)) ?? '';
  if (result.offline) formError(versions.length ? 'Ohne Internet stehen nur die Versionen auf diesem PC zur Auswahl.' : 'Google ist nicht erreichbar. Prüfe die Internetverbindung und öffne diese Seite noch einmal.');
  updateForm();
}

function chosenImage() {
  const v = versions.find((x) => x.api === $('version').value);
  return v && ($('play').checked ? v.play || v.plain : v.plain || v.play);
}

function updateForm() {
  const v = versions.find((x) => x.api === $('version').value);
  $('play').disabled = Boolean(v) && !(v.play && v.plain);
  if (v && !v.play) $('play').checked = false;
  if (v && !v.plain) $('play').checked = true;
  const image = chosenImage();
  $('submit').disabled = !image;
  $('submit').firstElementChild.replaceChildren(!image || image.installed ? 'Gerät anlegen' : 'Laden und anlegen ', ...(image && !image.installed ? [el('small', { textContent: gigabytes(image.size) })] : []));
  $('colors').querySelector('output').textContent = COLORS[checked('color')];
  draw();
}
let nameTouched = false;
$('new-name').addEventListener('input', () => { nameTouched = true; });
$('create').addEventListener('change', (e) => {
  if (e.target.name === 'profile' && !nameTouched) $('new-name').value = SIZES[e.target.value].name;
  updateForm();
});
$('create-close').addEventListener('click', () => show('home'));

let pendingLicenses = [];
$('create').addEventListener('submit', async (e) => {
  e.preventDefault();
  formError('');
  $('submit').disabled = true;
  try {
    const plan = await api.invoke('plan', chosenImage().id);
    pendingLicenses = plan.licenses;
    if (pendingLicenses.length) {
      $('license-text').textContent = pendingLicenses.map((l) => l.text).join('\n\n');
      show('license');
      $('license-text').scrollTop = 0;
    } else await create([]);
  } catch (err) { formError(err.message); } finally { if (view === 'create') updateForm(); }
});
$('license-back').addEventListener('click', () => show('create'));
$('license-accept').addEventListener('click', () => create(pendingLicenses.map((l) => l.hash)));

async function create(acceptedLicenses) {
  const image = chosenImage();
  if (!image.installed) {
    $('working-title').textContent = `${image.title} wird geladen`;
    $('working-text').textContent = 'Verbindung wird aufgebaut';
    $('bar').value = 0;
    level = 0;
    show('working');
  }
  try {
    const id = await api.invoke('create', {
      acceptedLicenses, image: image.id, name: $('new-name').value, ram: Number($('ram').value), storage: Number($('storage').value),
      profile: checked('profile'), color: checked('color'),
    });
    level = undefined;
    await update(await api.invoke('devices'));
    select(id);
    show('home');
    nameTouched = false;
    run('start', id);
  } catch (e) {
    level = undefined;
    show('create');
    formError(e.message === 'Abgebrochen' ? 'Abgebrochen. Beim nächsten Mal geht es an dieser Stelle weiter.' : e.message);
  }
}

let speed = null;
api.on('progress', ({ phase, done, total }) => {
  if (view !== 'working') return;
  if (phase === 'unpack') {
    $('working-title').textContent = 'Wird entpackt';
    $('working-text').textContent = 'Das dauert ein bis zwei Minuten.';
    speed = null;
    return;
  }
  const now = performance.now();
  if (!speed) speed = { at: now, done };
  const rate = now - speed.at > 1500 ? (done - speed.done) / (now - speed.at) * 1000 : 0;
  const left = rate ? Math.ceil((total - done) / rate / 60) : 0;
  level = done / total * 100;
  $('bar').value = level;
  $('working-title').textContent = `${chosenImage()?.title || 'Android'} wird geladen`;
  $('working-text').textContent = `${gigabytes(done)} von ${gigabytes(total)}${left ? `, noch etwa ${left} Min.` : ''}`;
  draw();
});
$('cancel').addEventListener('click', () => api.invoke('cancel'));

drawIcons();
api.on('devices', update);
api.invoke('devices').then(update);
api.invoke('acceleration').then((problem) => problem && notice(problem));
