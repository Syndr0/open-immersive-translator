import { zipSync, strToU8, type Zippable } from 'fflate';
import katex from 'katex';
import { displayTaggedMath, isTranslatable, repairLatex, parseTable, splitRich, type DocumentBlock, type DocumentChapter } from '@oit/core';
import { assetMimeType, type DocumentRecord } from './store.ts';

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

/** Exports are standalone files, so formulas become MathML that browsers and EPUB 3 readers render without fonts. */
const math = (latex: string, displayMode: boolean) => katex.renderToString(repairLatex(latex), { displayMode, throwOnError: false, strict: 'ignore', output: 'mathml' });

/** Formulas with LaTeX render as MathML/TeX, so their backup crop image is only embedded when LaTeX is absent. */
export const usesAssetImage = (block: DocumentBlock) =>
  Boolean(block.asset && (block.type === 'figure' || block.type === 'table' || (block.type === 'formula' && !block.text.trim())));
const rich = (text: string, xhtml = false) => splitRich(text).map(part => {
  let html = part.kind === 'text' ? escapeHtml(part.value).replace(/\n/g, xhtml ? '<br/>' : '<br>') : math(part.value, part.display);
  if (part.href) html = `<a href="${escapeHtml(part.href)}">${html}</a>`;
  if (part.em) html = `<em>${html}</em>`;
  if (part.strong) html = `<strong>${html}</strong>`;
  return html;
}).join('');

function tableHtml(text: string, translation?: string, xhtml = false) {
  const rows = parseTable(text), other = translation === undefined ? undefined : parseTable(translation);
  const cell = (value: string, r: number, c: number) => {
    const translated = other?.[r]?.[c];
    return `${rich(value, xhtml)}${translated && translated !== value ? `<span class="cell-translation">${rich(translated, xhtml)}</span>` : ''}`;
  };
  return `<table>${rows.map((row, r) => `<tr>${row.map((value, c) => `<${r ? 'td' : 'th'}>${cell(value, r, c)}</${r ? 'td' : 'th'}>`).join('')}</tr>`).join('')}</table>`;
}

function blockHtml(block: DocumentBlock, text: string, image?: string, xhtml = false) {
  const img = (src: string) => xhtml ? `<img src="${escapeHtml(src)}" alt=""/>` : `<img src="${src}" alt="">`;
  if (block.type === 'code') return `<pre><code>${escapeHtml(text)}</code></pre>`;
  if (block.type === 'formula') return text.trim() ? math(text, true) : image ? img(image) : '';
  if (block.type === 'figure') return image ? img(image) : '';
  if (block.type === 'table') return image ? img(image) : tableHtml(text, undefined, xhtml);
  if (block.type === 'heading') { const level = Math.max(1, Math.min(6, block.level || 2)); return `<h${level}>${rich(text, xhtml)}</h${level}>`; }
  return `<p>${rich(text, xhtml)}</p>`;
}

const STYLE = `body{font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,"PingFang SC","Microsoft YaHei",sans-serif;color:#0f1419;max-width:860px;margin:40px auto;padding:0 28px}
h1,h2,h3,h4{line-height:1.3;break-after:avoid;margin:28px 0 8px}h1{font-size:26px}h2{font-size:21px}h3{font-size:18px}h4{font-size:16px}
section{margin:0 0 18px}p{margin:0;orphans:3;widows:3;overflow-wrap:anywhere}
.translation{background:#f0f0f0;border-radius:10px;padding:10px 14px;margin-top:8px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.heading .translation{display:inline-block;padding:3px 10px;margin-top:4px}.heading .translation :is(h1,h2,h3,h4){margin:0;font-size:16px}
.list{display:flex;gap:10px;padding-left:8px}.list>.marker{min-width:1.4em;text-align:right}.list>div{flex:1;min-width:0}
.caption p,.reference p{font-size:14px}.footnote p{font-size:12px;color:#536471}
.figure,.table{text-align:center;break-inside:avoid}.figure img,.table img{max-width:100%;height:auto}
math[display=block]{margin:8px 0;overflow-x:auto}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f7f9f9;padding:14px;border-radius:10px;font-size:13px}
table{border-collapse:collapse;width:100%;break-inside:avoid;font-size:14px}th,td{border:1px solid #cfd9de;padding:6px 8px;text-align:start;vertical-align:top;overflow-wrap:anywhere}thead{display:table-header-group}
.cell-translation{display:block;margin-top:3px;padding:1px 6px;border-radius:5px;background:#f0f0f0;font-size:13px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.note{font-size:13px;color:#536471}@page{margin:16mm}@media print{body{max-width:none;margin:0;padding:0}a{color:inherit}}`;

