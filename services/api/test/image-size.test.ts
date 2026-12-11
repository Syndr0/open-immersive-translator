import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageDimensions, inferAssetWidthPt, mineruRenderScale, pixelsToPt } from '../src/image-size.ts';

/** Minimal valid PNG header with IHDR dimensions. */
function fakePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

/** Minimal valid JPEG containing an APP0 segment followed by an SOF0 or SOF2 frame header. */
function fakeJpeg(width: number, height: number, sofMarker = 0xc0): Buffer {
  return Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46, // APP0 (length 6)
    0xff, 0xff, sofMarker, // padded SOF marker
    0x00, 0x0b, // length 11
    0x08, // precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, // components (truncated tail after SOF)
    0xff, 0xd9, // EOI
  ]);
}

test('imageDimensions reads PNG, baseline JPEG, and progressive JPEG headers safely', () => {
  assert.deepEqual(imageDimensions(fakePng(659, 432)), { width: 659, height: 432 });
  assert.deepEqual(imageDimensions(fakeJpeg(1351, 489, 0xc0)), { width: 1351, height: 489 });
  assert.deepEqual(imageDimensions(fakeJpeg(574, 143, 0xc2)), { width: 574, height: 143 });
  assert.equal(imageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), undefined);
  assert.equal(imageDimensions(new Uint8Array([1, 2, 3])), undefined);
});

test('mineruRenderScale matches 200 DPI for standard pages and clamps oversized pages at 3500 px', () => {
  assert.ok(Math.abs(mineruRenderScale([612, 792]) - 200 / 72) < 1e-9);
  assert.ok(Math.abs(mineruRenderScale([595.3, 841.9]) - 200 / 72) < 1e-9);
  assert.ok(Math.abs(mineruRenderScale([1500, 2000]) - 3500 / 2000) < 1e-9);
  assert.equal(pixelsToPt(574, mineruRenderScale([612, 792])), 206.6);
  assert.equal(pixelsToPt(1351, mineruRenderScale([612, 792])), 486.4);
});

test('inferAssetWidthPt falls back to 200 DPI for MinerU JPEGs and 144 DPI for Docling PNGs', () => {
  assert.equal(inferAssetWidthPt('table-1.jpg', fakeJpeg(574, 143)), 206.6);
  assert.equal(inferAssetWidthPt('figure-1.png', fakePng(480, 320)), 240);
  assert.equal(inferAssetWidthPt('empty.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), undefined);
});
