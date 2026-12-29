'use strict';
const $ = (id) => document.getElementById(id);
const canvas = $('screen');
const stage = $('stage');

let device = null;
let state = 'starting';
let frame = { width: 0, height: 0, rotation: 'PORTRAIT' };
let screenOff = false;
let control = true; // real phones only accept touches after their owner allowed it

/* ---------- picture ---------- */

const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false });

function setupGl() {
  const shader = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s; };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, 'attribute vec2 p;varying vec2 t;void main(){t=vec2(p.x+1.,1.-p.y)*.5;gl_Position=vec4(p,0.,1.);}'));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, 'precision mediump float;varying vec2 t;uniform sampler2D s;void main(){gl_FragColor=texture2D(s,t);}'));
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.bindAttribLocation(program, 0, 'p');
  gl.vertexAttribPointer(gl.getAttribLocation(program, 'p'), 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
}
setupGl();
canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
canvas.addEventListener('webglcontextrestored', setupGl);

/** data are RGB pixels from the emulator or a decoded picture from a real phone. */
function draw({ width, height, rotation, data }) {
  if (width !== frame.width || height !== frame.height || rotation !== frame.rotation) {
    frame = { width, height, rotation };
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
    layout();
  }
  if (data instanceof VideoFrame) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, data);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, width, height, 0, gl.RGB, gl.UNSIGNED_BYTE, data);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

api.on('frame', (f) => {
  requestAnimationFrame(() => { draw(f); api.send('phone:ack'); });
  // Hidden windows get no animation frames; the last picture is delivered once they are visible again.
});
api.on('power', (on) => { if (screenOff === on) { screenOff = !on; showState(); } });

/* ---------- picture of a real phone, arrives as H.264 ---------- */

let decoder = null;
let settings = ''; // of the running decoder
let newest = null;

/** The settings (SPS) at the start of a key frame as hexadecimal text. */
function readSettings(data) {
  for (let i = 0; i + 6 < data.length; i++) {
    if (data[i] || data[i + 1] || data[i + 2] !== 1 || (data[i + 3] & 31) !== 7) continue;
    let end = i + 4;
    while (end + 2 < data.length && (data[end] || data[end + 1] || data[end + 2] > 1)) end++;
    return data.subarray(i + 4, end).toHex();
  }
  return '';
}

function show(picture) {
  if (newest) { newest.close(); newest = picture; return; }
  newest = picture;
  requestAnimationFrame(() => {
    draw({ width: newest.displayWidth, height: newest.displayHeight, rotation: 'PORTRAIT', data: newest });
    newest.close();
    newest = null;
  });
}

api.on('video', ({ key, data }) => {
  if (key) {
    const next = readSettings(data);
    // A turned phone sends pictures in a new size.
    if (next !== settings || decoder?.state !== 'configured') {
      if (decoder && decoder.state !== 'closed') decoder.close();
      settings = next;
      decoder = new VideoDecoder({ output: show, error: () => { settings = ''; setTimeout(() => api.invoke('phone:info'), 500); } }); // asks for a new key frame
      decoder.configure({ codec: `avc1.${next.slice(0, 6)}`, optimizeForLatency: true });
    }
  }
  if (decoder?.state !== 'configured') return;
  decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: performance.now() * 1000, data }));
});

/** The picture has to be drawn again right before reading it, because the canvas does not keep it. */
function snapshot(type, longest = Infinity) {
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const scale = Math.min(1, longest / Math.max(canvas.width, canvas.height));
  const copy = Object.assign(document.createElement('canvas'), { width: canvas.width * scale, height: canvas.height * scale });
  copy.getContext('2d').drawImage(canvas, 0, 0, copy.width, copy.height);
  return copy.toDataURL(type, .82);
}
api.on('snapshot', () => { if (frame.width) api.send('phone:picture', snapshot('image/jpeg', 1200)); });
api.on('control', (on) => {
  if (on && !control && state === 'running') toast('Du kannst das Handy jetzt vom PC aus bedienen');
  control = on;
});

// Same numbers as in phone.css and in FRAME in main.js.
const FRAME = { margin: 24, bezel: 12, gap: 14, bar: 54, panel: 310 };

