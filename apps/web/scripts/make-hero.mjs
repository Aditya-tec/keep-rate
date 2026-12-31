// Draws the hero artwork (public/img/hero.webp) on a canvas in headless Chromium. Original, seeded and
// repeatable: a star made of characters that comes apart (stars lie) over columns that stay (what is kept).
//
//   node scripts/make-hero.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const out = fileURLToPath(new URL('../public/img/hero.webp', import.meta.url));

function draw() {
  const W = 1920;
  const H = 1200;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');

  let seed = 20261231;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const pick = (text) => text[Math.floor(random() * text.length)];

  c.fillStyle = '#000';
  c.fillRect(0, 0, W, H);
  const cloud = (x, y, r, rgb, alpha) => {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${rgb},${alpha})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
  };
  cloud(1500, 515, 760, '30,86,150', 0.5);
  cloud(1620, 900, 620, '22,110,86', 0.42);
  cloud(900, 1180, 700, '18,52,104', 0.55);
  cloud(300, 200, 700, '12,30,62', 0.45);
  cloud(1520, 505, 300, '130,190,255', 0.2);
  for (let i = 0; i < 520; i += 1) {
    c.fillStyle = `rgba(200,225,255,${random() * 0.35})`;
    const size = random() < 0.05 ? 3 : 1.4;
    c.fillRect(random() * W, random() * H, size, size);
  }

  const CX = 1500;
  const CY = 525;
  const corners = [];
  for (let i = 0; i < 10; i += 1) {
    const radius = i % 2 === 0 ? 345 : 150;
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    corners.push([CX + Math.cos(angle) * radius, CY + Math.sin(angle) * radius]);
  }
  const inside = (x, y) => {
    let hit = false;
    for (let i = 0, j = corners.length - 1; i < corners.length; j = i, i += 1) {
      const [xi, yi] = corners[i];
      const [xj, yj] = corners[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };

  const glyphs = [];
  const add = (x, y, char, color, alpha, glow) => glyphs.push({ x, y, char, color, alpha, glow });
  for (let y = 160; y < 840; y += 21) {
    for (let x = 1100; x < 1900; x += 15) {
      if (!inside(x, y)) continue;
      const d = Math.hypot(x - CX, y - CY) / 345;
      // Comes apart towards the upper right.
      const erosion = Math.max(0, (x - CX) / 345 - (y - CY) / 345 - 0.25);
      if (random() < erosion * 0.85) {
        const drift = 60 + random() * 260;
        add(
          x + drift * (0.5 + random() * 0.6),
          y - drift * random() * 0.75,
          pick('x+·:*'),
          '#52a8ff',
          0.12 + random() * 0.35,
          false,
        );
        continue;
      }
      if (random() < 0.07) continue;
      const hot = d < 0.42;
      const char = hot ? pick('@@##S8') : d < 0.7 ? pick('#S80X$') : pick('XxX+0o');
      const color = hot ? '#ffffff' : d < 0.68 ? '#a9d4ff' : '#52a8ff';
      add(x, y, char, color, hot ? 0.95 : 0.4 + random() * 0.5, hot || random() < 0.12);
    }
  }

  // What stays: solid columns rising from the bottom.
  const heights = [5, 8, 6, 12, 9, 15, 11, 19, 13, 9, 16, 7, 10, 5];
  heights.forEach((rows, column) => {
    const left = 940 + column * 66;
    for (let row = 0; row < rows; row += 1) {
      for (let k = 0; k < 3; k += 1) {
        if (random() < 0.06) continue;
        const top = row >= rows - 2;
        add(
          left + k * 15,
          1180 - row * 21,
          top ? pick('✓✓#@') : pick('#80XS+x'),
          top ? '#c9ffd6' : '#62c073',
          top ? 1 : 0.55 + (row / rows) * 0.4,
          top,
        );
      }
    }
  });
  for (let i = 0; i < 260; i += 1) {
    add(
      820 + random() * 1080,
      700 + random() * 460,
      pick('x+·:08'),
      random() < 0.5 ? '#62c073' : '#52a8ff',
      0.08 + random() * 0.22,
      false,
    );
  }

  c.font = '600 19px Consolas, "Cascadia Mono", monospace';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.save();
  c.filter = 'blur(9px)';
  for (const g of glyphs) {
    if (!g.glow) continue;
    c.globalAlpha = 0.9;
    c.fillStyle = g.color;
    c.fillText(g.char, g.x, g.y);
    c.fillText(g.char, g.x, g.y);
  }
  c.restore();
  for (const g of glyphs) {
    c.globalAlpha = g.alpha;
    c.fillStyle = g.color;
    c.fillText(g.char, g.x, g.y);
  }
  c.globalAlpha = 1;
  return canvas.toDataURL('image/webp', 0.78);
}

const browser = await chromium.launch();
const page = await browser.newPage();
const url = await page.evaluate(draw);
await browser.close();
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
console.log(out, Math.round((url.length * 3) / 4 / 1024), 'KB');
