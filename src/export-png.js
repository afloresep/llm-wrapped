// PNG export, entirely in the browser.
//
// A card is plain HTML + inline SVG. To rasterise it we serialise the card to XHTML, wrap it in an
// SVG <foreignObject> together with the card stylesheet and the three fonts as base64 data URIs,
// load that SVG as an image and draw it on a canvas at 2x. Nothing in the SVG points outside itself,
// so the canvas is never tainted and the fonts are always the real ones.
import { CARD_CSS } from './cards.js';

const FONT_DIR = new URL('../fonts/', import.meta.url);
export const FONTS = [
  { family: 'Archivo', file: 'archivo-normal.woff2', weight: '100 900', stretch: '62% 125%', style: 'normal' },
  { family: 'Archivo', file: 'archivo-italic.woff2', weight: '100 900', stretch: '62% 125%', style: 'italic' },
  { family: 'Martian Mono', file: 'martianmono-normal.woff2', weight: '100 800', stretch: '75% 112.5%', style: 'normal' },
];

function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

let fontCssPromise = null;
/** @font-face rules with the font files inlined. Fetched once per page load. */
export function inlineFontCss() {
  fontCssPromise ??= Promise.all(
    FONTS.map(async (f) => {
      const res = await fetch(new URL(f.file, FONT_DIR));
      if (!res.ok) throw new Error(`could not load ${f.file} (${res.status})`);
      const data = toBase64(new Uint8Array(await res.arrayBuffer()));
      return `@font-face{font-family:'${f.family}';src:url(data:font/woff2;base64,${data}) format('woff2');font-weight:${f.weight};font-stretch:${f.stretch};font-style:${f.style}}`;
    }),
  ).then((rules) => rules.join('\n'));
  fontCssPromise.catch(() => { fontCssPromise = null; }); // let a later click retry
  return fontCssPromise;
}

const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** The standalone SVG document for one rendered card element. */
export async function cardToSvg(card, { scale = 2, flat = true } = {}) {
  const w = card.offsetWidth, h = card.offsetHeight;
  const clone = card.cloneNode(true);
  clone.classList.toggle('flat', flat); // square corners: the image is the card, edge to edge
  clone.style.transform = 'none';
  clone.style.margin = '0';
  const xhtml = new XMLSerializer().serializeToString(clone);
  const css = `${await inlineFontCss()}\n${CARD_CSS}`;
  return {
    width: Math.round(w * scale),
    height: Math.round(h * scale),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w * scale)}" height="${Math.round(h * scale)}" viewBox="0 0 ${w} ${h}"><foreignObject x="0" y="0" width="${w}" height="${h}"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;margin:0"><style>${xmlText(css)}</style>${xhtml}</div></foreignObject></svg>`,
  };
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('the card could not be rasterised in this browser'));
    img.src = src;
  });
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

/** True when the canvas shows a painted card: opaque corners and more than one colour inside. */
function looksPainted(ctx, width, height) {
  const seen = new Set();
  for (let i = 1; i < 12; i++) {
    for (let j = 1; j < 12; j++) {
      const [r, g, b, a] = ctx.getImageData(Math.floor((width * i) / 12), Math.floor((height * j) / 12), 1, 1).data;
      if (a < 250) return false;
      seen.add((r << 16) | (g << 8) | b);
    }
  }
  return seen.size > 1;
}

function svgToDataUrl(svg) {
  return `data:image/svg+xml;base64,${toBase64(new TextEncoder().encode(svg))}`;
}

export function isMobilePhone() {
  return typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('could not read image data'));
    reader.readAsDataURL(blob);
  });
}

let warmedUp = false;
/**
 * Rasterise a rendered card element.
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function cardToCanvas(card, { scale = 2, flat = true } = {}) {
  const { svg, width, height } = await cardToSvg(card, { scale, flat });
  const url = svgToDataUrl(svg);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // Engines decode the fonts inside an SVG image lazily: the first paint of a session can fall back
  // to a system face. One throwaway decode warms them up; a blank or unpainted result is retried.
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const img = await loadImage(url);
      if (img.decode) await img.decode().catch(() => {});
      if (!warmedUp) {
        ctx.drawImage(img, 0, 0, width, height);
        await nextFrame();
        await new Promise((r) => setTimeout(r, 80));
        warmedUp = true;
      }
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      if (looksPainted(ctx, width, height)) return canvas;
      lastError = new Error('the export came out blank');
    } catch (e) {
      lastError = e;
    }
    await new Promise((r) => setTimeout(r, 140 * (attempt + 1)));
  }
  throw lastError ?? new Error('export failed');
}

/** @returns {Promise<Blob>} a PNG of the card at `scale` times its CSS size */
export async function cardToPng(card, options) {
  const canvas = await cardToCanvas(card, options);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob || blob.size < 1000) throw new Error('the browser returned an empty PNG');
  return blob;
}

/** Hand a blob to the browser's download flow. Nothing is sent anywhere. */
export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// ───────────────────────────── a minimal store-only zip (PNGs are already compressed) ─────────────────────────────
let crcTable = null;
function crc32(bytes) {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * @param {{name: string, bytes: Uint8Array}[]} files
 * @returns {Blob} an uncompressed .zip
 */
export function zipStore(files, date = new Date()) {
  const enc = new TextEncoder();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.bytes.length, true);
    local.setUint32(22, f.bytes.length, true);
    local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, f.bytes);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, dosTime, true);
    cd.setUint16(14, dosDate, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, f.bytes.length, true);
    cd.setUint32(24, f.bytes.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(cd.buffer, name);
    offset += 30 + name.length + f.bytes.length;
  }
  const cdSize = central.reduce((a, b) => a + (b.byteLength ?? b.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}
