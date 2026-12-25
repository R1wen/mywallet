/**
 * App icons (PWA, ADR-045, ADR-047) from the official logo `assets/brand/logo.png`
 * (1024 px, transparent). Run: pnpm tsx scripts/icons.ts
 *
 * - apple-touch-icon: iOS fills transparency with black, so the logo sits on the app background.
 * - icon-maskable-512: logo inside the 80 % safe zone, on the app background.
 * - logo-48: small mark for the UI (LogoMark, 24 px at 2x).
 * From favicon.io, not regenerated: src/app/favicon.ico (16/32/48) and the transparent
 * public/icons/icon-192.png and icon-512.png (manifest, purpose "any").
 */
import sharp from "sharp";

const SOURCE = "assets/brand/logo.png";
const BG = "#0C0D0F";

async function onBackground(size: number, logoSize: number, file: string) {
  const logo = await sharp(SOURCE).resize(logoSize, logoSize).png().toBuffer();
  const offset = Math.round((size - logoSize) / 2);
  await sharp({ create: { width: size, height: size, channels: 4, background: BG } })
    .composite([{ input: logo, top: offset, left: offset }])
    .png()
    .toFile(file);
  console.log(file);
}

async function transparent(size: number, file: string) {
  await sharp(SOURCE).resize(size, size).png({ compressionLevel: 9 }).toFile(file);
  console.log(file);
}

async function main() {
  await transparent(48, "public/icons/logo-48.png");
  await onBackground(180, 148, "public/icons/apple-touch-icon.png");
  await onBackground(512, 360, "public/icons/icon-maskable-512.png");
}

void main();
