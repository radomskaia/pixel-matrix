import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { encodePng, type Rgb, type RgbaImage } from '../src/compare/image.ts';
import type { Manifest, ShotRecord } from '../src/shared/tree.ts';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  color: Rgb;
}

/** A `width × height` image of one colour, with rectangles painted over it. */
export function image(
  width: number,
  height: number,
  background: Rgb = [255, 255, 255],
  rects: Rect[] = []
): RgbaImage {
  const data = new Uint8Array(width * height * 4);

  const paint = (x: number, y: number, [red, green, blue]: Rgb) => {
    const offset = (y * width + x) * 4;
    data[offset] = red;
    data[offset + 1] = green;
    data[offset + 2] = blue;
    data[offset + 3] = 255;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      paint(x, y, background);
    }
  }

  for (const rect of rects) {
    for (let y = rect.y; y < Math.min(height, rect.y + rect.height); y++) {
      for (let x = rect.x; x < Math.min(width, rect.x + rect.width); x++) {
        paint(x, y, rect.color);
      }
    }
  }

  return { width, height, data };
}

export function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-matrix-'));
}

export function writePng(file: string, picture: RgbaImage): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodePng(picture));

  return file;
}

/** A shot of a tree: `<root>/<state>/<size>/<id>.png` */
export function writeShot(
  root: string,
  state: string,
  size: string,
  id: string,
  picture: RgbaImage
): string {
  return writePng(path.join(root, state, size, `${id}.png`), picture);
}

export function writeManifest(
  root: string,
  shots: ShotRecord[],
  states = [...new Set(shots.map((shot) => shot.state))]
): void {
  const manifest: Manifest = {
    tool: 'pixel-matrix',
    version: 1,
    baseUrl: 'http://example.test',
    states,
    shots,
  };
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest));
}

export const RED: Rgb = [220, 30, 30];
export const BLUE: Rgb = [30, 60, 220];
