'use strict';
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ADB, DATA, EMULATOR, OWN_SDK, sdkRoots, toolsRoot } = require('./paths');
const { TAGS, androidName, installedImages } = require('./avd');

const REPO = 'https://dl.google.com/android/repository/';
const SOURCES = [
  { base: REPO, file: 'repository2-3.xml' },
  { base: `${REPO}sys-img/google_apis_playstore/`, file: 'sys-img2-3.xml' },
  { base: `${REPO}sys-img/google_apis/`, file: 'sys-img2-3.xml' },
];
const MIN_API = 30;
const DOWNLOADS = path.join(DATA, 'downloads');
const ACCEPTED = path.join(DATA, 'accepted-licenses.json');

const decode = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]);
const tag = (xml, name) => new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml)?.[1];

function version(xml) {
  return ['major', 'minor', 'micro'].map((p) => Number(tag(xml || '', p) || 0));
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  return 0;
}

/** Reads one of Google's SDK catalogs. Only stable packages that run on 64-bit Windows are kept. */
function parseRepository(xml, base) {
  const licenses = {};
  for (const m of xml.matchAll(/<license id="([^"]+)"[^>]*>([\s\S]*?)<\/license>/g)) licenses[m[1]] = decode(m[2]).trim();
  const packages = [];
  for (const m of xml.matchAll(/<remotePackage path="([^"]+)"([^>]*)>([\s\S]*?)<\/remotePackage>/g)) {
    const [, id, attributes, body] = m;
    if (!/<channelRef ref="channel-0"\s*\/>/.test(body) || /obsolete="true"/.test(attributes)) continue;
    const archive = [...body.matchAll(/<archive>([\s\S]*?)<\/archive>/g)].map((a) => a[1]).find((a) => {
      const os = tag(a, 'host-os');
      const arch = tag(a, 'host-arch');
      return (!os || os === 'windows') && (!arch || arch === 'x64');
    });
    const complete = archive && tag(archive, 'complete');
    const file = complete && tag(complete, 'url')?.trim();
    const sha1 = complete && tag(complete, 'checksum')?.trim();
    // Names become local paths, so nothing but plain file names is accepted.
    if (!file || !/^[\w.-]+\.zip$/.test(file) || !/^[0-9a-f]{40}$/.test(sha1 || '')) continue;
    const dependency = /<dependency path="emulator">([\s\S]*?)<\/dependency>/.exec(body)?.[1];
    packages.push({
      id, file, sha1, url: base + file,
      size: Number(tag(complete, 'size')),
      version: version(tag(body, 'revision')),
      needsEngine: dependency ? version(dependency) : null,
      license: /<uses-license ref="([^"]+)"/.exec(body)?.[1] || null,
    });
  }
  return { licenses, packages };
}

let cached = null;
async function loadCatalog() {
  if (cached) return cached;
  const parts = await Promise.all(SOURCES.map(async ({ base, file }) => {
    const res = await fetch(base + file, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!res?.ok) throw new Error('Google-Server nicht erreichbar. Prüfe die Internetverbindung.');
    return parseRepository(await res.text(), base);
  }));
  const packages = new Map();
  for (const p of parts.flatMap((x) => x.packages)) {
    const old = packages.get(p.id);
    if (!old || compareVersions(p.version, old.version) > 0) packages.set(p.id, p);
  }
  cached = { packages, licenses: Object.assign({}, ...parts.map((x) => x.licenses)) };
  return cached;
}

function engineVersion() {
  const root = toolsRoot();
  if (!root) return null;
  const m = /Pkg\.Revision=([\d.]+)/.exec(fs.readFileSync(path.join(root, 'emulator', 'source.properties'), 'utf8'));
  return m ? m[1].split('.').map(Number) : null;
}