const EPUB_STYLE = `body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",serif;line-height:1.65;margin:1em}
h1,h2,h3,h4,h5,h6{line-height:1.3;page-break-after:avoid;break-after:avoid;margin:1.4em 0 .5em}
section{margin:0 0 1em}p{margin:0;overflow-wrap:anywhere}
.translation{background:rgba(128,128,128,0.1);border-left:3px solid rgba(128,128,128,0.35);border-radius:4px;padding:.5em .75em;margin-top:.45em}
.heading .translation{display:inline-block;padding:.2em .6em;margin-top:.3em}.heading .translation h1,.heading .translation h2,.heading .translation h3,.heading .translation h4,.heading .translation h5,.heading .translation h6{margin:0;font-size:.92em}
.list{margin:0 0 .8em;padding-left:.6em}.list .marker{font-weight:600;margin-right:.45em}
.caption p,.reference p{font-size:.9em}.footnote p{font-size:.82em;opacity:.78}
.figure,.table{text-align:center;page-break-inside:avoid;break-inside:avoid;margin:1.2em 0}.figure img,.table img{max-width:100%;height:auto}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:rgba(128,128,128,0.08);padding:.7em .9em;border-radius:6px;font-size:.85em;font-family:monospace}
table{border-collapse:collapse;width:100%;font-size:.88em;margin:.8em 0}th,td{border:1px solid rgba(128,128,128,0.35);padding:.35em .5em;text-align:start;vertical-align:top}
.cell-translation{display:block;margin-top:.25em;padding:.15em .4em;background:rgba(128,128,128,0.1);border-radius:3px;font-size:.9em}
.note{font-size:.82em;opacity:.7}.cover-wrap{text-align:center;margin:1.5em 0}.cover-wrap img{max-width:100%;max-height:85vh;height:auto}`;

function renderHtmlSection(block: DocumentBlock, target: string | undefined, bilingual: boolean, image: string | undefined, xhtml: boolean): string {
  let inner: string;
  if (!isTranslatable(block)) inner = blockHtml(block, block.text, image, xhtml);
  else if (block.type === 'table' && target !== undefined) inner = bilingual ? tableHtml(block.text, target, xhtml) : tableHtml(target, undefined, xhtml);
  else if (bilingual && target?.trim() === block.text.trim()) inner = `<div class="source">${blockHtml(block, block.text, undefined, xhtml)}</div>`;
  else inner = `${bilingual || target === undefined ? `<div class="source">${blockHtml(block, block.text, undefined, xhtml)}</div>` : ''}${target !== undefined ? `<div class="translation" dir="auto">${blockHtml(block, target, undefined, xhtml)}</div>` : '<p class="note">Untranslated source</p>'}`;
  if (block.type === 'list') inner = `<span class="marker">${escapeHtml(block.marker ?? '•')}</span><div>${inner}</div>`;
  return `<section class="${block.type}">${inner}</section>`;
}

function selectBlocks(record: DocumentRecord, chapterId?: string): DocumentBlock[] {
  if (!chapterId) return record.document.blocks;
  const chapter = record.document.chapters?.find(item => item.id === chapterId);
  return chapter ? record.document.blocks.slice(chapter.startBlock, chapter.endBlock) : record.document.blocks;
}

