/**
 * Render the Library app icons from public/library/icon.svg.
 *   node scripts/build-library-icons.mjs
 * "any" icons get rounded corners; the maskable one stays full-bleed for the launcher to crop.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'library');
const svg = await readFile(path.join(dir, 'icon.svg'));

/**
 * @param {number} size
 */
function roundedMask(size) {
  const r = Math.round(size * 0.22);
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${r}" ry="${r}"/></svg>`,
  );
}

for (const size of [192, 512]) {
  const png = await sharp(svg, { density: 300 })
    .resize(size, size)
    .composite([{ input: roundedMask(size), blend: 'dest-in' }])
    .png()
    .toBuffer();
  await writeFile(path.join(dir, `icon-${size}.png`), png);
}

await writeFile(
  path.join(dir, 'icon-maskable-512.png'),
  await sharp(svg, { density: 300 }).resize(512, 512).png().toBuffer(),
);
console.log('wrote icon-192.png, icon-512.png, icon-maskable-512.png');
