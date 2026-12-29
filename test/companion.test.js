'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');
const tls = require('node:tls');
const { Companion, Packets, createIdentity, fingerprint, message, packet } = require('../src/main/companion');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-test-'));
after(() => fs.rmSync(home, { recursive: true, force: true }));
const apk = path.join(home, 'app.apk');
const page = path.join(home, 'page.html');
fs.writeFileSync(apk, 'APK');
fs.writeFileSync(page, 'PAGE');

let count = 0;
const create = (file = path.join(home, `phones${++count}.json`)) => new Companion({ file, page, apk, host: '127.0.0.1' });
const close = async (companion) => { companion.closePairing(); (await companion.running)?.close(); };
const linkOf = (url) => new URLSearchParams(new URL(url).hash.slice(1));

/** Plays the phone. */
class Phone {
  constructor(port) {
    this.inbox = [];
    this.socket = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false });
    this.socket.on('error', () => {});
    const packets = new Packets((type, content) => { this.inbox.push({ type, content: Buffer.from(content) }); this.wake?.(); });
    packets.limit = 1 << 21; // same as in Link.java
    this.socket.on('data', (chunk) => packets.push(chunk));
    this.closed = once(this.socket, 'close');
  }
  send(content) { this.socket.write(message(content)); }
  hello(more) { this.send({ type: 'hello', protocol: 1, id: 'a1b2c3d4e5f60718', name: 'Testhandy', android: '16', width: 1080, height: 2400, ...more }); }
  async next(kind) {
    for (;;) {
      while (this.inbox.length) {
        const { type, content } = this.inbox.shift();
        const m = type === 1 ? JSON.parse(content) : { type, content };
        if (!kind || m.type === kind) return m;
      }
      await new Promise((resolve) => { this.wake = resolve; });
    }
  }
}

test('Selbst gebautes Zertifikat hält einer echten TLS-Verbindung stand', async () => {
  const { key, cert } = createIdentity();
  const server = tls.createServer({ key, cert, minVersion: 'TLSv1.3' }, (s) => s.end('ok')).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const socket = tls.connect({ host: '127.0.0.1', port: server.address().port, ca: cert, checkServerIdentity: () => undefined });
  await once(socket, 'secureConnect');
  assert.equal(socket.authorized, true);
  assert.equal(socket.getPeerCertificate().fingerprint256.replaceAll(':', '').toLowerCase(), fingerprint(cert));
  socket.destroy();
  server.close();
});

test('Pakete kommen heil an, egal wie sie zerstückelt werden', () => {
  const stream = Buffer.concat([packet(1, Buffer.from('{}')), packet(2, Buffer.alloc(3000, 7)), packet(4, Buffer.alloc(0))]);
  for (const size of [1, 4, 7, 5000]) {
    const got = [];
    const packets = new Packets((type, content) => got.push([type, content.length]));
    for (let i = 0; i < stream.length; i += size) packets.push(stream.subarray(i, i + size));
    assert.deepEqual(got, [[1, 2], [2, 3000], [4, 0]]);
  }
  assert.throws(() => new Packets(() => {}).push(Buffer.from([1, 0xff, 0, 0, 0])));
});