export function exportDocument(
  record: DocumentRecord,
  language: string,
  format: string,
  mode: string,
  images: ReadonlyMap<string, string> = new Map(),
  options: { chapterId?: string } = {},
) {
  const translation = record.translations[language];
  const bilingual = mode !== 'translated';
  const blocks = selectBlocks(record, options.chapterId);
  if (format === 'md') {
    return `# ${record.document.metadata?.title || record.document.name}\n\n` + blocks.map(block => {
      const image = block.asset ? images.get(block.asset) : undefined;
      const render = (source: string) => {
        const text = block.type === 'code' || block.type === 'formula' ? source : displayTaggedMath(source);
        return block.type === 'heading' ? `${'#'.repeat(block.level || 2)} ${text}`
        : block.type === 'code' ? `\`\`\`\n${text}\n\`\`\`` : block.type === 'formula' ? (text.trim() ? `$$\n${repairLatex(text)}\n$$` : image ? `![](${image})` : '')
        : block.type === 'figure' ? (image ? `![](${image})` : '')
        : block.type === 'table' ? (image ? `![](${image})` : text)
        : block.type === 'list' ? `${block.marker ?? '-'} ${text}` : text;
      };
      if (!isTranslatable(block)) return render(block.text);
      const target = translation?.units[block.id];
      return bilingual ? `${render(block.text)}${target ? `\n\n${render(target)}` : '\n\n[Untranslated source]'}` : target !== undefined ? render(target) : `${render(block.text)}\n\n[Untranslated source]`;
    }).filter(Boolean).join('\n\n');
  }
  return `<!doctype html><html lang="${escapeHtml(language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(record.document.metadata?.title || record.document.name)}</title><style>${STYLE}</style></head><body><p class="note">Open Immersive Translator · ${escapeHtml(language)} · ${bilingual ? 'Bilingual' : 'Translated'}</p>${blocks.map(block => renderHtmlSection(block, translation?.units[block.id], bilingual, block.asset ? images.get(block.asset) : undefined, false)).join('\n')}</body></html>`;
}

/**
 * Exports a document or book as a standalone EPUB 3 archive (with EPUB 2 NCX compatibility),
 * embedding MathML formulas, images, cover art, and bilingual or translated-only chapters.
 */
