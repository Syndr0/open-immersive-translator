import { readFile } from 'node:fs/promises';
import { imageDimensions, mineruRenderScale, pixelsToPt } from './image-size.ts';
import { PICTURE_PAGE_TEXT, type MineruService } from './mineru.ts';
import { readPageSizes } from './parser.ts';
import type { Store } from './store.ts';

/**
 * Gives a document saved before covers were kept whole its whole cover, on the page (1-based) where
 * the parser left only a piece of the picture. Translations are stored by block and chapters by
 * position, so nothing is read again: one figure gets another image and width, and that is all.
 * The new image has a new name, because browsers keep an image they have seen for a year; the old
 * file stays beside it. Returns undefined when the page is not one picture cut down to one figure.
 */
export async function restoreCover(store: Store, mineru: MineruService, id: string, page = 1): Promise<{ blockId: string; from: string; to: string; widthPt?: number } | undefined> {
  const document = (await store.load(id))?.document;
  if (!document || document.format !== 'pdf' || document.parsing) return undefined;
  const blocks = document.blocks.filter(block => block.page === page);
  const pictures = blocks.filter(block => block.asset);
  const figure = pictures[0];
  const characters = blocks.reduce((sum, block) => sum + block.text.length, 0);
  if (pictures.length !== 1 || figure?.type !== 'figure' || characters > PICTURE_PAGE_TEXT) return undefined;
  const from = figure.asset!, to = `${from.replace(/\.[a-z]+$/, '')}-whole.jpg`;
  if (from.endsWith('-whole.jpg')) return undefined;

  const input = await readFile(store.sourcePath(id));
  const bytes = await mineru.pagePicture(input, page);
  const size = bytes && imageDimensions(bytes);
  if (!size) return undefined;
  const widthPt = pixelsToPt(size.width, mineruRenderScale((await readPageSizes(input, page, page)).get(page)));
  await store.saveAssets(id, [{ name: to, bytes: Buffer.from(bytes) }]);
  let changed = false;
  await store.updateDocument(id, current => ({ ...current, blocks: current.blocks.map(block => {
    if (block.id !== figure.id || block.asset !== from) return block;
    changed = true;
    return { ...block, asset: to, ...(widthPt ? { widthPt } : {}) };
  }) }));
  return changed ? { blockId: figure.id, from, to, ...(widthPt ? { widthPt } : {}) } : undefined;
}
