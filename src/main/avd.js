'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { AVD_HOME, sdkRoots } = require('./paths');

const PROFILES = {
  phone: { label: 'Handy', width: 1080, height: 2400, density: 420, radius: 0.1 },
  compact: { label: 'Kompakt', width: 1080, height: 2160, density: 480, radius: 0.085 },
  tablet: { label: 'Tablet', width: 1600, height: 2560, density: 320, radius: 0.035 },
};

const COLORS = ['graphit', 'porzellan', 'mandarine', 'minze', 'kobalt', 'flieder'];

const TAGS = {
  google_apis_playstore: 'mit Play Store',
  google_apis: 'mit Google-Diensten, ohne Play Store',
  default: 'ohne Google-Dienste',
};

const ANDROID_VERSIONS = { 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16', 37: '17', 38: '18' };

function androidName(api) {
  const major = parseInt(api, 10);
  const minor = String(api).split('.')[1];
  const base = ANDROID_VERSIONS[major] || `API ${major}`;
  return `Android ${base}${minor && minor !== '0' ? ` (${api})` : ''}`;
}

function parseIni(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0 && !line.startsWith('#')) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

const formatIni = (obj) => Object.entries(obj).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';

function readIni(file) {
  try { return parseIni(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Every x86_64 system image that is on disk. id = "android-36/google_apis_playstore" */
function installedImages() {
  const images = new Map();
  for (const root of sdkRoots()) {
    const base = path.join(root, 'system-images');
    for (const platform of list(base)) {
      for (const tag of list(path.join(base, platform))) {
        const dir = path.join(base, platform, tag, 'x86_64');
        const id = `${platform}/${tag}`;
        if (images.has(id) || !fs.existsSync(path.join(dir, 'system.img')) || !fs.existsSync(path.join(dir, 'ramdisk.img'))) continue;
        images.set(id, { id, dir, tag, api: platform.replace('android-', ''), title: androidName(platform.replace('android-', '')), subtitle: TAGS[tag] || tag });
      }
    }
  }
  return [...images.values()].sort((a, b) => parseFloat(b.api) - parseFloat(a.api) || b.tag.localeCompare(a.tag));
}

function list(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; }
}

const avdDir = (id) => path.join(AVD_HOME, `${assertId(id)}.avd`);
const avdIni = (id) => path.join(AVD_HOME, `${assertId(id)}.ini`);

// Ids come back from the UI and end up in paths, so only accept what createDevice can produce.
function assertId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('Ungültige Geräte-ID');
  return id;
}

function listDevices() {
  let files = [];
  try { files = fs.readdirSync(AVD_HOME); } catch { /* nothing created yet */ }
  return files
    .filter((f) => /^[A-Za-z0-9_-]+\.ini$/.test(f))
    .map((f) => f.slice(0, -4))
    .map((id) => {
      const c = readIni(path.join(avdDir(id), 'config.ini'));
      if (!c) return null;
      const image = c['phoneemulator.image'] || '';
      const [platform = '', tag = ''] = image.split('/');
      return {
        id,
        name: c['avd.ini.displayname'] || id,
        image,
        color: COLORS.includes(c['phoneemulator.color']) ? c['phoneemulator.color'] : 'graphit',
        version: androidName(platform.replace('android-', '')).replace(/^Android | .*$/g, ''),
        android: androidName(platform.replace('android-', '')),
        playStore: tag === 'google_apis_playstore',
        profile: c['phoneemulator.profile'] || 'phone',
        width: Number(c['hw.lcd.width']),
        height: Number(c['hw.lcd.height']),
        radius: (PROFILES[c['phoneemulator.profile']] || PROFILES.phone).radius,
        ram: parseInt(c['hw.ramSize'], 10),
        created: Number(c['phoneemulator.created'] || 0),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.created - b.created);
}

function createDevice({ name, image: imageId, profile, color, ram, storage }) {
  const image = installedImages().find((i) => i.id === imageId);
  if (!image) throw new Error('Dieses Android-Image ist nicht installiert.');
  const p = PROFILES[profile];
  if (!p) throw new Error('Unbekannter Gerätetyp.');
  const cleanName = String(name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 40) || p.label;
  const ramMb = clamp(ram, 2048, 16384, 4096);
  const storageGb = clamp(storage, 6, 256, 16);
  const cores = Math.max(2, Math.min(6, Math.floor(require('node:os').cpus().length / 2)));

  const slug = cleanName.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'geraet';
  let id = slug;
  for (let n = 2; fs.existsSync(avdIni(id)) || fs.existsSync(avdDir(id)); n++) id = `${slug}_${n}`;

  const dir = avdDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const play = image.tag === 'google_apis_playstore';
  fs.writeFileSync(path.join(dir, 'config.ini'), formatIni({
    'avd.ini.encoding': 'UTF-8',
    AvdId: id,
    'avd.ini.displayname': cleanName,
    'phoneemulator.image': image.id,
    'phoneemulator.profile': profile,
    'phoneemulator.color': COLORS.includes(color) ? color : 'graphit',
    'phoneemulator.created': Date.now(),
    'PlayStore.enabled': play ? 'yes' : 'no',
    'abi.type': 'x86_64',
    'disk.dataPartition.size': `${storageGb}G`,
    'fastboot.forceFastBoot': 'yes',
    'hw.accelerometer': 'yes',
    'hw.audioInput': 'yes',
    'hw.audioOutput': 'yes',
    'hw.battery': 'yes',
    'hw.camera.back': 'virtualscene',
    'hw.camera.front': 'emulated',
    'hw.cpu.arch': 'x86_64',
    'hw.cpu.ncore': cores,
    'hw.gps': 'yes',
    'hw.gpu.enabled': 'yes',
    'hw.gpu.mode': 'auto',
    'hw.gyroscope': 'yes',
    'hw.initialOrientation': 'portrait',
    'hw.keyboard': 'yes',
    'hw.lcd.density': p.density,
    'hw.lcd.height': p.height,
    'hw.lcd.width': p.width,
    'hw.mainKeys': 'no',
    'hw.ramSize': `${ramMb}M`,
    'hw.sdCard': 'yes',
    'hw.sensors.orientation': 'yes',
    'hw.sensors.proximity': 'yes',
    'image.sysdir.1': image.dir + path.sep,
    'sdcard.size': '512M',
    showDeviceFrame: 'no',
    'tag.display': play ? 'Google Play' : 'Google APIs',
    'tag.id': image.tag,
    'vm.heapSize': '256M',
  }));
  // Written last: listDevices keys off this file.
  fs.writeFileSync(avdIni(id), formatIni({ 'avd.ini.encoding': 'UTF-8', path: dir, 'path.rel': `avd\\${id}.avd`, target: `android-${image.api}` }));
  return id;
}

function deleteDevice(id) {
  fs.rmSync(avdDir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  fs.rmSync(avdIni(id), { force: true });
}

function clamp(v, min, max, fallback) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Forgets what belongs to the old contents before a factory reset. */
function clearTraces(id) {
  for (const f of ['prepared', 'thumbnail.jpg']) fs.rmSync(path.join(avdDir(id), f), { force: true });
}

module.exports = { clearTraces, PROFILES, TAGS, androidName, parseIni, readIni, installedImages, listDevices, createDevice, deleteDevice, assertId, avdDir };
