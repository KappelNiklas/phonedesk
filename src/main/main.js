'use strict';
const { app, BrowserWindow, ClipboardItem, Menu, clipboard, dialog, ipcMain, nativeImage, nativeTheme, screen, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { AVD_HOME, DATA } = require('./paths');
const avd = require('./avd');
const setup = require('./setup');
const { Session } = require('./emulator');

if (process.env.PHONEEMULATOR_HOME) app.setPath('userData', path.join(DATA, 'ui'));
app.setAppUserModelId('de.niki1909.phoneemulator');

const UI = path.join(__dirname, '..', 'ui');
const ICON = path.join(__dirname, '..', '..', 'build', 'icon.ico');
const SETTINGS = path.join(DATA, 'settings.json');

// Everything around the picture. Must match the variables in phone.css and FRAME in phone.js.
const FRAME = { margin: 24, bezel: 12, gap: 14, bar: 54, panel: 310 };
const DEFAULT_SIDE = 860;

const phones = new Map(); // device id -> { session, window, ... }
let library = null;
let installing = null;
let quitting = false;

const settings = (() => { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; } })();
function saveSettings() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2));
}

function lockDown(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false };

/* ---------- library ---------- */

const titleBar = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#f4f5f8' : '#14151b', height: 44 });
nativeTheme.on('updated', () => library?.setTitleBarOverlay(titleBar()));

function openLibrary() {
  if (library) { library.show(); library.focus(); return; }
  library = new BrowserWindow({
    width: 1160, height: 760, minWidth: 900, minHeight: 600, show: false, icon: ICON, title: 'PhoneEmulator', webPreferences,
    titleBarStyle: 'hidden', titleBarOverlay: titleBar(), backgroundColor: nativeTheme.shouldUseDarkColors ? '#101117' : '#e9ebf1',
  });
  lockDown(library);
  library.loadFile(path.join(UI, 'library.html'));
  library.once('ready-to-show', () => library.show());
  library.on('closed', () => { library = null; });
}

function thumbnail(id) {
  try { return `data:image/jpeg;base64,${fs.readFileSync(path.join(avd.avdDir(id), 'thumbnail.jpg')).toString('base64')}`; } catch { return null; }
}

function devices() {
  return avd.listDevices().map((d) => ({ ...d, state: phones.get(d.id)?.session.state || 'stopped', thumbnail: thumbnail(d.id) }));
}

function refresh() {
  if (library && !library.isDestroyed()) library.webContents.send('devices', devices());
}

/* ---------- phone window ---------- */

const landscape = (phone) => phone.rotation === 90 || phone.rotation === -90;

/** Space that the case, the key bar and the panel need next to the picture. */
function around(phone) {
  const frame = 2 * (FRAME.margin + FRAME.bezel);
  const bar = FRAME.gap + FRAME.bar;
  const panel = phone.panel ? FRAME.gap + FRAME.panel : 0;
  return landscape(phone) ? { width: frame + panel, height: frame + bar } : { width: frame + bar + panel, height: frame };
}

/** Sizes the window so that the long side of the picture gets as close to phone.side as the display allows. */
function windowSize(phone, area) {
  const { width, height } = phone.session.device;
  const [w, h] = landscape(phone) ? [height, width] : [width, height];
  const extra = around(phone);
  const scale = Math.min(phone.side / Math.max(w, h), (area.width - extra.width) / w, (area.height - extra.height) / h);
  return { width: Math.round(w * scale) + extra.width, height: Math.round(h * scale) + extra.height };
}

function resizePhone(phone) {
  const old = phone.window.getBounds();
  const area = screen.getDisplayMatching(old).workArea;
  const size = windowSize(phone, area);
  phone.window.setBounds({
    ...size,
    x: Math.round(Math.max(area.x, Math.min(old.x, area.x + area.width - size.width))),
    y: Math.round(Math.max(area.y, Math.min(old.y, area.y + area.height - size.height))),
  });
}

const ROTATIONS = { PORTRAIT: 0, LANDSCAPE: 90, REVERSE_PORTRAIT: 180, REVERSE_LANDSCAPE: -90 };

/** Turns the window with the device. A device saved in landscape also comes back in landscape. */
function follow(phone, rotation) {
  const degrees = ROTATIONS[rotation] ?? 0;
  if (degrees === phone.rotation) return;
  const before = landscape(phone);
  phone.rotation = degrees;
  if (before === landscape(phone)) return;
  resizePhone(phone);
}

