'use strict';
const { EventEmitter } = require('node:events');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const { ADB, AVD_HOME, DATA, EMULATOR, LOCAL, toolsRoot } = require('./paths');
const { readIni } = require('./avd');

const PROTO = path.join(__dirname, '..', '..', 'proto', 'emulator_controller.proto');
const DISCOVERY = path.join(LOCAL, 'Temp', 'avd', 'running');
// Prints byte 4, which marks the end of a command in the long-lived shell.
const END_MARK = String.raw`printf '\004'`;
const BOOT_TIMEOUT = 5 * 60_000;

const definition = protoLoader.loadSync(PROTO, { keepCase: true, enums: String, longs: Number, defaults: true });
const { EmulatorController } = grpc.loadPackageDefinition(definition).android.emulation.control;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/** Console port is even, adb sits right above it. adb only auto-detects 5554 to 5682. */
async function findPorts(taken) {
  for (let port = 5554; port <= 5680; port += 2) {
    if (taken.has(port)) continue;
    if (await portFree(port) && await portFree(port + 1) && await portFree(port + 3000)) return port;
  }
  throw new Error('Kein freier Port für ein weiteres Gerät gefunden.');
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** The engine publishes ports and the access token of every running device here. */
function runningInstances() {
  let files = [];
  try { files = fs.readdirSync(DISCOVERY); } catch { return []; }
  return files.flatMap((f) => {
    const pid = Number(/^pid_(\d+)\.ini$/.exec(f)?.[1]);
    if (!pid || !alive(pid)) return [];
    const ini = readIni(path.join(DISCOVERY, f));
    if (!ini || !ini['grpc.port']) return [];
    return [{ pid, avd: ini['avd.id'], dir: path.resolve(ini['avd.dir'] || '.'), port: Number(ini['port.serial']), grpcPort: Number(ini['grpc.port']), token: ini['grpc.token'] }];
  });
}

function adb(args, { timeout = 60_000 } = {}) {
  const root = toolsRoot();
  if (!root) return Promise.reject(new Error('adb ist nicht installiert.'));
  return new Promise((resolve, reject) => {
    execFile(ADB(root), args, { timeout, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message).trim()));
      else resolve(stdout);
    });
  });
}

/** One running device. Emits: state, frame, power, clipboard, audio. */
class Session extends EventEmitter {
  static ports = new Set();

  constructor(device) {
    super();
    this.device = device;
    this.state = 'stopped';
    this.error = null;
    this.size = null;
    this.displayOn = true;
    this.calls = new Set();
    this.log = '';
  }

  get serial() { return `emulator-${this.port}`; }

  setState(state, error = null) {
    if (this.state === state && this.error === error) return;
    this.state = state;
    this.error = error;
    this.emit('state', state, error);
  }

  async start({ coldBoot = false, wipe = false, prepare = null } = {}) {
    const root = toolsRoot();
    if (!root) throw new Error('Die Android-Engine ist nicht installiert.');
    this.stopping = false;
    this.setState('starting');

    // Left over from a crashed app: attach instead of failing on a locked disk.
    let info = this.discover();
    if (!info) {
      this.port = await findPorts(Session.ports);
      Session.ports.add(this.port);
      this.launch(root, { coldBoot, wipe });
      const deadline = Date.now() + 60_000;
      while (!(info = this.discover())) {
        if (this.state === 'stopped') return;
        if (Date.now() > deadline) { this.kill(); return this.finish('Die Engine hat nicht geantwortet.'); }
        await sleep(150);
      }
    }
    Object.assign(this, { port: info.port, pid: info.pid });
    if (this.stopping) return;
    Session.ports.add(this.port);

    this.client = new EmulatorController(`127.0.0.1:${info.grpcPort}`, grpc.credentials.createInsecure(), {
      'grpc.max_receive_message_length': 64 << 20,
      'grpc.enable_http_proxy': 0,
    });
    this.meta = new grpc.Metadata();
    if (info.token) this.meta.add('authorization', `Bearer ${info.token}`);

    await this.waitForBoot(prepare);
  }

