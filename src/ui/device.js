'use strict';

const COLORS = { graphit: 'Graphit', porzellan: 'Porzellan', mandarine: 'Mandarine', minze: 'Minze', kobalt: 'Kobalt', flieder: 'Flieder' };

/**
 * Draws a phone or tablet. With depth it gets real thickness from stacked slices and can be turned in 3D.
 * show() takes { width, height, radius, color, image, landscape, off, face, version, level }.
 */
class DeviceView {
  constructor({ depth = 0 } = {}) {
    this.depth = depth;
    this.root = document.createElement('div');
    this.root.className = `dev${depth ? '' : ' flat'}`;
    this.root.style.setProperty('--depth', depth);
    for (let z = depth; z > 0; z -= 2) {
      const slab = document.createElement('i');
      slab.className = z === depth || z <= 2 ? 'slab rim' : 'slab';
      slab.style.setProperty('--z', z);
      this.root.append(slab);
    }
    this.root.insertAdjacentHTML('beforeend', `<i class="key volume"></i><i class="key power"></i>
      <div class="front"><div class="screen"><div class="wall"><div class="level" hidden></div><b></b><div class="face"><i></i><i></i></div></div><img alt="" hidden><div class="shine"></div></div></div>`);
    this.wall = this.root.querySelector('.wall');
    this.face = this.root.querySelector('.face');
    this.number = this.root.querySelector('b');
    this.level = this.root.querySelector('.level');
    this.image = this.root.querySelector('img');
  }

  show(d) {
    this.data = d;
    const { root } = this;
    root.dataset.color = COLORS[d.color] ? d.color : 'graphit';
    root.classList.toggle('off', Boolean(d.off));
    root.classList.toggle('landscape', Boolean(d.landscape));
    this.wall.classList.toggle('awake', d.face !== 'asleep');
    this.face.className = `face ${d.face || ''}`;
    this.number.textContent = d.version || '';
    this.level.hidden = d.level === undefined;
    if (d.level !== undefined) this.level.style.setProperty('--level', d.level);
    this.image.hidden = !d.image;
    if (d.image && this.image.src !== d.image) this.image.src = d.image;
  }

  /** Largest size that fits, frame included. */
  fit(maxWidth, maxHeight) {
    const { width, height, radius, landscape } = this.data;
    const [w, h] = landscape ? [height, width] : [width, height];
    // The frame is a fixed share of the short side, like on real hardware.
    const frame = .034;
    const short = Math.min(w, h);
    const scale = Math.min(maxWidth / (w + 2 * frame * short), maxHeight / (h + 2 * frame * short));
    for (const [name, value] of [['--w', w], ['--h', h], ['--b', frame * short], ['--r', radius * short]]) this.root.style.setProperty(name, `${value * scale}px`);
    return scale;
  }
}