/** Fits the picture into the window and asks for frames in exactly that size. */
let viewTimer = 0;
function layout() {
  if (!device) return;
  const w = frame.width || device.width;
  const h = frame.height || device.height;
  const landscape = w > h;
  document.body.classList.toggle('landscape', landscape);
  const around = 2 * (FRAME.margin + FRAME.bezel);
  const panel = $('panel').hidden ? 0 : FRAME.gap + FRAME.panel;
  const scale = Math.min((innerWidth - around - panel - (landscape ? 0 : FRAME.gap + FRAME.bar)) / w, (innerHeight - around - (landscape ? FRAME.gap + FRAME.bar : 0)) / h);
  for (const [name, value] of [['--w', w], ['--h', h], ['--r', Math.min(w, h) * device.radius]]) $('phone').style.setProperty(name, `${value * scale}px`);
  clearTimeout(viewTimer);
  if (state === 'running') viewTimer = setTimeout(() => api.send('phone:view', Math.min(Math.max(w, h) * scale * devicePixelRatio, Math.max(device.width, device.height))), 120);
}
addEventListener('resize', layout);

/* ---------- state ---------- */

const TOOLS = [...document.querySelectorAll('#tools > button:not(#library), .side')];
/** Title and explanation for the time without a picture. */
function describe(error) {
  if (screenOff && state === 'running') return ['Bildschirm ist aus', 'Klicke zum Einschalten.'];
  if (device?.real) return state === 'stopped' ? ['Nicht mehr verbunden', error || ''] : ['Schau auf dein Handy', 'Erlaube dort, dass dein Bildschirm übertragen wird.'];
  if (state === 'stopped') return ['Das Gerät läuft nicht', error || ''];
  if (state === 'stopping') return ['Wird gespeichert', ''];
  return ['Android startet', device?.fresh ? 'Beim ersten Mal dauert das ein bis zwei Minuten.' : ''];
}
function showState(error) {
  const running = state === 'running';
  TOOLS.forEach((b) => { b.disabled = !running; });
  const sleeping = state === 'stopped' || screenOff;
  $('overlay').hidden = running && !screenOff;
  $('overlay').classList.toggle('dark', sleeping);
  $('face').className = `face ${sleeping ? 'asleep' : 'busy'}`;
  $('overlay-close').hidden = state !== 'stopped';
  [$('status').textContent, $('detail').textContent] = describe(error);
}
function setState(next, error) {
  state = next;
  if (next === 'running') { layout(); canvas.focus(); } else $('toast').hidden = true;
  showState(error);
}
api.on('state', ({ state: s, error }) => setState(s, error));
function setTip(button, tip) {
  if (button.dataset.tip) button.dataset.tip = tip; else button.title = tip;
  button.setAttribute('aria-label', tip);
}
api.invoke('phone:info').then((info) => {
  device = info.device;
  $('phone').dataset.color = device.color;
  document.title = device.name;
  $('on-top').setAttribute('aria-pressed', String(info.onTop));
  if (device.real) {
    control = info.control;
    sound = info.sound;
    for (const id of ['rotate', 'more']) $(id).remove();
    for (const [id, tip] of [['close', 'Verbindung trennen'], ['power', 'Handy sperren'], ['side-power', 'Handy sperren'], ['install', 'Datei laden']]) setTip($(id), tip);
  }
  layout();
  setState(info.state, info.error);
});
$('overlay').addEventListener('click', () => { if (screenOff && state === 'running') api.send('phone:key', 'Power'); });
$('overlay-close').addEventListener('click', () => api.send('phone:close'));

let toastTimer = 0;
function toast(text, { bad = false, action, onAction, sticky = false } = {}) {
  $('toast').hidden = false;
  $('toast').classList.toggle('bad', bad);
  $('toast-text').textContent = text;
  $('toast-action').hidden = !action;
  $('toast-action').textContent = action || '';
  $('toast-action').onclick = () => { $('toast').hidden = true; onAction?.(); };
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => { $('toast').hidden = true; }, bad ? 8000 : 4500);
}
api.on('toast', ({ text, bad }) => toast(text, { bad }));
const attempt = async (channel, ...args) => {
  try { return { ok: true, value: await api.invoke(channel, ...args) }; } catch (e) { toast(e.message, { bad: true }); return { ok: false }; }
};

/* ---------- sound ---------- */