async function startDevice(id, options = {}) {
  const running = phones.get(id);
  if (running) {
    if (running.window && !running.window.isDestroyed()) { running.window.show(); running.window.focus(); }
    return;
  }
  const device = avd.listDevices().find((d) => d.id === id);
  if (!device) throw new Error('Dieses Gerät gibt es nicht mehr.');
  if (!setup.engineReady()) throw new Error('Die Android-Engine fehlt. Richte das Gerät neu ein.');

  const session = new Session(device);
  const phone = { session, rotation: 0, panel: false, side: settings.phoneSide || DEFAULT_SIDE, frame: null, pending: null, waiting: false, input: Promise.resolve(), typing: null };
  phones.set(id, phone);

  const area = screen.getPrimaryDisplay().workArea;
  const size = windowSize(phone, area);
  const offset = (phones.size - 1) * 40;
  const win = new BrowserWindow({
    ...size,
    x: Math.min(Math.round(area.x + (area.width - size.width) / 2) + offset, area.x + area.width - size.width),
    y: Math.round(area.y + (area.height - size.height) / 2),
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, maximizable: false, fullscreenable: false,
    show: false, icon: ICON, title: device.name,
    webPreferences: { ...webPreferences, autoplayPolicy: 'no-user-gesture-required' },
  });
  phone.window = win;
  lockDown(win);
  win.loadFile(path.join(UI, 'phone.html'));
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => {
    if (session.state === 'stopped') return;
    e.preventDefault();
    win.hide();
    stopDevice(phone);
  });
  win.on('closed', () => { if (session.state === 'stopped') phones.delete(id); refresh(); });

  const send = (channel, value) => { if (!win.isDestroyed()) win.webContents.send(channel, value); };
  phone.send = send;

  session.on('state', (state, error) => {
    send('state', { state, error });
    if (state === 'stopped') {
      saveThumbnail(phone);
      if (win.isDestroyed() || !win.isVisible() || !error) { phones.delete(id); if (!win.isDestroyed()) win.destroy(); }
    }
    refresh();
    if (state === 'stopped') quitWhenIdle();
  });
  session.on('frame', (frame) => {
    if (!frame.width || !frame.data.length) return;
    follow(phone, frame.rotation);
    phone.frame = frame;
    // The window acknowledges each picture; whatever arrives in between is replaced by the newest one.
    if (phone.waiting) phone.pending = frame;
    else { phone.waiting = true; send('frame', frame); }
  });
  session.on('power', (on) => send('power', on));
  session.on('audio', (samples) => send('audio', samples));
  session.on('clipboard', (text) => {
    if (win.isFocused()) clipboard.writeText(text).catch(() => {});
  });
  if (options.wipe) avd.clearTraces(id);
  refresh();
  const marker = path.join(avd.avdDir(id), 'prepared');
  // A fresh device follows the language of Windows.
  const language = app.getSystemLocale();
  const prepare = fs.existsSync(marker) ? null : {
    locale: /^[a-z]{2,3}(-[A-Z]{2})?$/.test(language) ? language : null,
    onDone: () => fs.writeFileSync(marker, ''),
  };
  phone.fresh = Boolean(prepare);
  session.start({ ...options, prepare }).catch((e) => session.finish(e.message));
}

async function stopDevice(phone) {
  await phone.session.stop();
}

function saveThumbnail(phone) {
  const { frame, session } = phone;
  if (!frame) return false;
  phone.frame = null;
  const { width, height, data } = frame;
  const bgra = Buffer.alloc(width * height * 4, 255);
  let lit = 0;
  for (let i = 0, j = 0; i + 2 < data.length; i += 3, j += 4) {
    bgra[j] = data[i + 2]; bgra[j + 1] = data[i + 1]; bgra[j + 2] = data[i];
    lit |= data[i] | data[i + 1] | data[i + 2];
  }
  if (lit < 16) return false; // screen was off, keep the last useful picture
  const image = nativeImage.createFromBitmap(bgra, { width, height }).resize({ [height > width ? 'height' : 'width']: Math.min(1200, Math.max(width, height)), quality: 'best' });
  try { fs.writeFileSync(path.join(avd.avdDir(session.device.id), 'thumbnail.jpg'), image.toJPEG(82)); } catch { return false; }
  return true;
}

setInterval(() => {
  if (!library?.isVisible() || library.isMinimized()) return;
  let changed = false;
  for (const phone of phones.values()) if (phone.session.state === 'running') changed = saveThumbnail(phone) || changed;
  if (changed) refresh();
}, 5000).unref();

/* ---------- requests from the windows ---------- */

// Errors are returned as values, because Electron would prefix thrown messages with internals.
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try { return { value: await fn(event, ...args) }; } catch (e) { return { error: e.name === 'AbortError' ? 'Abgebrochen' : e.message }; }
  });
}

