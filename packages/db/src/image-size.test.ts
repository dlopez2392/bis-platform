import { describe, expect, it } from "vitest";
import { imageSize } from "./image-size";

/**
 * What these prove is that the parser reads each format's own header. That
 * the numbers are what a BROWSER then draws was measured separately, once, on
 * 2026-12-21: Chromium encoded PNG, JPEG and WebP at six sizes, plus a JPEG
 * with each of the eight EXIF orientations in both byte orders, and
 * `naturalWidth`/`naturalHeight` matched this function on every one.
 *
 * The PNG and the two plain WebP files below are that browser's own bytes
 * (7x3, so a swapped pair cannot pass). JPEG and extended WebP are assembled
 * here: a real one carries a colour profile and runs to 700 bytes of base64.
 */
const PNG_7X3 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAcAAAADCAYAAABfwxXFAAAAI0lEQVR4AXyJQREAAAjCPIIYxIiWVgIAu+019OypioBZ43wAAAD//4wbDbEAAAAGSURBVAMAQOYLTWuAe6cAAAAASUVORK5CYII=",
  "base64",
);
const WEBP_LOSSY_7X3 = Buffer.from(
  "UklGRjwAAABXRUJQVlA4IDAAAACwAQCdASoHAAMAAsBMJaACdAD0h/pcAP7w3/fQazd6L/5HlLt95MPLvZi/aInnAAA=",
  "base64",
);
const WEBP_LOSSLESS_7X3 = Buffer.from("UklGRiAAAABXRUJQVlA4TBMAAAAvBoAAAA8wOuMxivMfeOhPRP8DAA==", "base64");

/** One JPEG segment: FF, the marker, a big-endian length that counts itself. */
function segment(marker: number, payload: number[] | Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff; head[1] = marker; head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, Buffer.from(payload)]);
}
function frame(marker: number, width: number, height: number): Buffer {
  const payload = Buffer.alloc(6);
  payload[0] = 8; payload.writeUInt16BE(height, 1); payload.writeUInt16BE(width, 3); payload[5] = 3;
  return segment(marker, payload);
}
const SOI = Buffer.from([0xff, 0xd8]);
const APP0 = segment(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "binary"));
function jpeg(...segments: Buffer[]): Buffer {
  return Buffer.concat([SOI, ...segments]);
}
/** An EXIF segment whose one directory entry is the orientation. */
function exif(orientation: number, littleEndian: boolean): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write(littleEndian ? "II" : "MM", 0);
  const u16 = (value: number, at: number) =>
    littleEndian ? tiff.writeUInt16LE(value, at) : tiff.writeUInt16BE(value, at);
  const u32 = (value: number, at: number) =>
    littleEndian ? tiff.writeUInt32LE(value, at) : tiff.writeUInt32BE(value, at);
  u16(42, 2); u32(8, 4); u16(1, 8); u16(0x0112, 10); u16(3, 12); u32(1, 14); u16(orientation, 18);
  return segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "binary"), tiff]));
}

/** An extended WebP header: flags, then the canvas as two 24-bit (side - 1). */
function webpExtended(width: number, height: number, flags: number): Buffer {
  const out = Buffer.alloc(30);
  out.write("RIFF", 0); out.writeUInt32LE(22, 4); out.write("WEBP", 8);
  out.write("VP8X", 12); out.writeUInt32LE(10, 16);
  out[20] = flags;
  out.writeUIntLE(width - 1, 24, 3); out.writeUIntLE(height - 1, 27, 3);
  return out;
}

