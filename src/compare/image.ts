// Pure-JS image operations: no native dependencies. pngjs decodes the shots, pixelmatch diffs a
// padded pair, jpeg-js encodes the downscaled panels the report embeds. Nothing here reads the
// clock or a random source, so the same inputs always give byte-identical output.

import fs from 'node:fs';

import jpeg from 'jpeg-js';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

import { toError } from '../shared/narrow.ts';

/** A decoded image: RGBA, 4 bytes a pixel, row by row. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface DiffResult {
  diffPixels: number;
  totalPixels: number;
  /** diffPixels / totalPixels, 0 for an empty canvas */
  ratio: number;
  /** pixelmatch's output: the faded page with the differing pixels painted over it */
  diffImage: RgbaImage;
  width: number;
  height: number;
  sizeChanged: boolean;
}

/** An image ready to embed in the report. */
export interface EmbeddedImage {
  /** `data:image/jpeg;base64,…` */
  uri: string;
  width: number;
  height: number;
  /** taller than the height cap and cut to it */
  truncated: boolean;
  /** the downscaled height before the cap */
  fullHeight: number;
}

export type Rgb = [number, number, number];

const WHITE: Rgb = [255, 255, 255];

export interface EmbedOptions {
  width: number;
  /** 0 or absent: no cap */
  maxHeight?: number;
  quality?: number;
  background?: Rgb;
}

const BYTES_PER_PIXEL = 4;

/**
 * Decodes a PNG file. Throws with the path in the message when the file is unreadable or not a PNG:
 * the caller decides whether that fails one shot or the whole run.
 */
export function loadPng(filePath: string): RgbaImage {
  let buffer: Buffer;

  try {
    buffer = fs.readFileSync(filePath);
  } catch (error) {
    throw new Error(`cannot read PNG "${filePath}": ${toError(error).message}`);
  }

  try {
    const png = PNG.sync.read(buffer);

    return { width: png.width, height: png.height, data: png.data };
  } catch (error) {
    throw new Error(`cannot decode PNG "${filePath}": ${toError(error).message}`);
  }
}

/** Encodes an image as PNG bytes. */
export function encodePng(image: RgbaImage): Buffer {
  const png = new PNG({ width: image.width, height: image.height });
  png.data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);

  return PNG.sync.write(png);
}

/**
 * Copies `source` into the top left of a transparent `width × height` canvas. The area beyond the
 * source stays transparent, so when two shots of different sizes are padded to one canvas the extra
 * area counts as a difference: a page that grew is reported, not silently cropped away.
 */
export function padToCanvas(source: RgbaImage, width: number, height: number): Uint8Array {
  if (source.width === width && source.height === height) {
    return source.data;
  }

  const out = new Uint8Array(width * height * BYTES_PER_PIXEL);
  const sourceRowBytes = source.width * BYTES_PER_PIXEL;
  const targetRowBytes = width * BYTES_PER_PIXEL;

  for (let row = 0; row < source.height; row++) {
    out.set(
      source.data.subarray(row * sourceRowBytes, (row + 1) * sourceRowBytes),
      row * targetRowBytes
    );
  }

  return out;
}

/**
 * Diffs two images. Both are padded to the larger width and height first (see padToCanvas), so a
 * size change shows up as differing pixels rather than as an error.
 *
 * @param threshold - pixelmatch's per-pixel colour threshold (0…1), not the report's ratio gate
 */
export function diffPair(
  baseline: RgbaImage,
  candidate: RgbaImage,
  { threshold = 0.1 } = {}
): DiffResult {
  const width = Math.max(baseline.width, candidate.width);
  const height = Math.max(baseline.height, candidate.height);
  const sizeChanged = baseline.width !== candidate.width || baseline.height !== candidate.height;
  const output = new Uint8Array(width * height * BYTES_PER_PIXEL);

  const diffPixels = pixelmatch(
    padToCanvas(baseline, width, height),
    padToCanvas(candidate, width, height),
    output,
    width,
    height,
    { threshold, includeAA: false }
  );

  const totalPixels = width * height;

  return {
    diffPixels,
    totalPixels,
    ratio: totalPixels === 0 ? 0 : diffPixels / totalPixels,
    diffImage: { width, height, data: output },
    width,
    height,
    sizeChanged,
  };
}

/**
 * Downscales to `targetWidth` by averaging each source box: a clean thumbnail without a resize
 * dependency. Keeps the aspect ratio and never upscales.
 */
