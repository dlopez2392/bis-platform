/**
 * The pixel size a browser will DRAW an image at, read from its header bytes.
 *
 * Exists for one caller: `uploadBrandLogo` writes the result into the logo's
 * stored name, and the public brand header reserves that box before the image
 * arrives (`apps/web/src/components/public-brand.tsx`). Nothing decodes the
 * picture; each format states its size in the first few dozen bytes.
 *
 * `null` means "not known", and every caller must treat it as exactly that:
 * the logo is stored and drawn as it always was, with no box reserved. It is
 * never a reason to refuse an upload. Two cases return null on purpose rather
 * than guess:
 *
 * - a header this does not recognise, or one cut short;
 * - a WebP or a PNG that carries EXIF. A browser turns a JPEG by its EXIF
 *   orientation, and that is handled below. Whether one turns a WebP or a PNG
 *   the same way has differed between browsers (Chromium turns a PNG by its
 *   `eXIf` chunk, measured 2026-12-21), and a box reserved the wrong way round
 *   is worse than none.
 *
 * The caller has already proven which format the bytes are (web's
 * `sniffImageType`); `contentType` only picks the parser.
 */
export type ImageSize = { width: number; height: number };

/** Five digits: far past any real logo, and what the stored name's pattern
 *  allows (`branding.ts`). PNG can claim 2^31; that is not a logo. */
const MAX_SIDE = 99_999;

function sane(width: number, height: number): ImageSize | null {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) return null;
  return { width, height };
}

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** IHDR is always the first chunk: 8 signature bytes, 4 of length, "IHDR",
 *  then width and height as big-endian 32-bit integers. The walk after it only
 *  looks for an `eXIf` chunk, which may sit anywhere before the end (see the
 *  header); each chunk is 4 of length, 4 of type, the data, 4 of checksum. */
function pngSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < 24 || !ascii(bytes, 12, "IHDR")) return null;
  const v = view(bytes);
  for (let at = 8; at + 8 <= bytes.length; at += 12 + v.getUint32(at)) {
    if (ascii(bytes, at + 4, "eXIf")) return null;
    if (ascii(bytes, at + 4, "IEND")) break;
  }
  return sane(v.getUint32(16), v.getUint32(20));
}

/**
 * The EXIF orientation (1 to 8) inside one APP1 segment's payload, or null.
 * `start` is the first byte after the segment's length; `end` is one past its
 * last. The payload is "Exif\0\0" and then a TIFF file: byte order, 42, the
 * offset of the first directory, and in it tag 0x0112 as one SHORT.
 */
function exifOrientation(bytes: Uint8Array, start: number, end: number): number | null {
  if (!ascii(bytes, start, "Exif") || end - start < 14) return null;
  const tiff = start + 6;
  const little = ascii(bytes, tiff, "II");
  if (!little && !ascii(bytes, tiff, "MM")) return null;
  const v = view(bytes);
  if (v.getUint16(tiff + 2, little) !== 42) return null;
  const dir = tiff + v.getUint32(tiff + 4, little);
  if (dir + 2 > end) return null;
  const count = v.getUint16(dir, little);
  for (let i = 0; i < count; i++) {
    const entry = dir + 2 + i * 12;
    if (entry + 12 > end) return null;
    if (v.getUint16(entry, little) !== 0x0112) continue;
    const value = v.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}

/**
 * Walks the segments up to the frame header (SOF), which states the stored
 * height and width. Orientations 5 to 8 turn the picture a quarter, so the
 * drawn size is the stored one with its sides swapped: every current browser
 * applies EXIF orientation to an <img> by default.
 */
function jpegSize(bytes: Uint8Array): ImageSize | null {
  const v = view(bytes);
  let orientation: number | null = null;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    // Fill bytes before a marker, and the markers that carry no length.
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    // Image data starts: a frame header always comes before it.
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = v.getUint16(at + 2);
    if (length < 2) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf
      && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (at + 9 > bytes.length) return null;
      const height = v.getUint16(at + 5), width = v.getUint16(at + 7);
      return orientation !== null && orientation >= 5 ? sane(height, width) : sane(width, height);
    }
    if (marker === 0xe1 && orientation === null) {
      orientation = exifOrientation(bytes, at + 4, Math.min(at + 2 + length, bytes.length));
    }
    at += 2 + length;
  }
  return null;
}

/** RIFF, a size, "WEBP", then the first chunk, which is one of three kinds. */
function webpSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < 30) return null;
  const v = view(bytes);
  // Lossy: a 3-byte frame tag, the start code 9D 01 2A, then two 14-bit sides.
  if (ascii(bytes, 12, "VP8 ")) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return sane(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
  }
  // Lossless: the byte 2F, then (width - 1) and (height - 1), 14 bits each.
  if (ascii(bytes, 12, "VP8L")) {
    if (bytes[20] !== 0x2f) return null;
    const bits = v.getUint32(21, true);
    return sane((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  // Extended: a flags byte, three reserved, then the canvas as two 24-bit
  // (side - 1) values. Flag 0x08 says the file carries EXIF: see the header.
  if (ascii(bytes, 12, "VP8X")) {
    if ((bytes[20]! & 0x08) !== 0) return null;
    const side = (offset: number) =>
      (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16)) + 1;
    return sane(side(24), side(27));
  }
  return null;
}

export function imageSize(bytes: Uint8Array, contentType: string): ImageSize | null {
  try {
    if (contentType === "image/png") return pngSize(bytes);
    if (contentType === "image/jpeg") return jpegSize(bytes);
    if (contentType === "image/webp") return webpSize(bytes);
    return null;
  } catch {
    // A DataView read past the end of a truncated file. Not known.
    return null;
  }
}