describe("imageSize", () => {
  it("reads a PNG's width and height from its first chunk", () => {
    expect(imageSize(PNG_7X3, "image/png")).toEqual({ width: 7, height: 3 });
  });

  it("reads a JPEG's frame header, baseline and progressive, past the segments before it", () => {
    expect(imageSize(jpeg(APP0, segment(0xdb, [0, 1, 2]), frame(0xc0, 300, 90)), "image/jpeg"))
      .toEqual({ width: 300, height: 90 });
    expect(imageSize(jpeg(APP0, frame(0xc2, 300, 90)), "image/jpeg")).toEqual({ width: 300, height: 90 });
  });

  // C4 sits in the middle of the frame markers' range and is a Huffman table.
  // MUTATION: drop the `marker !== 0xc4` exception and this reads 0x0102 by
  // 0x0304 out of the table instead of walking on to the real frame.
  it("does not take a Huffman table for a frame header", () => {
    const table = segment(0xc4, [0, 1, 2, 3, 4, 5, 6, 7]);
    expect(imageSize(jpeg(APP0, table, frame(0xc0, 300, 90)), "image/jpeg")).toEqual({ width: 300, height: 90 });
  });

  // A phone photo of a truck decal is stored on its side and carries a note
  // saying which way is up; the browser turns it. The size it DRAWS is the
  // stored one with the sides swapped. MUTATION: ignore the orientation and
  // the header reserves a box lying down for a picture standing up.
  it("swaps the sides of a JPEG that EXIF turns a quarter, in either byte order", () => {
    for (const littleEndian of [true, false]) {
      for (const orientation of [5, 6, 7, 8]) {
        expect(imageSize(jpeg(exif(orientation, littleEndian), frame(0xc0, 300, 90)), "image/jpeg"),
          `orientation ${orientation}`).toEqual({ width: 90, height: 300 });
      }
      for (const orientation of [1, 2, 3, 4]) {
        expect(imageSize(jpeg(exif(orientation, littleEndian), frame(0xc0, 300, 90)), "image/jpeg"),
          `orientation ${orientation}`).toEqual({ width: 300, height: 90 });
      }
    }
  });

  it("reads all three kinds of WebP", () => {
    expect(imageSize(WEBP_LOSSY_7X3, "image/webp")).toEqual({ width: 7, height: 3 });
    expect(imageSize(WEBP_LOSSLESS_7X3, "image/webp")).toEqual({ width: 7, height: 3 });
    expect(imageSize(webpExtended(300, 90, 0x10), "image/webp")).toEqual({ width: 300, height: 90 });
  });

  // Not known beats wrong: whether a browser turns a WebP by its EXIF has not
  // been the same everywhere, so no box is reserved for one that carries it.
  it("does not answer for a WebP that carries EXIF", () => {
    expect(imageSize(webpExtended(300, 90, 0x08), "image/webp")).toBeNull();
  });

  // Chromium draws a PNG whose `eXIf` chunk says orientation 6 on its side
  // (measured 2026-12-21: 7x3 stored, 3x7 drawn). MUTATION: drop the chunk
  // walk from pngSize and this answers 7x3, a box lying down for a picture
  // standing up. The chunk's checksum is not read, so zeros will do.
  it("does not answer for a PNG that carries EXIF, wherever the chunk sits", () => {
    const chunk = Buffer.concat([Buffer.from([0, 0, 0, 2]), Buffer.from("eXIf"), Buffer.alloc(2), Buffer.alloc(4)]);
    const afterHeader = Buffer.concat([PNG_7X3.subarray(0, 33), chunk, PNG_7X3.subarray(33)]);
    const beforeEnd = Buffer.concat([PNG_7X3.subarray(0, PNG_7X3.length - 12), chunk, PNG_7X3.subarray(PNG_7X3.length - 12)]);
    expect(imageSize(afterHeader, "image/png")).toBeNull();
    expect(imageSize(beforeEnd, "image/png")).toBeNull();
  });

  it("answers null, never a guess and never a throw, for anything it cannot read", () => {
    // Cut short, at every length: a DataView read past the end must not escape.
    for (const [bytes, type] of [
      [PNG_7X3, "image/png"], [jpeg(APP0, exif(6, true), frame(0xc0, 300, 90)), "image/jpeg"],
      [WEBP_LOSSY_7X3, "image/webp"], [WEBP_LOSSLESS_7X3, "image/webp"],
    ] as const) {
      const whole = imageSize(bytes, type);
      for (let length = 0; length < Math.min(bytes.length, 64); length++) {
        const got = imageSize(bytes.subarray(0, length), type);
        expect(got === null || JSON.stringify(got) === JSON.stringify(whole), `${type} cut at ${length}`).toBe(true);
      }
    }
    // A JPEG whose image data starts before any frame header.
    expect(imageSize(jpeg(APP0, segment(0xda, [0, 0])), "image/jpeg")).toBeNull();
    // A side of zero, and one past five digits (the stored name allows five).
    const zero = Buffer.from(PNG_7X3); zero.writeUInt32BE(0, 16);
    expect(imageSize(zero, "image/png")).toBeNull();
    const vast = Buffer.from(PNG_7X3); vast.writeUInt32BE(100_000, 16);
    expect(imageSize(vast, "image/png")).toBeNull();
    // The wrong parser for the bytes, and a type that has none.
    expect(imageSize(PNG_7X3, "image/jpeg")).toBeNull();
    expect(imageSize(PNG_7X3, "image/gif")).toBeNull();
  });
});