let audio = null;
let playhead = 0;
let volume = null; // real phones are muted while their sound plays here, so the volume keys work on this side
let level = 1;
let sound = false;
api.on('sound', (on) => { sound = on; });
function changeVolume(step) {
  level = Math.max(0, Math.min(1, Math.round((level + step) * 10) / 10));
  // The ear hears loudness logarithmically.
  if (volume) volume.gain.value = level ** 2;
  toast(level ? `Lautstärke ${Math.round(level * 100)} %` : 'Stumm');
}
api.on('audio', (bytes) => {
  if (!audio) {
    audio = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    volume = new GainNode(audio, { gain: level ** 2 });
    volume.connect(audio.destination);
  }
  // slice() copies to an even address, which Int16Array insists on.
  const samples = new Int16Array(bytes.slice().buffer);
  const buffer = audio.createBuffer(2, samples.length >> 1, 48000);
  for (let c = 0; c < 2; c++) {
    const out = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] = samples[i * 2 + c] / 32768;
  }
  // Packets are queued back to back. A gap restarts the queue with a short safety margin, a backlog is dropped.
  const now = audio.currentTime;
  if (playhead < now) playhead = now + .06;
  if (playhead > now + .4) return;
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(volume);
  source.start(playhead);
  playhead += buffer.duration;
});

/* ---------- touch ---------- */

/** Position in the shown picture (0 to 1) to position on the unrotated panel. */
function toPanel(u, v) {
  switch (frame.rotation) {
    case 'LANDSCAPE': return { x: 1 - v, y: u };
    case 'REVERSE_PORTRAIT': return { x: 1 - u, y: 1 - v };
    case 'REVERSE_LANDSCAPE': return { x: v, y: 1 - u };
    default: return { x: u, y: v };
  }
}
function position(e) {
  const r = canvas.getBoundingClientRect();
  return { u: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), v: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) };
}

const slots = new Map(); // pointer id -> { id, pinch }
const freeSlot = () => { const used = [...slots.values()].flatMap((s) => (s.pinch ? [s.id, s.id + 1] : [s.id])); return [0, 1, 2, 3, 4, 5, 6, 7].find((n) => !used.includes(n) && !used.includes(n + 1)); };
const fingers = [...document.querySelectorAll('.finger')];

function sendTouch(slot, { u, v }, down) {
  const touches = [{ id: slot.id, down, ...toPanel(u, v) }];
  // Ctrl plus drag moves a second finger mirrored at the center, for zooming.
  if (slot.pinch) touches.push({ id: slot.id + 1, down, ...toPanel(1 - u, 1 - v) });
  api.send('phone:touch', touches);
  const box = canvas.getBoundingClientRect();
  const parent = stage.getBoundingClientRect();
  fingers.forEach((f, i) => {
    f.hidden = !slot.pinch || !down;
    f.style.left = `${box.left - parent.left + (i ? 1 - u : u) * box.width}px`;
    f.style.top = `${box.top - parent.top + (i ? 1 - v : v) * box.height}px`;
  });
}

canvas.addEventListener('pointerdown', (e) => {
  canvas.focus();
  if (state !== 'running') return;
  if (!control) toast('Öffne auf dem Handy die App PhoneEmulator und tippe bei „Steuerung vom PC“ auf Erlauben. Bis dahin kannst du nur zuschauen.', { bad: true });
  if (e.button === 2) { api.send('phone:key', 'GoBack'); return; }
  if (e.button === 1) { e.preventDefault(); api.send('phone:key', 'GoHome'); return; }
  if (e.button !== 0) return;
  endWheel();
  const id = freeSlot();
  if (id === undefined) return;
  canvas.setPointerCapture(e.pointerId);
  const slot = { id, pinch: e.ctrlKey && e.pointerType === 'mouse', at: position(e) };
  slots.set(e.pointerId, slot);
  sendTouch(slot, slot.at, true);
});
canvas.addEventListener('pointermove', (e) => {
  const slot = slots.get(e.pointerId);
  if (!slot) return;
  slot.at = position(e);
  sendTouch(slot, slot.at, true);
});
function lift(e) {
  const slot = slots.get(e.pointerId);
  if (!slot) return;
  slots.delete(e.pointerId);
  sendTouch(slot, slot.at, false);
}
canvas.addEventListener('pointerup', lift);
canvas.addEventListener('pointercancel', lift);
canvas.addEventListener('lostpointercapture', lift);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// Android ignores wheel events on phones, so scrolling is played as a finger that drags along.
const wheel = { id: 9, active: false, timer: 0, u: 0, v: 0 };
function endWheel() {
  if (!wheel.active) return;
  clearTimeout(wheel.timer);
  wheel.active = false;
  sendTouch(wheel, wheel, false);
}
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (state !== 'running' || slots.size) return;
  const r = canvas.getBoundingClientRect();
  const du = -(e.shiftKey ? e.deltaY || e.deltaX : e.deltaX) * .7 / r.width;
  const dv = e.shiftKey ? 0 : -e.deltaY * .7 / r.height;
  if (wheel.active && (wheel.u + du < .02 || wheel.u + du > .98 || wheel.v + dv < .06 || wheel.v + dv > .94)) endWheel();
  if (!wheel.active) {
    const p = position(e);
    // Leave room to drag, and stay away from the edges where Android's own gestures start.
    Object.assign(wheel, { active: true, u: Math.max(.12, Math.min(.88, p.u)), v: Math.max(.15, Math.min(.85, p.v)) });
    sendTouch(wheel, wheel, true);
  }
  const steps = 4;
  for (let i = 0; i < steps; i++) {
    wheel.u = Math.max(.02, Math.min(.98, wheel.u + du / steps));
    wheel.v = Math.max(.06, Math.min(.94, wheel.v + dv / steps));
    sendTouch(wheel, wheel, true);
  }
  clearTimeout(wheel.timer);
  wheel.timer = setTimeout(endWheel, 90);
}, { passive: false });

