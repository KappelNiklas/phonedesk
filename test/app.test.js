'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'phoneemulator-'));
process.env.PHONEEMULATOR_HOME = home;
process.env.PHONEEMULATOR_ONLY_OWN_SDK = '1';
const avd = require('../src/main/avd');
const setup = require('../src/main/setup');
const { explainInstall } = require('../src/main/emulator');
after(() => fs.rmSync(home, { recursive: true, force: true }));

function fakeImage(id) {
  const dir = path.join(home, 'sdk', 'system-images', ...id.split('/'), 'x86_64');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['system.img', 'ramdisk.img']) fs.writeFileSync(path.join(dir, f), '');
  return id;
}

test('Android-Versionen bekommen ihren Verkaufsnamen', () => {
  assert.equal(avd.androidName('36'), 'Android 16');
  assert.equal(avd.androidName('37.0'), 'Android 17');
  assert.equal(avd.androidName('37.2'), 'Android 17 (37.2)');
});

test('Gerät anlegen, auflisten und löschen', () => {
  const image = fakeImage('android-36/google_apis_playstore');
  const options = { name: 'Größe / Test', image, profile: 'phone', ram: 4096, storage: 16 };
  const id = avd.createDevice(options);
  assert.equal(id, 'Gro_e_Test');
  const second = avd.createDevice(options);
  assert.notEqual(second, id);

  const [device] = avd.listDevices();
  assert.equal(device.name, 'Größe / Test');
  assert.equal(device.playStore, true);
  assert.deepEqual([device.width, device.height, device.ram], [1080, 2400, 4096]);
  const config = avd.readIni(path.join(avd.avdDir(id), 'config.ini'));
  assert.equal(config['PlayStore.enabled'], 'yes');
  assert.ok(path.isAbsolute(config['image.sysdir.1']));

  avd.deleteDevice(id);
  avd.deleteDevice(second);
  assert.deepEqual(avd.listDevices(), []);
});

test('Zeilenumbrüche im Namen können keine Einstellungen einschleusen', () => {
  const image = fakeImage('android-36/google_apis');
  const id = avd.createDevice({ name: 'a\nhw.ramSize=1', image, profile: 'phone' });
  assert.equal(avd.readIni(path.join(avd.avdDir(id), 'config.ini'))['hw.ramSize'], '4096M');
  avd.deleteDevice(id);
});

test('Gehäusefarbe wird gemerkt, Unbekanntes wird Graphit', () => {
  const image = fakeImage('android-36/google_apis');
  const mint = avd.createDevice({ name: 'a', image, profile: 'tablet', color: 'minze' });
  const other = avd.createDevice({ name: 'b', image, profile: 'phone', color: 'x\nhw.ramSize=1' });
  assert.deepEqual(avd.listDevices().map((d) => d.color).sort(), ['graphit', 'minze']);
  avd.deleteDevice(mint);
  avd.deleteDevice(other);
});

test('Geräte-IDs dürfen nicht aus dem Datenordner herausführen', () => {
  for (const id of ['..', '../x', 'a\\b', '', 'a.b', null]) assert.throws(() => avd.deleteDevice(id));
});

const pkg = (id, { channel = 0, os: host = '', url = 'x.zip', major = 1 } = {}) => `<remotePackage path="${id}"><revision><major>${major}</major></revision><uses-license ref="lic"/>
  <channelRef ref="channel-${channel}"/><archives><archive><complete><size>10</size><checksum type="sha1">${'a'.repeat(40)}</checksum><url>${url}</url></complete>${host ? `<host-os>${host}</host-os>` : ''}</archive></archives></remotePackage>`;

test('Katalog: nur stabile Pakete für Windows mit harmlosen Dateinamen', () => {
  const { packages, licenses } = setup.parseRepository(`<license id="lic" type="text">A &amp; B</license>
    ${pkg('ok')}${pkg('win', { os: 'windows' })}${pkg('linux', { os: 'linux' })}${pkg('beta', { channel: 1 })}${pkg('evil', { url: '../../evil.zip' })}`, 'https://example.test/');
  assert.deepEqual(packages.map((p) => p.id), ['ok', 'win']);
  assert.equal(packages[0].url, 'https://example.test/x.zip');
  assert.equal(licenses.lic, 'A & B');
});

test('Versionen werden als Zahlen verglichen', () => {
  assert.ok(setup.compareVersions([37, 10, 0], [37, 9, 9]) > 0);
  assert.equal(setup.compareVersions([37], [37, 0, 0]), 0);
});

test('Installationsfehler werden verständlich', () => {
  assert.match(explainInstall('Failure [INSTALL_FAILED_NO_MATCHING_ABIS: x]'), /Prozessortyp/);
});