export function downscale(source: RgbaImage, targetWidth: number): RgbaImage {
  if (targetWidth >= source.width || targetWidth < 1) {
    return { width: source.width, height: source.height, data: new Uint8Array(source.data) };
  }

  const scale = source.width / targetWidth;
  const width = targetWidth;
  const height = Math.max(1, Math.round(source.height / scale));
  const out = new Uint8Array(width * height * BYTES_PER_PIXEL);
  const data = source.data;

  for (let targetY = 0; targetY < height; targetY++) {
    const fromY = Math.floor(targetY * scale);
    const toY = Math.min(source.height, Math.floor((targetY + 1) * scale) || fromY + 1);

    for (let targetX = 0; targetX < width; targetX++) {
      const fromX = Math.floor(targetX * scale);
      const toX = Math.min(source.width, Math.floor((targetX + 1) * scale) || fromX + 1);
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      let count = 0;

      for (let y = fromY; y < toY; y++) {
        let index = (y * source.width + fromX) * BYTES_PER_PIXEL;

        for (let x = fromX; x < toX; x++) {
          red += data[index]!;
          green += data[index + 1]!;
          blue += data[index + 2]!;
          alpha += data[index + 3]!;
          count++;
          index += BYTES_PER_PIXEL;
        }
      }

      const target = (targetY * width + targetX) * BYTES_PER_PIXEL;
      out[target] = Math.round(red / count);
      out[target + 1] = Math.round(green / count);
      out[target + 2] = Math.round(blue / count);
      out[target + 3] = Math.round(alpha / count);
    }
  }

  return { width, height, data: out };
}

/**
 * Cuts an image to its top `maxHeight` rows; 0 keeps it whole. Full-page shots run to many
 * thousands of pixels: the report embeds their top and links the file for the rest.
 */
export function cropTop(
  image: RgbaImage,
  maxHeight: number
): { image: RgbaImage; truncated: boolean; fullHeight: number } {
  if (!maxHeight || image.height <= maxHeight) {
    return { image, truncated: false, fullHeight: image.height };
  }

  return {
    image: {
      width: image.width,
      height: maxHeight,
      data: image.data.slice(0, image.width * BYTES_PER_PIXEL * maxHeight),
    },
    truncated: true,
    fullHeight: image.height,
  };
}

/**
 * Encodes an image as a base64 JPEG data URI. JPEG keeps a report with hundreds of panels to a few
 * megabytes. Transparent pixels are flattened onto `background` first, so the padding of a diff
 * reads as a plain fill and not as JPEG noise.
 */
export function toJpegDataUri(
  image: RgbaImage,
  { quality = 70, background = WHITE }: { quality?: number; background?: Rgb } = {}
): string {
  const [backgroundRed, backgroundGreen, backgroundBlue] = background;
  const source = image.data;
  const pixels = image.width * image.height;
  const flat = Buffer.alloc(pixels * BYTES_PER_PIXEL);

  for (let pixel = 0; pixel < pixels; pixel++) {
    const offset = pixel * BYTES_PER_PIXEL;
    const alpha = source[offset + 3]! / 255;
    flat[offset] = Math.round(source[offset]! * alpha + backgroundRed * (1 - alpha));
    flat[offset + 1] = Math.round(source[offset + 1]! * alpha + backgroundGreen * (1 - alpha));
    flat[offset + 2] = Math.round(source[offset + 2]! * alpha + backgroundBlue * (1 - alpha));
    flat[offset + 3] = 255;
  }

  const encoded = jpeg.encode({ data: flat, width: image.width, height: image.height }, quality);

  return `data:image/jpeg;base64,${encoded.data.toString('base64')}`;
}

/**
 * Downscales to `width`, cuts to `maxHeight` rows and encodes as a JPEG data URI.
 *
 * When a cap applies the source is cut first to the rows that survive it, so the downscale never
 * walks the long tail of a full-page shot only to throw it away.
 */
export function embed(
  image: RgbaImage,
  { width, maxHeight = 0, quality = 70, background }: EmbedOptions
): EmbeddedImage {
  const scale = width < image.width ? image.width / width : 1;
  const fullHeight = Math.max(1, Math.round(image.height / scale));
  const truncated = maxHeight > 0 && fullHeight > maxHeight;
  let source = image;

  if (truncated) {
    // a little slack, so rounding in the downscale still leaves a full maxHeight to cut
    const sourceRows = Math.min(image.height, Math.ceil(maxHeight * scale) + Math.ceil(scale));
    source = cropTop(image, sourceRows).image;
  }

  const capped = cropTop(downscale(source, width), maxHeight).image;

  return {
    uri: toJpegDataUri(capped, background ? { quality, background } : { quality }),
    width: capped.width,
    height: capped.height,
    truncated,
    fullHeight,
  };
}