/* ---------- keyboard ---------- */

const KEYS = { Enter: 'Enter', Backspace: 'Backspace', Delete: 'Delete', Tab: 'Tab', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Escape: 'GoBack' };
canvas.addEventListener('keydown', (e) => {
  if (state !== 'running' || e.isComposing) return;
  // AltGr reports Ctrl and Alt together but types a character.
  const altGr = e.getModifierState('AltGraph');
  if ((e.ctrlKey || e.metaKey) && !altGr) {
    if (/^[a-z]$/i.test(e.key)) { e.preventDefault(); api.send('phone:shortcut', e.key.toLowerCase()); }
    return;
  }
  if (e.altKey && !altGr) return;
  if (KEYS[e.key]) { e.preventDefault(); api.send('phone:key', KEYS[e.key]); return; }
  if ([...e.key].length === 1) { e.preventDefault(); api.send('phone:type', e.key); }
});

/* ---------- buttons ---------- */

function hold(id, key, twin) {
  const button = $(id);
  let down = false;
  const press = (on) => {
    down = on;
    // The key on the case moves along with the one in the bar.
    twin?.classList.toggle('pressed', on);
    if (sound && key.startsWith('AudioVolume')) { if (on) changeVolume(key === 'AudioVolumeUp' ? .1 : -.1); return; }
    api.send('phone:key', key, on ? 'keydown' : 'keyup');
  };
  button.addEventListener('pointerdown', (e) => { if (e.button === 0 && !button.disabled) { button.setPointerCapture(e.pointerId); press(true); } });
  for (const type of ['pointerup', 'pointercancel']) button.addEventListener(type, () => { if (down) press(false); });
  // Keyboard activation has no pointer events.
  button.addEventListener('click', (e) => { if (e.detail === 0) { press(true); press(false); } });
}
for (const [bar, side, key] of [['power', 'side-power', 'Power'], ['volume-up', 'side-up', 'AudioVolumeUp'], ['volume-down', 'side-down', 'AudioVolumeDown']]) {
  hold(bar, key, $(side));
  hold(side, key);
}
for (const [id, key] of [['back', 'GoBack'], ['home', 'GoHome'], ['recents', 'AppSwitch']]) $(id).addEventListener('click', () => { api.send('phone:key', key); canvas.focus(); });
$('rotate').addEventListener('click', async () => { $('rotate').disabled = true; await attempt('phone:rotate'); $('rotate').disabled = state !== 'running'; canvas.focus(); });
$('on-top').addEventListener('click', async () => {
  const r = await attempt('phone:on-top', $('on-top').getAttribute('aria-pressed') !== 'true');
  if (r.ok) $('on-top').setAttribute('aria-pressed', String(r.value));
  canvas.focus();
});
$('minimize').addEventListener('click', () => api.send('phone:minimize'));
$('close').addEventListener('click', () => api.send('phone:close'));
$('screenshot').addEventListener('click', async () => {
  const r = await attempt('phone:screenshot', device.real ? Uint8Array.fromBase64(snapshot('image/png').split(',')[1]) : undefined);
  if (r.ok) toast('Screenshot gespeichert und kopiert', { action: 'Anzeigen', onAction: () => api.invoke('phone:show-screenshot') });
});

async function transfer(paths) {
  const failed = [];
  let done = '';
  for (const file of paths) {
    const name = file.split('\\').pop();
    const apk = !device.real && /\.apk$/i.test(name);
    toast(`${name} wird ${apk ? 'installiert' : 'kopiert'}`, { sticky: true });
    try { await api.invoke('phone:send-file', file); done = apk ? `${name} ist installiert` : `${name} liegt im Ordner „Downloads“`; } catch (e) { failed.push(`${name}: ${e.message}`); }
  }
  if (failed.length) toast(failed.join('\n'), { bad: true });
  else if (paths.length) toast(paths.length === 1 ? done : `${paths.length} Dateien übertragen`);
}
$('install').addEventListener('click', async () => { const r = await attempt('phone:pick'); if (r.ok) transfer(r.value); });