  discover() {
    const dir = path.join(AVD_HOME, `${this.device.id}.avd`).toLowerCase();
    return runningInstances().find((i) => i.dir.toLowerCase() === dir);
  }

  launch(root, { coldBoot, wipe }) {
    const args = ['-avd', this.device.id, '-no-window', '-port', `${this.port}`, '-grpc', `${this.port + 3000}`, '-grpc-use-token',
      '-gpu', 'host', '-no-boot-anim', '-no-metrics', '-crash-report-mode', 'disabled'];
    if (coldBoot) args.push('-no-snapshot-load');
    if (wipe) args.push('-wipe-data');
    const child = spawn(EMULATOR(root), args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ANDROID_AVD_HOME: AVD_HOME, ANDROID_SDK_ROOT: root, ANDROID_HOME: root },
    });
    this.child = child;
    const collect = (chunk) => { this.log = (this.log + chunk).slice(-60_000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (e) => this.finish(`Engine konnte nicht starten: ${e.message}`));
    child.on('exit', (code) => {
      this.writeLog();
      this.finish(this.stopping || code === 0 ? null : explain(this.log, code));
    });
  }

  writeLog() {
    try { fs.writeFileSync(path.join(DATA, 'last-run.log'), this.log); } catch { /* diagnostics only */ }
  }

  async waitForBoot(prepare) {
    this.setState('booting');
    const deadline = Date.now() + BOOT_TIMEOUT;
    while (this.state === 'booting') {
      const status = await this.call('getStatus', {}, 3000).catch(() => null);
      if (status?.booted) {
        if (prepare) await this.prepare(prepare).catch(() => {});
        if (this.state !== 'booting') return;
        // The PC microphone stays off until it is switched on in the side panel.
        await this.call('setMicrophoneState', { realAudioEnabled: false }).catch(() => {});
        this.setState('running');
        this.watchClipboard();
        this.watchAudio();
        return;
      }
      if (this.pid && !alive(this.pid)) return this.finish('Die Engine wurde unerwartet beendet.');
      if (Date.now() > deadline) return this.finish('Android ist nach fünf Minuten nicht hochgefahren.');
      await sleep(400);
    }
  }

  /** Sets up a fresh device. onDone is only called when everything went through, so it is tried again otherwise. */
  async prepare({ locale, onDone }) {
    // On a PC where adb was not running yet, it needs a moment to find the device.
    for (let i = 0; i < 40 && this.state === 'booting' && !(await this.shell('echo ready').catch(() => '')).includes('ready'); i++) await sleep(500);
    const change = locale && locale !== 'en-US';
    for (let attempt = 0; attempt < 3 && this.state === 'booting'; attempt++) {
      // Show the touch keyboard next to a physical one, and do not mistake the mouse for a stylus.
      await this.shell('settings put secure show_ime_with_hard_keyboard 1; settings put secure stylus_handwriting_enabled 0');
      // Umlauts are pasted, which would show a clipboard notice for every single one.
      await this.shell('settings put secure clipboard_show_access_notifications 0');
      if (change) {
        // Android only reads this setting while booting. Every other way needs root, which Play Store images do not have.
        await this.shell(`settings put system system_locales ${locale}`);
        // Settings reach the disk up to two seconds later, a restart before that would lose them.
        await sleep(3000);
        await this.shell('sync');
        if (!await this.reboot()) return;
      }
      const kept = await this.shell(change ? 'settings get system system_locales' : 'settings get secure stylus_handwriting_enabled');
      if (!/^(null)?$/.test(kept.trim())) { onDone(); return; }
    }
  }

  /** Restarts Android and waits until it is up again. */
  async reboot() {
    const boot = () => this.shell('cat /proc/sys/kernel/random/boot_id; getprop sys.boot_completed').then((s) => s.trim().split(/\s+/), () => []);
    const [before] = await boot();
    await adb(['-s', this.serial, 'reboot'], { timeout: 20_000 });
    const deadline = Date.now() + 3 * 60_000;
    while (this.state === 'booting' && Date.now() < deadline) {
      await sleep(700);
      const [id, done] = await boot();
      if (id && id !== before && done === '1') return true;
    }
    return false;
  }

  call(method, request, timeout = 10_000) {
    return new Promise((resolve, reject) => {
      if (!this.client) return reject(new Error('Gerät läuft nicht.'));
      this.client[method](request, this.meta, { deadline: Date.now() + timeout }, (err, res) => (err ? reject(err) : resolve(res)));
    });
  }

  stream(method, request, onData, onEnd) {
    const call = this.client[method](request, this.meta);
    this.calls.add(call);
    let ended = false;
    const end = (err) => { this.calls.delete(call); if (!ended) { ended = true; onEnd?.(err); } };
    call.on('data', onData);
    call.on('error', end);
    call.on('end', () => end(null));
    return call;
  }

  /** (Re)starts the picture stream so that frames arrive at the size they are shown in. */
  watchScreen(width, height) {
    if (!this.client || this.state === 'stopped') return;
    this.size = { width, height };
    const previous = this.screen;
    let first = true;
    const call = this.stream('streamScreenshot', { format: 'RGB888', width, height }, (image) => {
      if (this.screen !== call) return;
      if (first) { first = false; previous?.cancel(); }
      const { width: w, height: h, rotation } = image.format;
      this.checkPower(image.image);
      this.emit('frame', { width: w, height: h, rotation: rotation?.rotation || 'PORTRAIT', data: image.image });
    }, () => {
      if (this.screen !== call) return;
      this.screen = null;
      // The engine closes the stream when the display is reconfigured.
      if (this.state === 'running' || this.state === 'booting') setTimeout(() => this.screen || this.watchScreen(this.size.width, this.size.height), 500);
    });
    this.screen = call;
    // Previous stream keeps running until the first new frame, but must not outlive an idle screen.
    if (previous) setTimeout(() => previous.cancel(), 1000);
  }

  watchClipboard() {
    this.stream('streamClipboard', {}, ({ text }) => {
      if (!text || text === this.injected || text === this.guestClip) return;
      this.guestClip = text;
      this.emit('clipboard', text);
    });
  }

  /** Without its own window the engine stays silent, so the sound is played by the app. */
  watchAudio() {
    this.stream('streamAudio', { samplingRate: 48000, channels: 'Stereo', format: 'AUD_FMT_S16', mode: 'MODE_REAL_TIME' }, ({ audio }) => {
      if (audio.some((byte) => byte !== 0)) this.emit('audio', audio);
    }, () => { if (this.state === 'running') setTimeout(() => this.state === 'running' && this.watchAudio(), 1000); });
  }

  /**
   * A display that is switched off ends in a black picture and then sends nothing more.
   * Apps can be black too, so Android is asked before the display counts as off.
   */
  checkPower(image) {
    clearTimeout(this.powerTimer);
    for (let i = 0; i < image.length; i += 997) {
      if (image[i] > 2) { this.setPower(true); return; }
    }
    this.powerTimer = setTimeout(async () => {
      const out = await this.shell('dumpsys power | grep mWakefulness=').catch(() => '');
      if (this.state === 'running') this.setPower(!/Asleep|Dozing/.test(out));
    }, 400);
  }

  setPower(on) {
    if (this.displayOn === on) return;
    this.displayOn = on;
    this.emit('power', on);
  }

  openInput() {
    if (this.input) return this.input;
    const call = this.client.streamInputEvent(this.meta, () => { if (this.input === call) this.input = null; });
    call.on('error', () => { if (this.input === call) this.input = null; });
    this.calls.add(call);
    this.input = call;
    return call;
  }

  sendInput(event) {
    if (!this.client || this.state === 'stopped') return;
    this.openInput().write(event);
  }

  /** x and y go from 0 to 1 on the unrotated panel. */
  touch(touches) {
    const { width, height } = this.device;
    this.sendInput({ touch_event: { touches: touches.map((t) => ({ x: Math.round(t.x * (width - 1)), y: Math.round(t.y * (height - 1)), identifier: t.id, pressure: t.down ? 512 : 0, touch_major: t.down ? 40 : 0, touch_minor: t.down ? 40 : 0, expiration: 'NEVER_EXPIRE' })) } });
  }

  /** Named keys only. Letters and symbols would depend on the keyboard layout that Android picked. */
  key(key, eventType = 'keypress') { this.sendInput({ key_event: { key, eventType } }); }

  /** Runs a command in a shell that stays open, which takes milliseconds instead of a new adb process. */
  command(line) {
    if (!this.console) {
      const child = spawn(ADB(toolsRoot()), ['-s', this.serial, 'shell', '-T'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      const waiting = [];
      const lost = () => { if (this.console?.child === child) this.console = null; waiting.splice(0).forEach((done) => done()); };
      child.stdout.on('data', (chunk) => { for (const byte of chunk) if (byte === 4) waiting.shift()?.(); });
      child.stdin.on('error', lost);
      child.on('error', lost);
      child.on('exit', lost);
      this.console = { child, waiting };
    }
    const { child, waiting } = this.console;
    return new Promise((resolve) => {
      waiting.push(resolve);
      child.stdin.write(`${line} >/dev/null 2>&1; ${END_MARK}\n`);
    });
  }

  async paste(text) {
    this.guestClip = text;
    await this.pasteFromClipboard(text);
  }

  /** Types ASCII directly. Android cannot type anything else, so that takes a detour through its clipboard. */
  async typeText(text) {
    for (const part of text.match(/[ -~]+|[^ -~]+/g) || []) {
      if (/^[ -~]/.test(part)) {
        // "%s" stands for a space in this command, so it must never arrive in one piece.
        for (const piece of part.split(/(?<=%)(?=s)/)) await this.command(`input text ${quote(piece)}`);
      } else {
        this.injected = part;
        await this.pasteFromClipboard(part);
        if (this.guestClip) await this.call('setClipboard', { text: this.guestClip });
      }
    }
  }

  /** Ctrl plus a letter from a to z. */
  shortcut(letter) { return this.command(`input keycombination 113 ${letter.charCodeAt(0) - 97 + 29}`); }

  async pasteFromClipboard(text) {
    await this.call('setClipboard', { text });
    await sleep(60);
    this.sendInput({ key_event: { codeType: 'Evdev', keyCode: 135, eventType: 'keypress' } }); // KEY_PASTE
    // Apps read the clipboard with a delay, so it must not change right away.
    await sleep(200);
  }

  async rotate(degrees) {
    await adb(['-s', this.serial, 'shell', 'settings', 'put', 'system', 'accelerometer_rotation', '1']).catch(() => {});
    await this.call('setPhysicalModel', { target: 'ROTATION', value: { data: [0, 0, degrees] } });
  }

  screenshot() {
    return this.call('getScreenshot', { format: 'PNG' }).then((image) => image.image);
  }

  async install(file) {
    try {
      const out = await adb(['-s', this.serial, 'install', '-r', file], { timeout: 10 * 60_000 });
      if (!/Success/.test(out)) throw new Error(out.trim());
    } catch (e) {
      throw new Error(explainInstall(e.message));
    }
  }

  async push(file) {
    const target = `/sdcard/Download/${path.basename(file)}`;
    await adb(['-s', this.serial, 'push', file, target], { timeout: 30 * 60_000 });
    // Makes the file show up in gallery and file apps right away.
    await this.shell(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d ${quote(`file://${encodeURI(target)}`)}`).catch(() => {});
  }

  shell(command) { return adb(['-s', this.serial, 'shell', command]); }

  /** Shuts down through the engine so the current state is saved for the next start. */
  async stop() {
    if (this.state === 'stopped' || this.state === 'stopping') return this.stopped();
    const early = this.state === 'starting';
    this.stopping = true;
    this.setState('stopping');
    this.closeStreams();
    // Nothing worth saving yet, and the engine does not listen at this point.
    if (early) this.kill();
    else {
      // While an app like Chrome uses Vulkan the engine cannot save the state and just pulls the plug.
      await adb(['-s', this.serial, 'shell', 'sync'], { timeout: 8000 }).catch(() => {});
      await adb(['-s', this.serial, 'emu', 'kill'], { timeout: 45_000 }).catch(() => {});
    }
    const deadline = Date.now() + 60_000;
    while (this.state !== 'stopped') {
      if (this.pid ? !alive(this.pid) : !this.child) this.finish(null);
      else if (Date.now() > deadline) { this.kill(); this.finish(null); } else await sleep(200);
    }
  }

  stopped() {
    return this.state === 'stopped' ? Promise.resolve() : new Promise((resolve) => {
      const check = (s) => { if (s === 'stopped') { this.off('state', check); resolve(); } };
      this.on('state', check);
    });
  }

  kill() {
    this.stopping = true;
    for (const pid of [this.pid, this.child?.pid]) if (pid) execFile('taskkill', ['/PID', `${pid}`, '/T', '/F'], { windowsHide: true }, () => {});
  }

  closeStreams() {
    clearTimeout(this.powerTimer);
    this.screen = null;
    this.input = null;
    for (const call of this.calls) call.cancel();
    this.calls.clear();
    this.console?.child.kill();
  }

  finish(error) {
    if (this.state === 'stopped') return;
    this.closeStreams();
    this.client?.close();
    this.client = null;
    this.child = null;
    this.pid = null;
    Session.ports.delete(this.port);
    this.setState('stopped', error);
  }
}

const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

function explain(log, code) {
  if (/hypervisor|WHPX|acceleration|VT-x|SVM/i.test(log.split('\n').filter((l) => /ERROR|FATAL|PANIC/.test(l)).join('\n'))) {
    return 'Die Hardware-Virtualisierung ist nicht verfügbar. Schalte sie im BIOS ein (AMD: SVM, Intel: VT-x) und aktiviere unter „Windows-Features“ die „Windows-Hypervisor-Plattform“.';
  }
  const line = log.split(/\r?\n/).filter((l) => /ERROR|FATAL|PANIC/.test(l)).pop();
  return line ? line.replace(/^\s*(ERROR|FATAL|PANIC)\s*[|:]\s*/, '') : `Die Engine wurde mit Code ${code} beendet.`;
}

function explainInstall(message) {
  const reasons = {
    INSTALL_FAILED_NO_MATCHING_ABIS: 'Die App ist nur für einen anderen Prozessortyp gebaut.',
    INSTALL_FAILED_OLDER_SDK: 'Die App braucht eine neuere Android-Version.',
    INSTALL_FAILED_UPDATE_INCOMPATIBLE: 'Die App ist schon mit anderer Signatur installiert. Entferne sie zuerst.',
    INSTALL_FAILED_VERSION_DOWNGRADE: 'Auf dem Gerät ist schon eine neuere Version installiert.',
    INSTALL_FAILED_INSUFFICIENT_STORAGE: 'Auf dem Gerät ist zu wenig Speicher frei.',
    INSTALL_FAILED_MISSING_SPLIT: 'Das ist nur ein Teil einer mehrteiligen App.',
    INSTALL_PARSE_FAILED: 'Die Datei ist keine gültige APK.',
  };
  const hit = Object.keys(reasons).find((k) => message.includes(k));
  return hit ? reasons[hit] : message.split('\n').pop().slice(0, 200);
}

module.exports = { Session, adb, runningInstances, explainInstall };