/** Android versions for the picker: on disk or downloadable, newest first. */
async function availableImages() {
  const images = new Map(installedImages().map((i) => [i.id, { id: i.id, title: i.title, subtitle: i.subtitle, tag: i.tag, api: i.api, installed: true, size: 0 }]));
  let offline = false;
  try {
    const { packages } = await loadCatalog();
    const engine = engineVersion() || packages.get('emulator')?.version || [0, 0, 0];
    for (const p of packages.values()) {
      const m = /^system-images;android-(\d+(?:\.\d+)?);(google_apis_playstore|google_apis);x86_64$/.exec(p.id);
      if (!m || parseFloat(m[1]) < MIN_API) continue;
      const newest = packages.get('emulator')?.version || engine;
      if (p.needsEngine && compareVersions(p.needsEngine, engine) > 0 && compareVersions(p.needsEngine, newest) > 0) continue;
      const id = `android-${m[1]}/${m[2]}`;
      if (!images.has(id)) images.set(id, { id, title: androidName(m[1]), subtitle: TAGS[m[2]], tag: m[2], api: m[1], installed: false, size: p.size });
    }
  } catch { offline = true; }
  return { offline, images: [...images.values()].sort((a, b) => parseFloat(b.api) - parseFloat(a.api) || b.tag.localeCompare(a.tag)) };
}

/** What has to be fetched before a device with this image can run. */
async function plan(imageId) {
  const wanted = [];
  const image = installedImages().find((i) => i.id === imageId);
  const engine = engineVersion();
  if (image && engine) return { packages: [], size: 0, licenses: [] };

  const { packages, licenses } = await loadCatalog();
  const imagePackage = packages.get(`system-images;${imageId.replace('/', ';')};x86_64`);
  if (!image && !imagePackage) throw new Error('Diese Android-Version gibt es nicht zum Download.');
  if (!engine || (!image && imagePackage.needsEngine && compareVersions(imagePackage.needsEngine, engine) > 0)) {
    wanted.push(packages.get('emulator'), packages.get('platform-tools'));
  }
  if (!image) wanted.push(imagePackage);
  if (wanted.includes(undefined)) throw new Error('Google bietet die Android-Engine gerade nicht an.');

  const accepted = acceptedLicenses();
  const open = [...new Set(wanted.map((p) => p.license).filter(Boolean))].filter((id) => !accepted.has(licenseHash(licenses[id])));
  return { packages: wanted, size: wanted.reduce((n, p) => n + p.size, 0), licenses: open.map((id) => ({ id, text: licenses[id], hash: licenseHash(licenses[id]) })) };
}

/** Same normalization as Google's sdkmanager, so licenses accepted there are recognized here. */
function licenseHash(text) {
  const normalized = (text || '').replace(/(?<=\s)[ \t]*/g, '').replace(/(?<!\n)\n(?!\n)/g, ' ').replace(/ +/g, ' ').trim();
  return crypto.createHash('sha1').update(normalized).digest('hex');
}

/** Licenses accepted here or earlier through Android Studio / sdkmanager. */
function acceptedLicenses() {
  const hashes = new Set();
  try { JSON.parse(fs.readFileSync(ACCEPTED, 'utf8')).forEach((h) => hashes.add(h)); } catch { /* none yet */ }
  for (const root of sdkRoots()) {
    const dir = path.join(root, 'licenses');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) fs.readFileSync(path.join(dir, f), 'utf8').split(/\s+/).filter(Boolean).forEach((h) => hashes.add(h));
  }
  return hashes;
}

function acceptLicenses(hashes) {
  const all = new Set(hashes);
  try { JSON.parse(fs.readFileSync(ACCEPTED, 'utf8')).forEach((h) => all.add(h)); } catch { /* first time */ }
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(ACCEPTED, JSON.stringify([...all]));
}