let dragDepth = 0;
const hasFiles = (e) => [...e.dataTransfer.types].includes('Files');
addEventListener('dragenter', (e) => { e.preventDefault(); if (hasFiles(e) && state === 'running') { dragDepth++; $('drop').hidden = false; } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('drop').hidden = true; });
addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  if (state === 'running') transfer([...e.dataTransfer.files].map((f) => api.pathOf(f)).filter(Boolean));
});

/* ---------- side panel ---------- */

$('more').addEventListener('click', async () => {
  const open = $('panel').hidden;
  if (!(await attempt('phone:panel', open)).ok) return;
  $('panel').hidden = !open;
  document.body.classList.toggle('panel', open);
  $('more').setAttribute('aria-expanded', String(open));
  layout();
  if (!open) { canvas.focus(); return; }
  const battery = await api.invoke('phone:battery-get').catch(() => null);
  if (battery) { $('battery').value = battery.level; $('charging').checked = battery.charging; showBattery(); }
});
function showBattery() {
  const level = Number($('battery').value);
  $('battery-value').textContent = `${level} %`;
  $('battery').style.setProperty('--v', level);
  $('battery').style.setProperty('--fill', level <= 15 ? '#e5484d' : level <= 30 ? '#e8912c' : '#2aa963');
}
const setBattery = () => attempt('phone:battery', { level: Number($('battery').value), charging: $('charging').checked });
$('battery').addEventListener('input', showBattery);
$('battery').addEventListener('change', setBattery);
$('charging').addEventListener('change', setBattery);

$('place').addEventListener('change', () => { $('coordinates').hidden = Boolean($('place').value); if (!$('place').value) $('coordinates').focus(); });
$('location').addEventListener('submit', async (e) => {
  e.preventDefault();
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec($('place').value || $('coordinates').value);
  if (!m) { toast('Schreibe die Koordinaten so: 52.5163, 13.3777', { bad: true }); return; }
  if ((await attempt('phone:location', { latitude: Number(m[1]), longitude: Number(m[2]) })).ok) toast('Standort gesetzt');
});

$('ring').addEventListener('click', () => attempt('phone:call', { from: $('number').value }));
$('hangup').addEventListener('click', () => attempt('phone:call', { from: $('number').value, end: true }));
$('phone-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ((await attempt('phone:sms', { from: $('number').value, text: $('message-text').value })).ok) toast('SMS ist unterwegs');
});
$('microphone').addEventListener('change', async () => { if (!(await attempt('phone:microphone', $('microphone').checked)).ok) $('microphone').checked = !$('microphone').checked; });
$('library').addEventListener('click', () => api.invoke('phone:library'));

/* ---------- size ---------- */

// Transparent windows have no resizable border, so the corner of the case takes over.
let resize = null;
$('grip').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  $('grip').setPointerCapture(e.pointerId);
  const box = stage.getBoundingClientRect();
  resize = { x: e.screenX, y: e.screenY, width: box.width, height: box.height, side: 0 };
  document.body.classList.add('resizing');
});
$('grip').addEventListener('pointermove', (e) => {
  if (!resize) return;
  const factor = Math.max((resize.width + e.screenX - resize.x) / resize.width, (resize.height + e.screenY - resize.y) / resize.height);
  const queued = resize.side;
  resize.side = Math.max(resize.width, resize.height) * factor;
  if (!queued) requestAnimationFrame(() => { if (resize?.side) { api.send('phone:resize', resize.side); resize.side = 0; } });
});
for (const type of ['pointerup', 'pointercancel']) {
  $('grip').addEventListener(type, () => { resize = null; document.body.classList.remove('resizing'); });
}
addEventListener('keydown', (e) => {
  if (!e.ctrlKey || !['+', '-', '0'].includes(e.key)) return;
  e.preventDefault();
  const side = Math.max(stage.clientWidth, stage.clientHeight);
  api.send('phone:resize', e.key === '0' ? 0 : side * (e.key === '+' ? 1.1 : 1 / 1.1));
});

drawIcons();
for (const button of document.querySelectorAll('[data-tip]')) setTip(button, button.dataset.tip);
showBattery();
