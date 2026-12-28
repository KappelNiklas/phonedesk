'use strict';
// Renders the logo into build/icon.ico. Run with: npm run icon
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const source = (size) => (size <= 32 ? 'icon-small.svg' : 'icon.svg');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const jobs = SIZES.map((size) => ({ size, svg: fs.readFileSync(path.join(root, 'assets', source(size)), 'base64') }));
  const pngs = await win.webContents.executeJavaScript(`Promise.all(${JSON.stringify(jobs)}.map(async ({ size, svg }) => {
    const image = new Image(); image.src = 'data:image/svg+xml;base64,' + svg; await image.decode();
    const c = document.createElement('canvas'); c.width = c.height = size;
    c.getContext('2d').drawImage(image, 0, 0, size, size);
    return c.toDataURL('image/png').split(',')[1];
  }))`);
  const data = pngs.map((p) => Buffer.from(p, 'base64'));
  const head = Buffer.alloc(6 + 16 * data.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(data.length, 4);
  let offset = head.length;
  data.forEach((png, i) => {
    const at = 6 + i * 16;
    head[at] = head[at + 1] = SIZES[i] % 256;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  fs.mkdirSync(path.join(root, 'build'), { recursive: true });
  fs.writeFileSync(path.join(root, 'build', 'icon.ico'), Buffer.concat([head, ...data]));
  app.quit();
});