handle('devices', () => devices());
handle('images', () => setup.availableImages());
handle('plan', async (_e, image) => {
  const p = await setup.plan(image);
  return { size: p.size, licenses: p.licenses };
});
handle('create', async (event, options) => {
  if (installing) throw new Error('Es läuft schon eine Einrichtung.');
  installing = new AbortController();
  try {
    if (Array.isArray(options.acceptedLicenses) && options.acceptedLicenses.length) setup.acceptLicenses(options.acceptedLicenses.map(String));
    let last = 0;
    await setup.install(String(options.image), {
      signal: installing.signal,
      onProgress: (p) => {
        if (p.phase === 'download' && Date.now() - last < 100) return;
        last = Date.now();
        if (!event.sender.isDestroyed()) event.sender.send('progress', p);
        library?.setProgressBar(p.phase === 'unpack' ? 2 : p.done / p.total);
      },
    });
    const id = avd.createDevice(options);
    refresh();
    return id;
  } finally {
    installing = null;
    library?.setProgressBar(-1);
    quitWhenIdle();
  }
});
handle('cancel', () => installing?.abort());
handle('start', (_e, id, mode) => startDevice(avd.assertId(id), { coldBoot: mode === 'cold', wipe: mode === 'wipe' }));
handle('stop', (_e, id) => { const phone = phones.get(id); if (phone) { phone.window.hide(); return stopDevice(phone); } });
handle('delete', (_e, id) => {
  if (phones.has(id)) throw new Error('Schalte das Gerät zuerst aus.');
  avd.deleteDevice(id);
  refresh();
});
handle('acceleration', () => setup.accelerationProblem());

const phoneOf = (event) => [...phones.values()].find((p) => p.window && !p.window.isDestroyed() && p.window.webContents === event.sender);
function handlePhone(channel, fn) {
  handle(channel, (event, ...args) => {
    const phone = phoneOf(event);
    if (!phone) throw new Error('Gerät läuft nicht.');
    return fn(phone, ...args);
  });
}
function onPhone(channel, fn) {
  ipcMain.on(channel, (event, ...args) => { const phone = phoneOf(event); if (phone) fn(phone, ...args); });
}

handlePhone('phone:info', (phone) => ({ device: { ...phone.session.device, fresh: phone.fresh }, state: phone.session.state, error: phone.session.error }));
onPhone('phone:ack', (phone) => {
  if (phone.pending) { const f = phone.pending; phone.pending = null; phone.send('frame', f); } else phone.waiting = false;
});
onPhone('phone:view', (phone, longSide) => {
  const side = Math.max(200, Math.min(4096, Math.round(Number(longSide)) || 1000));
  // A square request makes the engine fit the long side in either orientation.
  if (phone.session.size?.width !== side || !phone.session.screen) phone.session.watchScreen(side, side);
});
onPhone('phone:touch', (phone, touches) => {
  const { width, height } = phone.session.device;
  phone.session.touch(touches.slice(0, 10).map((t) => ({
    id: t.id, down: Boolean(t.down),
    x: Math.round(Math.max(0, Math.min(1, t.x)) * (width - 1)),
    y: Math.round(Math.max(0, Math.min(1, t.y)) * (height - 1)),
  })));
});

// Pasting is asynchronous, so all typing is queued to keep the characters in order.
function type(phone, job) {
  phone.typing = null;
  phone.input = phone.input.then(job).catch((e) => phone.send('toast', { text: e.message, bad: true }));
}
onPhone('phone:type', (phone, text) => {
  // Characters that pile up while something else is being typed go out in one piece.
  if (phone.typing) { phone.typing.text += String(text); return; }
  const chunk = { text: String(text) };
  type(phone, () => {
    if (phone.typing === chunk) phone.typing = null;
    return phone.session.typeText(chunk.text);
  });
  phone.typing = chunk;
});
onPhone('phone:key', (phone, key, eventType) => type(phone, () => phone.session.key(String(key), ['keydown', 'keyup'].includes(eventType) ? eventType : 'keypress')));
onPhone('phone:shortcut', (phone, letter) => type(phone, async () => {
  if (letter === 'v') {
    const text = await clipboard.readText();
    if (text) await phone.session.paste(text);
  } else if (/^[a-z]$/.test(letter)) await phone.session.shortcut(letter);
}));

