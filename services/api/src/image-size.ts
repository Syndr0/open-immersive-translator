/**
 * Reads pixel dimensions from PNG/JPEG asset buffers and converts them into
 * original PDF points (1 pt = 1/72 in) so high-DPI crops render at true scale.
 */

export const MINERU_DEFAULT_DPI = 200;
export const MINERU_MAX_RENDER_EDGE = 3500;
/** Docling rasterizes pages and pictures with `images_scale = 2.0` (144 DPI). */
export const DOCLING_DEFAULT_DPI = 144;

/** Parses pixel dimensions from PNG or JPEG bytes without external dependencies. */
export function imageDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  // PNG: 8-byte signature followed by the IHDR chunk (4-byte length + "IHDR" + width + height).
  if (bytes.length >= 24
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  // JPEG: SOI (FF D8), then walk markers until SOF0..SOF15 (excluding DHT C4, JPG C8, DAC CC).
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 2;
    while (offset + 1 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++]!;
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS (entropy data follows)
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // Standalone markers
      if (offset + 2 > bytes.length) break;
      const length = view.getUint16(offset, false);
      if (length < 2 || offset + length > bytes.length) break;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (length < 7 || offset + 7 > bytes.length) break;
        const height = view.getUint16(offset + 3, false);
        const width = view.getUint16(offset + 5, false);
        return width > 0 && height > 0 ? { width, height } : undefined;
      }
      offset += length;
    }
  }
  return undefined;
}

/** MinerU's PDF rasterization scale in pixels per PDF point (matches `docvortex.document.pdf.raster`). */
export function mineruRenderScale(pageSizePt?: readonly [number, number]): number {
  const base = MINERU_DEFAULT_DPI / 72;
  if (!pageSizePt) return base;
  const longEdge = Math.max(pageSizePt[0], pageSizePt[1]);
  if (!Number.isFinite(longEdge) || longEdge <= 0) return base;
  return longEdge * base > MINERU_MAX_RENDER_EDGE ? MINERU_MAX_RENDER_EDGE / longEdge : base;
}

/** Converts a cropped asset's pixel width to physical PDF points, rounded to 0.1 pt. */
export function pixelsToPt(widthPx: number, pixelsPerPt: number): number | undefined {
  if (!Number.isFinite(widthPx) || widthPx <= 0 || !Number.isFinite(pixelsPerPt) || pixelsPerPt <= 0) return undefined;
  return Math.round((widthPx / pixelsPerPt) * 10) / 10;
}

/** Fallback source DPI for legacy documents saved before `widthPt` was recorded. */
export function fallbackAssetDpi(assetName: string): number {
  return assetName.toLowerCase().endsWith('.png') ? DOCLING_DEFAULT_DPI : MINERU_DEFAULT_DPI;
}

/** Infers physical width in PDF points from raw PNG/JPEG bytes when `block.widthPt` is absent. */
export function inferAssetWidthPt(assetName: string, bytes: Uint8Array): number | undefined {
  const dims = imageDimensions(bytes);
  return dims ? pixelsToPt(dims.width, fallbackAssetDpi(assetName) / 72) : undefined;
}