/** Downloads and unpacks. onProgress({ phase, done, total }) */
async function install(imageId, { onProgress, signal }) {
  const { packages, size, licenses } = await plan(imageId);
  if (licenses.length) throw new Error('Die Lizenz muss zuerst akzeptiert werden.');
  if (!packages.length) return;
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  const free = fs.statfsSync(DATA);
  // Unpacked images take roughly two and a half times the size of the archive.
  if (free.bavail * free.bsize < size * 3.5) throw new Error(`Zu wenig Speicherplatz. Es müssen etwa ${Math.ceil(size * 3.5 / 1e9)} GB frei sein.`);

  let before = 0;
  for (const p of packages) {
    const zip = await download(p, signal, (done) => onProgress({ phase: 'download', done: before + done, total: size }));
    before += p.size;
    onProgress({ phase: 'unpack', done: before, total: size });
    await unpack(zip, targetFor(p.id), signal);
    fs.rmSync(zip, { force: true });
  }
  // The engine only accepts an SDK folder that has this directory.
  fs.mkdirSync(path.join(OWN_SDK, 'platforms'), { recursive: true });
}

function targetFor(id) {
  if (id === 'emulator' || id === 'platform-tools') return path.join(OWN_SDK, id);
  return path.join(OWN_SDK, ...id.split(';'));
}

async function download(p, signal, onProgress) {
  const part = path.join(DOWNLOADS, `${p.sha1}.part`);
  const zip = path.join(DOWNLOADS, p.file);
  const hash = crypto.createHash('sha1');
  let done = 0;
  // Continue where an interrupted download stopped.
  if (fs.existsSync(part)) for await (const chunk of fs.createReadStream(part)) { hash.update(chunk); done += chunk.length; }

  if (done < p.size) {
    const res = await fetch(p.url, { signal, headers: done ? { Range: `bytes=${done}-` } : {} });
    if (!res.ok || (done && res.status !== 206)) {
      fs.rmSync(part, { force: true });
      throw new Error(`Download fehlgeschlagen (${res.status}). Versuche es noch einmal.`);
    }
    const out = fs.createWriteStream(part, { flags: done ? 'a' : 'w' });
    try {
      for await (const chunk of res.body) {
        hash.update(chunk);
        done += chunk.length;
        if (!out.write(chunk)) await new Promise((resolve, reject) => { out.once('drain', resolve); out.once('error', reject); });
        onProgress(done);
      }
    } finally {
      await new Promise((resolve) => out.end(resolve));
    }
  }
  if (hash.digest('hex') !== p.sha1) {
    fs.rmSync(part, { force: true });
    throw new Error('Die heruntergeladene Datei ist beschädigt. Versuche es noch einmal.');
  }
  fs.renameSync(part, zip);
  return zip;
}

async function unpack(zip, target, signal) {
  const temp = path.join(DOWNLOADS, `unpack-${process.pid}`);
  fs.rmSync(temp, { recursive: true, force: true });
  fs.mkdirSync(temp, { recursive: true });
  try {
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    await new Promise((resolve, reject) => execFile(tar, ['-xf', zip, '-C', temp], { windowsHide: true, signal, maxBuffer: 8 << 20 }, (e, _o, err) => (e ? reject(e.name === 'AbortError' ? e : new Error(`Entpacken fehlgeschlagen: ${err || e.message}`)) : resolve())));
    // Every SDK archive holds exactly one folder.
    const [top] = fs.readdirSync(temp);
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    await renameRetry(path.join(temp, top), target);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// Virus scanners briefly hold on to freshly written executables.
async function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (i >= 20) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** null when hardware acceleration works or cannot be checked yet, otherwise a hint. */
function accelerationProblem() {
  const root = toolsRoot();
  if (!root) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(EMULATOR(root), ['-accel-check'], { windowsHide: true, timeout: 20_000 }, (err, stdout) => {
      resolve(/accel:\s*0\b/.test(stdout || '') || !err ? null : 'Hardware-Virtualisierung ist aus. Schalte sie im BIOS ein (AMD: SVM, Intel: VT-x) und aktiviere unter „Windows-Features“ die „Windows-Hypervisor-Plattform“. Danach den PC neu starten.');
    });
  });
}

module.exports = { parseRepository, compareVersions, availableImages, plan, install, acceptLicenses, accelerationProblem, engineReady: () => Boolean(toolsRoot()), ADB };