handlePhone('phone:rotate', (phone) => phone.session.rotate(landscape(phone) ? 0 : 90));
handlePhone('phone:panel', (phone, open) => {
  if (phone.panel === Boolean(open)) return;
  phone.panel = Boolean(open);
  resizePhone(phone);
});
let saveTimer = 0;
onPhone('phone:resize', (phone, side) => {
  phone.side = Math.max(480, Math.min(3000, Math.round(Number(side)) || DEFAULT_SIDE));
  resizePhone(phone);
  settings.phoneSide = phone.side;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 500);
});
handlePhone('phone:screenshot', async (phone) => {
  const png = await phone.session.screenshot();
  const dir = path.join(app.getPath('pictures'), 'PhoneEmulator');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toLocaleString('sv-SE').replace(/[: ]/g, '-');
  const file = path.join(dir, `Screenshot_${stamp}.png`);
  fs.writeFileSync(file, png);
  phone.lastScreenshot = file;
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  return path.basename(file);
});
handlePhone('phone:show-screenshot', (phone) => { if (phone.lastScreenshot) shell.showItemInFolder(phone.lastScreenshot); });
handlePhone('phone:pick', async (phone) => {
  const { filePaths } = await dialog.showOpenDialog(phone.window, {
    title: 'App oder Datei auf das Gerät laden',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Android-Apps', extensions: ['apk'] }, { name: 'Alle Dateien', extensions: ['*'] }],
  });
  return filePaths;
});
handlePhone('phone:send-file', async (phone, file) => {
  if (phone.session.state !== 'running') throw new Error('Das Gerät ist noch nicht bereit.');
  if (!fs.statSync(file).isFile()) throw new Error('Ordner können nicht übertragen werden.');
  if (/\.(xapk|apks|apkm)$/i.test(file)) throw new Error('Mehrteilige App-Pakete werden nicht unterstützt. Nimm eine einzelne APK-Datei.');
  if (/\.apk$/i.test(file)) { await phone.session.install(file); return 'installed'; }
  await phone.session.push(file);
  return 'copied';
});

const number = (v, min, max) => { const n = Number(v); if (!Number.isFinite(n) || n < min || n > max) throw new Error('Ungültiger Wert.'); return n; };
const phoneNumber = (v) => { const s = String(v).replace(/[\s()/-]/g, ''); if (!/^\+?\d{2,20}$/.test(s)) throw new Error('Gib eine gültige Telefonnummer ein.'); return s; };
const checked = (r) => { if (r.response !== 'OK') throw new Error('Das Gerät hat die Aktion abgelehnt.'); };

handlePhone('phone:battery', async (phone, { level, charging }) => {
  await phone.session.call('setBattery', { hasBattery: true, isPresent: true, health: 'GOOD', chargeLevel: Math.round(number(level, 0, 100)), charger: charging ? 'AC' : 'NONE', status: charging ? 'CHARGING' : 'DISCHARGING' });
});
handlePhone('phone:battery-get', (phone) => phone.session.call('getBattery', {}).then((b) => ({ level: b.chargeLevel, charging: b.charger !== 'NONE' })));
handlePhone('phone:location', async (phone, { latitude, longitude }) => {
  await phone.session.call('setGps', { passiveUpdate: true, latitude: number(latitude, -90, 90), longitude: number(longitude, -180, 180), altitude: 30, satellites: 8 });
});
handlePhone('phone:sms', async (phone, { from, text }) => {
  if (!String(text).trim()) throw new Error('Die Nachricht ist leer.');
  checked(await phone.session.call('sendSms', { srcAddress: phoneNumber(from), text: String(text) }));
});
handlePhone('phone:call', async (phone, { from, end }) => {
  checked(await phone.session.call('sendPhone', { operation: end ? 'DisconnectCall' : 'InitCall', number: phoneNumber(from) }));
});
handlePhone('phone:microphone', (phone, on) => phone.session.call('setMicrophoneState', { realAudioEnabled: Boolean(on) }));
handlePhone('phone:library', () => openLibrary());
onPhone('phone:minimize', (phone) => phone.window.minimize());
onPhone('phone:close', (phone) => phone.window.close());

/* ---------- app ---------- */

// Quitting has to wait until every device has written its state to disk.
function quitWhenIdle() {
  if (quitting && ![...phones.values()].some((p) => p.session.state !== 'stopped')) setImmediate(() => app.quit());
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', openLibrary);
  app.whenReady().then(() => {
    fs.mkdirSync(AVD_HOME, { recursive: true });
    Menu.setApplicationMenu(null);
    openLibrary();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (e) => {
    installing?.abort();
    const active = [...phones.values()].filter((p) => p.session.state !== 'stopped');
    if (!active.length) return;
    e.preventDefault();
    quitting = true;
    for (const phone of active) { phone.window.hide(); stopDevice(phone); }
  });
}