test('Koppeln, übertragen, trennen und mit dem Schlüssel wiederkommen', async () => {
  const companion = create();
  const url = await companion.openPairing();
  const link = linkOf(url);
  const web = `http://127.0.0.1:${new URL(url).port}`;
  assert.equal(await (await fetch(`${web}/`)).text(), 'PAGE');
  assert.equal(await (await fetch(`${web}/PhoneEmulator.apk`)).text(), 'APK');
  assert.equal((await fetch(`${web}/../package.json`)).status, 404);

  const phone = new Phone(Number(link.get('p')));
  phone.hello({ secret: link.get('s') });
  const [session] = await once(companion, 'session');
  const { token } = await phone.next('welcome');
  assert.ok(token.length > 30);
  assert.deepEqual([session.state, session.device.name, session.device.android, session.device.id], ['starting', 'Testhandy', 'Android 16', 'real-a1b2c3d4e5f60718']);
  assert.ok(!fs.readFileSync(companion.file, 'utf8').includes(token), 'token must not be stored');
  await assert.rejects(fetch(`${web}/`), 'page ends with the pairing');

  phone.send({ type: 'size', width: 2400, height: 1080, control: true });
  await once(session, 'state');
  assert.deepEqual([session.state, session.landscape, session.device.width, session.control], ['running', true, 1080, true]);

  const picture = once(session, 'video');
  phone.socket.write(packet(2, Buffer.from([1, 9, 8])));
  assert.deepEqual((await picture)[0], { key: true, data: new Uint8Array([9, 8]) });

  const sound = once(session, 'audio');
  phone.socket.write(packet(3, Buffer.from([1, 2, 3, 4])));
  assert.deepEqual((await sound)[0], new Uint8Array([1, 2, 3, 4]));

  session.touch([{ id: 0, x: .5, y: .25, down: true }]);
  assert.deepEqual((await phone.next('touch')).touches, [{ id: 0, x: .5, y: .25, down: true }]);
  session.key('Power', 'keydown');
  session.key('Power', 'keyup');
  session.typeText('ü');
  assert.equal((await phone.next()).key, 'Power');
  assert.equal((await phone.next()).text, 'ü');

  const file = path.join(home, 'größe.bin');
  fs.writeFileSync(file, Buffer.alloc(700_000, 3));
  const pushed = session.push(file);
  assert.equal((await phone.next('file')).name, 'größe.bin');
  let received = 0;
  while (received < 700_000) received += (await phone.next(4)).content.length;
  await phone.next('file-end');
  phone.send({ type: 'file-done' });
  await pushed;

  phone.send({ type: 'bye' });
  assert.deepEqual(await once(session, 'state'), ['stopped', null]);
  await phone.closed;

  // After a restart of the PC app the token is enough.
  const { port } = companion.data;
  await close(companion);
  const again = create(companion.file);
  await again.running;
  assert.equal(again.data.port, port);
  const back = new Phone(port);
  back.hello({ token, name: 'Neuer Name' });
  const [second] = await once(again, 'session');
  assert.equal((await back.next('welcome')).token, undefined);
  assert.deepEqual(again.devices().map((d) => d.name), ['Neuer Name']);
  back.socket.destroy();
  assert.match((await once(second, 'state'))[1], /abgerissen/);

  again.forget('real-a1b2c3d4e5f60718');
  assert.equal(again.running, null);
  await close(companion);
});

test('Ohne gültigen Schlüssel kommt niemand herein', async () => {
  const companion = create();
  companion.on('session', () => assert.fail('must not connect'));
  const first = linkOf(await companion.openPairing());
  const link = linkOf(await companion.openPairing()); // a new code replaces the old one
  const port = Number(link.get('p'));
  const refused = async (more) => {
    const phone = new Phone(port);
    phone.hello(more);
    const { type, text } = await phone.next();
    await phone.closed;
    assert.equal(type, 'denied');
    return text;
  };
  assert.match(await refused({ secret: first.get('s') }), /gilt nicht mehr/);
  assert.match(await refused({ secret: '' }), /nicht mehr angemeldet/);
  assert.match(await refused({ token: 'x' }), /nicht mehr angemeldet/);
  assert.match(await refused({ secret: ['x'] }), /gilt nicht mehr/);
  assert.match(await refused({ secret: link.get('s'), protocol: 9 }), /passt nicht/);
  for (const bad of [{ id: '../x', secret: link.get('s') }, { width: 1e9, secret: link.get('s') }]) {
    const phone = new Phone(port);
    phone.hello(bad);
    await phone.closed;
    assert.deepEqual(phone.inbox, []);
  }
  assert.deepEqual(companion.devices(), []);
  companion.closePairing();
  assert.equal(companion.running, null);
});
