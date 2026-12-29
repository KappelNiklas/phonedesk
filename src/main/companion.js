'use strict';
// Connects real phones. The phone app comes from companion/, its counterpart to this file is Link.java.
const { EventEmitter, once } = require('node:events');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');

const PROTOCOL = 1;
const JSON_PACKET = 1, VIDEO_PACKET = 2, AUDIO_PACKET = 3, FILE_PACKET = 4;
const PORT = 47615;
const LOST = 'Die Verbindung zum Handy ist abgerissen.';
const COLORS = ['kobalt', 'minze', 'flieder', 'mandarine', 'porzellan', 'graphit'];

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const same = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

/* ---------- certificate ---------- */

/** One element of the format that certificates are written in: type, length, content. */
function der(type, ...parts) {
  const body = Buffer.concat(parts);
  const length = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([type, ...length]), body]);
}

/** A key pair with a certificate signed by itself. Phones recognise the PC by its fingerprint, so nothing else in it matters. */
function createIdentity() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const algorithm = der(0x30, der(0x06, Buffer.from('2a8648ce3d040302', 'hex'))); // ecdsa-with-SHA256
  const name = der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from('PhoneEmulator')))));
  const time = (text) => der(0x17, Buffer.from(text));
  const serial = crypto.randomBytes(12);
  serial[0] = serial[0] & 0x3f | 0x40; // positive and without a leading zero
  const content = der(0x30, der(0x02, serial), algorithm, name, der(0x30, time('200101000000Z'), time('491231235959Z')), name, publicKey.export({ type: 'spki', format: 'der' }));
  const cert = der(0x30, content, algorithm, der(0x03, Buffer.from([0]), crypto.sign('sha256', content, privateKey)));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`,
  };
}

const fingerprint = (cert) => sha256(new crypto.X509Certificate(cert).raw);

/* ---------- network ---------- */

/** Addresses under which the phone may reach this PC, the most likely one first. */
async function addresses() {
  // Asks Windows which address it would use for the internet. Nothing is sent.
  const route = await new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const done = (address) => { socket.close(); resolve(address); };
    socket.once('error', () => done(null));
    socket.connect(53, '8.8.8.8', () => done(socket.address().address));
  });
  const score = ({ name, address }) => (address === route ? 1 : 0)
    + (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address) ? 2 : 0)
    - (/vethernet|virtualbox|vmware|hyper-v|wsl|docker|tailscale|zerotier|vpn|tap|tun|wireguard/i.test(name) ? 4 : 0);
  return Object.entries(os.networkInterfaces())
    .flatMap(([name, list]) => list.filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => ({ name, address: a.address })))
    .sort((a, b) => score(b) - score(a)).map((a) => a.address).slice(0, 4);
}

/** Listens on the port or the next free one. */
function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    let left = 20;
    const retry = (e) => { if (['EADDRINUSE', 'EACCES'].includes(e.code) && left--) server.listen(++port, host); else reject(e); };
    server.on('error', retry);
    server.once('listening', () => { server.off('error', retry); server.on('error', () => {}); resolve(server.address().port); });
    server.listen(port, host);
  });
}

/** Cuts the stream into packets: one byte type, four bytes length, content. */
class Packets {
  constructor(onPacket) { Object.assign(this, { onPacket, chunks: [], length: 0, need: 5, limit: 1 << 16 }); }

  push(chunk) {
    this.chunks.push(chunk);
    this.length += chunk.length;
    while (this.length >= this.need) {
      const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
      this.chunks = [all];
      const size = all.readUInt32BE(1);
      if (size > this.limit) throw new Error('Packet is too long');
      this.need = 5 + size;
      if (all.length < this.need) return;
      const rest = all.subarray(this.need);
      Object.assign(this, { chunks: [rest], length: rest.length, need: 5 });
      this.onPacket(all[0], all.subarray(5, 5 + size));
    }
  }
}

function packet(type, content) {
  const head = Buffer.alloc(5);
  head[0] = type;
  head.writeUInt32BE(content.length, 1);
  return Buffer.concat([head, content]);
}
const message = (content) => packet(JSON_PACKET, Buffer.from(JSON.stringify(content)));

/* ---------- connected phone ---------- */

/** A connected phone. Can be used like the Session of an emulated device. Emits: state, size, video, audio, sound, power, clipboard, control. */
class RealSession extends EventEmitter {
  constructor(socket, device) {
    super();
    this.real = true;
    this.socket = socket;
    this.device = device;
    this.state = 'starting'; // until the screen is shared on the phone
    this.error = null;
    this.control = false;
    this.seen = Date.now();
    this.pulse = setInterval(() => { if (Date.now() - this.seen > 12_000) this.finish(LOST); else this.send({ type: 'ping' }); }, 3000);
    socket.on('close', () => this.finish(LOST));
  }

  receive(type, content) {
    if (this.state === 'stopped') return;
    this.seen = Date.now();
    // A copy, because sending a part to a window would drag its whole buffer along.
    if (type === VIDEO_PACKET && this.state === 'running') this.emit('video', { key: content[0] === 1, data: new Uint8Array(content.subarray(1)) });
    if (type === AUDIO_PACKET && this.state === 'running' && content.length % 4 === 0) this.emit('audio', new Uint8Array(content));
    if (type !== JSON_PACKET) return;
    const m = JSON.parse(content.toString());
    switch (m.type) {
      case 'size': {
        const { width, height } = m;
        if (!validSize(width, height)) return;
        this.landscape = width > height;
        Object.assign(this.device, { width: Math.min(width, height), height: Math.max(width, height) });
        this.setControl(m.control);
        this.emit('size');
        this.setState('running');
        break;
      }
      case 'control': this.setControl(m.on); break;
      case 'sound': this.sound = Boolean(m.on); this.emit('sound', this.sound); break;
      case 'power': this.emit('power', Boolean(m.on)); break;
      case 'clipboard': if (typeof m.text === 'string') this.emit('clipboard', m.text); break;
      case 'file-done': if (m.error) this.job?.reject(new Error(String(m.error))); else this.job?.resolve(); break;
      case 'trouble': this.finish(String(m.text)); break;
      case 'bye': this.finish(null); break;
      default:
    }
  }

  setControl(on) { this.control = Boolean(on); this.emit('control', this.control); }

  setState(state, error = null) {
    if (this.state === state) return;
    this.state = state;
    this.error = error;
    this.emit('state', state, error);
  }

  send(content) { if (this.state !== 'stopped') this.socket.write(message(content)); }

  /** Asks for a picture that a window can start with. */
  refresh() { this.send({ type: 'sync' }); }
  /** x and y go from 0 to 1. */
  touch(touches) { this.send({ type: 'touch', touches }); }
  key(key, eventType) { if (eventType !== 'keyup') this.send({ type: 'key', key }); }
  typeText(text) { this.send({ type: 'text', text }); }
  paste(text) { this.send({ type: 'text', text }); }
  shortcut(letter) { this.send({ type: 'shortcut', letter }); }
  call() { return Promise.reject(new Error('Das geht nur mit emulierten Geräten.')); }

  /** Copies a file to the Downloads folder. */
  async push(file) {
    if (this.job) throw new Error('Es wird schon eine Datei übertragen.');
    const answer = new Promise((resolve, reject) => { this.job = { resolve, reject }; });
    answer.catch(() => {}); // is awaited later
    try {
      this.send({ type: 'file', name: path.basename(file) });
      for await (const piece of fs.createReadStream(file, { highWaterMark: 1 << 18 })) {
        if (!this.socket.write(packet(FILE_PACKET, piece))) await Promise.race([once(this.socket, 'drain'), answer]);
      }
      this.send({ type: 'file-end' });
      await answer;
    } finally { this.job = null; }
  }

  async stop() {
    this.send({ type: 'bye' });
    this.finish(null);
  }

  finish(error) {
    if (this.state === 'stopped') return;
    clearInterval(this.pulse);
    this.setState('stopped', error);
    this.job?.reject(new Error(LOST));
    // Lets the goodbye go out before the connection closes.
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
  }
}

/* ---------- server ---------- */

const validSize = (width, height) => [width, height].every((n) => Number.isInteger(n) && n >= 100 && n <= 10_000);
const deviceId = (id) => `real-${id}`;

/** Keeps the paired phones and waits for them. Emits: session, change. */
class Companion extends EventEmitter {
  /** file keeps the paired phones, page and apk are what the phone gets to see while pairing. */
  constructor({ file, page, apk, host = '0.0.0.0' }) {
    super();
    Object.assign(this, { file, page, apk, host });
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { this.data = { phones: [] }; }
    if (this.data.phones.length) this.start().catch(() => {});
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    this.emit('change');
  }

  devices() { return this.data.phones.map(describe); }

  /** Waits for phones. Runs only while there is one to wait for. */
  start() {
    this.running ??= (async () => {
      if (!this.data.key) Object.assign(this.data, createIdentity());
      const server = tls.createServer({ key: this.data.key, cert: this.data.cert, minVersion: 'TLSv1.3', handshakeTimeout: 5000 }, (socket) => this.welcome(socket));
      server.maxConnections = 20;
      const port = await listen(server, this.data.port || PORT, this.host);
      if (port !== this.data.port) { this.data.port = port; this.save(); }
      return server;
    })();
    this.running.catch(() => { this.running = null; });
    return this.running;
  }

  stopIdle() {
    if (this.secret || this.data.phones.length || !this.running) return;
    this.running.then((server) => server.close(), () => {});
    this.running = null;
  }

  /** Starts the page for the phone and returns its address, which holds a secret that works once. */
  async openPairing() {
    const hosts = await addresses();
    if (!hosts.length) throw new Error('Der PC ist mit keinem Netzwerk verbunden.');
    this.closePairing();
    const secret = this.secret = crypto.randomBytes(16).toString('base64url');
    try {
      await this.start();
      const web = this.web = http.createServer((request, response) => this.serve(request, response));
      const port = await listen(web, this.data.port + 1, this.host);
      if (this.secret !== secret) { web.close(); throw new Error('Abgebrochen'); }
      const link = new URLSearchParams({ h: [...hosts, `${os.hostname()}.local`].join(','), p: this.data.port, f: fingerprint(this.data.cert), s: secret });
      // Everything after the # stays on the phone and is never sent over the open connection.
      return `http://${hosts[0]}:${port}/#${link.toString().replaceAll('%2C', ',')}`;
    } catch (e) {
      if (this.secret === secret) this.closePairing();
      throw e;
    }
  }

  closePairing() {
    this.secret = null;
    this.web?.close();
    this.web = null;
    this.stopIdle();
  }

  serve(request, response) {
    const files = { '/': [this.page, 'text/html; charset=utf-8'], '/PhoneEmulator.apk': [this.apk, 'application/vnd.android.package-archive'] };
    const [file, type] = files[request.url.split('?')[0]] || [];
    if (!file || !['GET', 'HEAD'].includes(request.method)) { response.writeHead(404).end(); return; }
    const body = fs.readFileSync(file);
    response.writeHead(200, {
      'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      ...(file === this.apk ? { 'Content-Disposition': 'attachment; filename="PhoneEmulator.apk"' } : { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'" }),
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  }

  /** Someone connected. Whoever does not introduce themselves correctly right away has to leave. */
  welcome(socket) {
    socket.setNoDelay(true);
    socket.on('error', () => {});
    const impatient = setTimeout(() => socket.destroy(), 5000);
    let session = null;
    const packets = new Packets((type, content) => {
      if (session) { session.receive(type, content); return; }
      const hello = JSON.parse(content.toString());
      const { phone, token, refused } = this.identify(hello);
      if (refused) { socket.end(message({ type: 'denied', text: refused })); return; }
      clearTimeout(impatient);
      packets.limit = 8 << 20;
      socket.write(message({ type: 'welcome', pc: os.hostname(), ...(token && { token }) }));
      session = new RealSession(socket, describe(phone));
      this.emit('session', session, Boolean(token));
    });
    socket.on('data', (chunk) => { try { packets.push(chunk); } catch { socket.destroy(); } });
    socket.on('close', () => clearTimeout(impatient));
  }

  /** Checks the first message of a phone. New ones need the secret from the code, known ones their token. */
  identify(hello) {
    const { id, width, height } = hello;
    if (hello.type !== 'hello' || typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id) || !validSize(width, height)) throw new Error('Not a phone');
    if (hello.protocol !== PROTOCOL) return { refused: 'Die App passt nicht zur Version auf dem PC. Scanne dort den Code und lade die App neu.' };
    const { phones } = this.data;
    let phone = phones.find((p) => p.id === id);
    let token;
    if (this.secret && same(hello.secret, this.secret)) {
      if (!phone) phones.push(phone = { id, color: COLORS[phones.length % COLORS.length], created: Date.now() });
      token = crypto.randomBytes(24).toString('base64url');
      phone.token = sha256(token);
    } else if (!phone || !same(sha256(String(hello.token)), phone.token)) {
      return { refused: hello.secret ? 'Dieser Code gilt nicht mehr. Öffne ihn am PC neu und scanne ihn noch einmal.' : 'Dieses Handy ist am PC nicht mehr angemeldet. Scanne dort den Code noch einmal.' };
    }
    Object.assign(phone, {
      name: String(hello.name || '').replace(/\p{C}/gu, '').trim().slice(0, 40) || 'Handy',
      android: /^[\d.]{1,8}$/.test(hello.android) ? hello.android : '',
      width: Math.min(width, height), height: Math.max(width, height),
    });
    this.save();
    if (token) this.closePairing();
    return { phone, token };
  }

  forget(id) {
    this.data.phones = this.data.phones.filter((p) => deviceId(p.id) !== id);
    this.save();
    this.stopIdle();
  }
}

/** What the windows get to know about a phone, in the same shape as an emulated device. */
function describe({ id, name, android, color, width, height, created }) {
  return { id: deviceId(id), real: true, name, color, width, height, created, android: `Android ${android}`.trim(), version: android.split('.')[0], radius: height / width < 1.55 ? .035 : .1 };
}

module.exports = { Companion, Packets, addresses, createIdentity, fingerprint, message, packet };
