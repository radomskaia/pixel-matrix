import { describe, expect, it } from 'vitest';

import {
  cropTop,
  diffPair,
  downscale,
  embed,
  padToCanvas,
  toJpegDataUri,
} from '../src/compare/image.ts';

import { BLUE, image, RED } from './helpers.ts';

describe('diffPair', () => {
  it('finds nothing in two equal images', () => {
    const result = diffPair(image(40, 30), image(40, 30));

    expect(result).toMatchObject({
      diffPixels: 0,
      totalPixels: 1200,
      ratio: 0,
      sizeChanged: false,
    });
  });

  it('counts the pixels of a changed block', () => {
    const changed = image(
      40,
      30,
      [255, 255, 255],
      [{ x: 0, y: 0, width: 10, height: 6, color: RED }]
    );
    const result = diffPair(image(40, 30), changed);

    expect(result.diffPixels).toBe(60);
    expect(result.ratio).toBeCloseTo(60 / 1200);
  });

  it('pads a taller page and counts its extra rows as a difference, not an error', () => {
    const result = diffPair(image(40, 30), image(40, 40));

    expect(result).toMatchObject({ width: 40, height: 40, sizeChanged: true, diffPixels: 400 });
  });

  it('ignores a change below the per-pixel threshold', () => {
    const result = diffPair(image(20, 20, [200, 200, 200]), image(20, 20, [201, 201, 201]));

    expect(result.diffPixels).toBe(0);
  });
});

describe('padToCanvas', () => {
  it('keeps the source at the top left and leaves the rest transparent', () => {
    const padded = padToCanvas(image(2, 1, RED), 3, 2);

    expect([...padded.subarray(0, 4)]).toEqual([...RED, 255]);
    expect([...padded.subarray(8, 12)]).toEqual([0, 0, 0, 0]);
    expect(padded.length).toBe(3 * 2 * 4);
  });

  it('returns an image of the canvas size as it is', () => {
    const source = image(3, 2);

    expect(padToCanvas(source, 3, 2)).toBe(source.data);
  });
});

describe('downscale', () => {
  it('averages each box of source pixels', () => {
    // a 4×2 image of two colour columns, halved: one pixel each
    const source = image(4, 2, RED, [{ x: 2, y: 0, width: 2, height: 2, color: BLUE }]);
    const scaled = downscale(source, 2);

    expect(scaled).toMatchObject({ width: 2, height: 1 });
    expect([...scaled.data]).toEqual([...RED, 255, ...BLUE, 255]);
  });

  it('never upscales', () => {
    expect(downscale(image(10, 10), 20)).toMatchObject({ width: 10, height: 10 });
  });
});

describe('cropTop', () => {
  it('cuts to the top rows', () => {
    const { image: cropped, truncated, fullHeight } = cropTop(image(5, 50), 20);

    expect(cropped).toMatchObject({ width: 5, height: 20 });
    expect(cropped.data.length).toBe(5 * 20 * 4);
    expect({ truncated, fullHeight }).toEqual({ truncated: true, fullHeight: 50 });
  });

  it('keeps an image that fits, and 0 means no cap', () => {
    expect(cropTop(image(5, 10), 20).truncated).toBe(false);
    expect(cropTop(image(5, 10), 0).truncated).toBe(false);
  });
});

describe('embed', () => {
  it('downscales, caps the height and notes the cut', () => {
    const embedded = embed(image(400, 2000), { width: 100, maxHeight: 300 });

    expect(embedded).toMatchObject({ width: 100, height: 300, truncated: true, fullHeight: 500 });
    expect(embedded.uri).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('gives the same bytes for the same image', () => {
    expect(toJpegDataUri(image(30, 30, RED))).toBe(toJpegDataUri(image(30, 30, RED)));
  });
});
