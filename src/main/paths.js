'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

// Everything the app creates lives here. AVDs from Android Studio are never touched.
const DATA = process.env.PHONEEMULATOR_HOME || path.join(LOCAL, 'PhoneEmulator');
const AVD_HOME = path.join(DATA, 'avd');
const OWN_SDK = path.join(DATA, 'sdk');

const EMULATOR = (root) => path.join(root, 'emulator', 'emulator.exe');
const ADB = (root) => path.join(root, 'platform-tools', 'adb.exe');

/** SDK folders that may hold components, the app's own folder first. */
function sdkRoots() {
  const candidates = [OWN_SDK];
  if (!process.env.PHONEEMULATOR_ONLY_OWN_SDK) {
    candidates.push(process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(LOCAL, 'Android', 'Sdk'));
  }
  return [...new Set(candidates.filter(Boolean).map((p) => path.resolve(p)))].filter((p) => fs.existsSync(p));
}

/** The first SDK that has both the engine and adb, or null when setup is still needed. */
function toolsRoot() {
  return sdkRoots().find((r) => fs.existsSync(EMULATOR(r)) && fs.existsSync(ADB(r))) || null;
}

module.exports = { LOCAL, DATA, AVD_HOME, OWN_SDK, EMULATOR, ADB, sdkRoots, toolsRoot };
