'use strict';
// Builds the phone app from companion/ into assets/PhoneDesk.apk. Run with: npm run companion
// Needs an Android SDK with build-tools and a platform, plus a JDK (JAVA_HOME, ~/.jdks or Android Studio).
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = path.join(root, 'companion');
const { version } = require('../package.json');
const [major, minor, patch] = version.split('.').map(Number);

const list = (dir) => { try { return fs.readdirSync(dir).map((f) => path.join(dir, f)); } catch { return []; } };
const files = (dir, end) => fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(end)).map((f) => path.join(dir, f));
const newest = (all) => all.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();

const sdk = process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk');
const tools = newest(list(path.join(sdk, 'build-tools')));
const platform = newest(list(path.join(sdk, 'platforms')).filter((p) => fs.existsSync(path.join(p, 'android.jar'))));
const jdk = [process.env.JAVA_HOME, newest(list(path.join(os.homedir(), '.jdks'))), 'C:\\Program Files\\Android\\Android Studio\\jbr']
  .find((p) => p && fs.existsSync(path.join(p, 'bin', 'javac.exe')));
if (!tools || !platform || !jdk) throw new Error('Es fehlt das Android-SDK (build-tools und eine Plattform) oder ein JDK.');

const java = path.join(jdk, 'bin', 'java.exe');
const androidJar = path.join(platform, 'android.jar');
const libs = files(path.join(source, 'libs'), '.jar');
const run = (file, ...args) => execFileSync(file, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });

// Android only accepts updates with the same signature. The key stays outside of the project and must not get lost.
const keys = path.join(os.homedir(), '.android', 'phoneemulator-handy.jks');
const secret = `${keys}.txt`;
if (!fs.existsSync(keys)) {
  fs.mkdirSync(path.dirname(keys), { recursive: true });
  fs.writeFileSync(secret, crypto.randomBytes(18).toString('hex'));
  run(path.join(jdk, 'bin', 'keytool.exe'), '-genkeypair', '-keystore', keys, '-storepass:file', secret, '-alias', 'handy', '-keyalg', 'EC', '-groupname', 'secp256r1', '-validity', '18000', '-dname', 'CN=PhoneDesk');
}

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-'));
try {
  const at = (name) => path.join(out, name);
  run(path.join(tools, 'aapt2.exe'), 'compile', '--dir', path.join(source, 'res'), '-o', at('res.zip'));
  run(path.join(tools, 'aapt2.exe'), 'link', at('res.zip'), '-I', androidJar, '--manifest', path.join(source, 'AndroidManifest.xml'), '--java', at('gen'), '--proguard', at('keep.txt'), '-o', at('app.zip'),
    '--min-sdk-version', '29', '--target-sdk-version', '36', '--version-name', version, '--version-code', `${major * 10000 + minor * 100 + patch}`);
  run(path.join(jdk, 'bin', 'javac.exe'), '--release', '17', '-encoding', 'UTF-8', '-classpath', [androidJar, ...libs].join(path.delimiter), '-d', at('classes'), ...files(path.join(source, 'java'), '.java'), ...files(at('gen'), '.java'));
  // R8 leaves out everything from the libraries that the app does not use.
  fs.appendFileSync(at('keep.txt'), '\n-dontobfuscate\n');
  run(java, '-cp', path.join(tools, 'lib', 'd8.jar'), 'com.android.tools.r8.R8', '--release', '--min-api', '29', '--lib', androidJar, '--pg-conf', at('keep.txt'), '--output', out, ...files(at('classes'), '.class'), ...libs);
  run(path.join(jdk, 'bin', 'jar.exe'), '--update', '--file', at('app.zip'), '-C', out, 'classes.dex');
  run(path.join(tools, 'zipalign.exe'), '-f', '4', at('app.zip'), at('aligned.apk'));
  const target = path.join(root, 'assets', 'PhoneDesk.apk');
  run(java, '-jar', path.join(tools, 'lib', 'apksigner.jar'), 'sign', '--ks', keys, '--ks-pass', `file:${secret}`, '--v4-signing-enabled', 'false', '--out', target, at('aligned.apk'));
  console.log(`${target} (${Math.round(fs.statSync(target).size / 1024)} KB)`);
} finally { fs.rmSync(out, { recursive: true, force: true }); }