export function exportEpub(
  record: DocumentRecord,
  language: string,
  mode: string,
  rawImages: ReadonlyMap<string, Buffer> = new Map(),
  options: { chapterId?: string } = {},
): Buffer {
  const { document } = record;
  const translation = record.translations[language];
  const bilingual = mode !== 'translated';
  const title = document.metadata?.title?.trim() || document.name.replace(/\.[^.]+$/, '');
  const author = document.metadata?.author?.trim();
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const identifier = `urn:uuid:${document.id}`;

  let chapters: DocumentChapter[];
  if (options.chapterId) {
    const found = document.chapters?.find(item => item.id === options.chapterId);
    chapters = found ? [found] : [{ id: 'ch-1', title, level: 1, startBlock: 0, endBlock: document.blocks.length }];
  } else if (document.chapters?.length) {
    chapters = document.chapters;
  } else {
    chapters = [{ id: 'ch-1', title, level: 1, startBlock: 0, endBlock: document.blocks.length }];
  }

  const usedAssets = new Set<string>();
  if (document.metadata?.coverAsset && rawImages.has(document.metadata.coverAsset)) usedAssets.add(document.metadata.coverAsset);

  const chapterFiles: Array<{ id: string; href: string; title: string; level: number; xhtml: string; hasMath: boolean }> = [];
  chapters.forEach((chapter, index) => {
    const slice = document.blocks.slice(chapter.startBlock, chapter.endBlock);
    if (!slice.length) return;
    const sections = slice.map(block => {
      let imageHref: string | undefined;
      if (block.asset && usesAssetImage(block) && rawImages.has(block.asset)) {
        usedAssets.add(block.asset);
        imageHref = `images/${block.asset}`;
      }
      return renderHtmlSection(block, translation?.units[block.id], bilingual, imageHref, true);
    });
    const body = sections.join('\n');
    const hasMath = body.includes('<math');
    const href = `chapter-${String(index + 1).padStart(3, '0')}.xhtml`;
    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeHtml(language)}">\n<head>\n<meta charset="utf-8"/>\n<title>${escapeHtml(chapter.title)}</title>\n<link rel="stylesheet" type="text/css" href="style.css"/>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
    chapterFiles.push({ id: `ch${index + 1}`, href, title: chapter.title, level: chapter.level ?? 1, xhtml, hasMath });
  });

  if (!chapterFiles.length) {
    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeHtml(language)}"><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><p>${escapeHtml(title)}</p></body></html>\n`;
    chapterFiles.push({ id: 'ch1', href: 'chapter-001.xhtml', title, level: 1, xhtml, hasMath: false });
  }

  const coverAsset = document.metadata?.coverAsset && usedAssets.has(document.metadata.coverAsset) ? document.metadata.coverAsset : undefined;
  const coverHtml = coverAsset
    ? `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeHtml(language)}"><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><div class="cover-wrap"><img src="images/${escapeHtml(coverAsset)}" alt="${escapeHtml(title)}"/></div></body></html>\n`
    : undefined;

  const navItems = chapterFiles.map(chapter => `      <li><a href="${escapeHtml(chapter.href)}">${escapeHtml(chapter.title)}</a></li>`).join('\n');
  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeHtml(language)}">\n<head>\n<meta charset="utf-8"/>\n<title>${escapeHtml(title)}</title>\n<link rel="stylesheet" type="text/css" href="style.css"/>\n</head>\n<body>\n  <nav epub:type="toc" id="toc">\n    <h1>${escapeHtml(title)}</h1>\n    <ol>\n${navItems}\n    </ol>\n  </nav>\n</body>\n</html>\n`;

  const ncxPoints = chapterFiles.map((chapter, index) => `    <navPoint id="nav-${index + 1}" playOrder="${index + 1}"><navLabel><text>${escapeHtml(chapter.title)}</text></navLabel><content src="${escapeHtml(chapter.href)}"/></navPoint>`).join('\n');
  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n  <head>\n    <meta name="dtb:uid" content="${escapeHtml(identifier)}"/>\n    <meta name="dtb:depth" content="1"/>\n    <meta name="dtb:totalPageCount" content="0"/>\n    <meta name="dtb:maxPageNumber" content="0"/>\n  </head>\n  <docTitle><text>${escapeHtml(title)}</text></docTitle>\n  <navMap>\n${ncxPoints}\n  </navMap>\n</ncx>\n`;

  const manifestEntries: string[] = [
    `    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `    <item id="css" href="style.css" media-type="text/css"/>`,
  ];
  if (coverHtml) manifestEntries.push(`    <item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml"/>`);
  for (const chapter of chapterFiles) {
    manifestEntries.push(`    <item id="${chapter.id}" href="${escapeHtml(chapter.href)}" media-type="application/xhtml+xml"${chapter.hasMath ? ' properties="mathml"' : ''}/>`);
  }
  let imageCounter = 0;
  let coverManifestId: string | undefined;
  for (const name of usedAssets) {
    const id = name === coverAsset ? 'cover-image' : `img${++imageCounter}`;
    if (name === coverAsset) coverManifestId = id;
    manifestEntries.push(`    <item id="${id}" href="images/${escapeHtml(name)}" media-type="${assetMimeType(name)}"${name === coverAsset ? ' properties="cover-image"' : ''}/>`);
  }

  const spineEntries: string[] = [
    ...(coverHtml ? ['    <itemref idref="cover-page"/>'] : []),
    ...chapterFiles.map(chapter => `    <itemref idref="${chapter.id}"/>`),
  ];

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="${escapeHtml(language)}">\n  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n    <dc:identifier id="pub-id">${escapeHtml(identifier)}</dc:identifier>\n    <dc:title>${escapeHtml(title)}</dc:title>\n${author ? `    <dc:creator>${escapeHtml(author)}</dc:creator>\n` : ''}    <dc:language>${escapeHtml(language)}</dc:language>\n    <meta property="dcterms:modified">${modified}</meta>\n${coverManifestId ? `    <meta name="cover" content="${coverManifestId}"/>\n` : ''}  </metadata>\n  <manifest>\n${manifestEntries.join('\n')}\n  </manifest>\n  <spine toc="ncx">\n${spineEntries.join('\n')}\n  </spine>\n</package>\n`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n  <rootfiles>\n    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>\n  </rootfiles>\n</container>\n`;

  // Per EPUB OCF spec, `mimetype` MUST be the first entry and stored uncompressed (level 0).
  const archive: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(containerXml),
    'OEBPS/content.opf': strToU8(contentOpf),
    'OEBPS/nav.xhtml': strToU8(navXhtml),
    'OEBPS/toc.ncx': strToU8(tocNcx),
    'OEBPS/style.css': strToU8(EPUB_STYLE),
  };
  if (coverHtml) archive['OEBPS/cover.xhtml'] = strToU8(coverHtml);
  for (const chapter of chapterFiles) archive[`OEBPS/${chapter.href}`] = strToU8(chapter.xhtml);
  for (const name of usedAssets) {
    const bytes = rawImages.get(name);
    if (bytes?.length) archive[`OEBPS/images/${name}`] = new Uint8Array(bytes);
  }
  return Buffer.from(zipSync(archive));
}
