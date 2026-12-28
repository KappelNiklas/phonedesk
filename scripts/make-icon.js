'use strict';
// Renders the logo into build/icon.ico. Run with: npm run icon
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
// Every size Windows asks for at 100 to 300 percent scaling, so that it never has to resize one itself.
const SIZES = [16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 60, 64, 72, 80, 96, 128, 256];

/** Small sizes show the phone upright with every edge on a whole pixel. Tilted lines turn blurry there. */
function small(n) {
  const r = Math.round;
  const side = r(n * .17);
  const width = n - 2 * side;
  const eye = Math.max(2, r(n * .14));
  const height = Math.max(4, r(n * .28));
  let gap = r(n * .12);
  if ((width - 2 * eye - gap) % 2) gap++;
  const x = side + (width - 2 * eye - gap) / 2;
  const y = side + r(n * .19);
  const pill = (left) => `<rect x="${left}" y="${y}" width="${eye}" height="${height}" rx="${eye / 2}" fill="#fff"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}"><clipPath id="tile"><rect width="${n}" height="${n}" rx="${r(n * .21)}"/></clipPath>
    <g clip-path="url(#tile)"><rect width="${n}" height="${n}" fill="#ff6429"/><rect x="${side}" y="${side}" width="${width}" height="${n}" rx="${r(n * .19)}" fill="#160b08"/>${pill(x)}${pill(x + eye + gap)}</g></svg>`;
}
const drawing = (size) => (size <= 48 ? small(size) : fs.readFileSync(path.join(root, 'assets', 'icon.svg'), 'utf8'));

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const jobs = SIZES.map((size) => ({ size, svg: Buffer.from(drawing(size)).toString('base64') }));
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
