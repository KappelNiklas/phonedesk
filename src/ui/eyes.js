'use strict';
// Open eyes follow the mouse, on every face and in the logo. Closed ones keep sleeping.
const still = matchMedia('(prefers-reduced-motion: reduce)');
api.on('cursor', ({ x, y }) => {
  if (still.matches) return;
  for (const face of document.querySelectorAll('.face, #logo')) {
    const box = face.getBoundingClientRect();
    if (!box.width) continue;
    const dx = x - box.left - box.width / 2;
    const dy = y - box.top - box.height / 2;
    // Close to the face the eyes move little by little, further away they are turned all the way.
    const reach = Math.max(Math.hypot(dx, dy), 80 + box.width);
    face.style.setProperty('--look-x', (dx / reach).toFixed(3));
    face.style.setProperty('--look-y', (dy / reach).toFixed(3));
  }
});
