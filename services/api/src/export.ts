import { zipSync, strToU8, type Zippable } from 'fflate';
import katex from 'katex';
import { displayTaggedMath, formatKeywordsText, frameClasses, frontMatterRoles, isBlockTranslatable, repairLatex, parseTable, splitInlineAbstract, splitRich, type DocumentBlock, type DocumentChapter, type FrontMatterRole } from '@oit/core';
import { assetMimeType, type DocumentRecord } from './store.ts';

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

/** Exports are standalone files, so formulas become MathML that browsers and EPUB 3 readers render without fonts. */
const math = (latex: string, displayMode: boolean) => katex.renderToString(repairLatex(latex), { displayMode, throwOnError: false, strict: 'ignore', output: 'mathml' });

/** Formulas with LaTeX render as MathML/TeX, so their backup crop image is only embedded when LaTeX is absent. */
export const usesAssetImage = (block: DocumentBlock) =>
  Boolean(block.asset && (block.type === 'figure' || block.type === 'table' || (block.type === 'formula' && !block.text.trim())));
const rich = (text: string, xhtml = false) => splitRich(text).map(part => {
  let html = part.kind === 'text' ? escapeHtml(part.value).replace(/\n/g, xhtml ? '<br/>' : '<br>') : math(part.value, part.display);
  if (part.code) html = `<code>${html}</code>`;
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

function imageHtml(src: string, widthPt: number | undefined, xhtml: boolean) {
  const valid = typeof widthPt === 'number' && Number.isFinite(widthPt) && widthPt > 0 ? Math.round(widthPt * 10) / 10 : undefined;
  return `<img src="${escapeHtml(src)}" alt=""${valid ? ` style="--asset-width:${valid}pt"` : ''}${xhtml ? '/' : ''}>`;
}

/** A list item Markdown reads as one: bullets as `-`, nested items indented, with a marker it has no form for kept in the text. */
function markdownItem(block: DocumentBlock, text: string): string {
  const marker = block.marker ?? '•', number = /^\d+[.)]$/.test(marker);
  const indent = '    '.repeat(Math.min(6, block.level ?? 1) - 1);
  const opening = number ? marker : marker === '☐' ? '- [ ]' : marker === '☑' || marker === '☒' ? '- [x]' : /^[•◦▪▫‣⁃·∙●○■□–—-]$/u.test(marker) ? '-' : `- ${marker}`;
  return `${indent}${opening} ${text.replace(/\n/g, `\n${indent}  `)}`;
}

function blockHtml(block: DocumentBlock, text: string, image?: string, widthPt?: number, xhtml = false) {
  if (block.type === 'code') return `<pre><code>${escapeHtml(text)}</code></pre>`;
  if (block.type === 'formula') return text.trim() ? math(text, true) : image ? imageHtml(image, widthPt, xhtml) : '';
  if (block.type === 'figure') return image ? imageHtml(image, widthPt, xhtml) : '';
  if (block.type === 'table') return image ? imageHtml(image, widthPt, xhtml) : tableHtml(text, undefined, xhtml);
  if (block.type === 'heading') { const level = Math.max(1, Math.min(6, block.level || 2)); return `<h${level}>${rich(text, xhtml)}</h${level}>`; }
  return `<p>${rich(text, xhtml)}</p>`;
}

const STYLE = `body{--asset-scale:1.25;font:16.5px/1.68 Georgia,Charter,"Iowan Old Style","Times New Roman","PingFang SC","Hiragino Sans GB",serif;color:#111;max-width:860px;margin:40px auto;padding:0 28px}
h1,h2,h3,h4{line-height:1.32;break-after:avoid;margin:0}h1{font-size:25px;font-weight:600}h2{font-size:21px;font-weight:700}h3{font-size:18px;font-weight:700}h4{font-size:16px;font-weight:700}
section{margin:0 0 18px}section.heading{margin:28px 0 10px}section.heading:first-of-type{margin-top:0}
p{margin:0;orphans:3;widows:3;overflow-wrap:anywhere}
.translation{font-family:"PingFang SC","Hiragino Sans GB","Noto Sans SC","Microsoft YaHei",-apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.7;background:#f3f4f6;border-radius:10px;padding:10px 14px;margin-top:8px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.heading:not(.front-title){display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 12px}
.heading:not(.front-title) .translation{display:inline-block;padding:3px 10px;margin-top:0;border-radius:8px}
.heading .translation :is(h1,h2,h3,h4){margin:0;font-size:16px;font-weight:600}
.front-title{text-align:center;margin:8px 0 16px}.front-title .source :is(h1,h2){font-size:25px;font-weight:600}
.front-title .translation{display:inline-block;margin-top:10px;padding:8px 18px}.front-title .translation :is(h1,h2){font-size:18px;font-weight:600}
.front-authors{max-width:680px;margin:0 auto 20px;text-align:center}.front-authors:has(+ .front-authors){margin-bottom:6px}.front-authors p{font-size:15px;line-height:1.6}.front-authors .translation{display:inline-block;margin-top:4px;padding:4px 12px}
.front-abstract{justify-content:center;text-align:center;margin:22px 0 12px}.front-abstract .source :is(h1,h2,h3,h4){font-size:17px;font-weight:700}
.list{display:flex;gap:10px;padding-left:8px}.list:has(+ .list){margin-bottom:10px}.list>.marker{min-width:1.4em;text-align:right}.list>div{flex:1;min-width:0}
.caption p,.reference p{font-size:14px;line-height:1.55}.footnote p{font-size:12.5px;color:#536471;line-height:1.5}
.figure,.table,.formula{text-align:center;break-inside:avoid}
.figure img,.formula img{width:auto;max-width:min(100%,calc(var(--asset-width,100%) * var(--asset-scale)));height:auto}
.table img{width:auto;max-width:min(100%,calc(var(--asset-width,100%) * var(--asset-scale) + 30px));height:auto;padding:10px 14px;border:1px solid #e5e7eb;border-radius:10px;background:#fff;box-sizing:border-box}
math[display=block]{margin:8px 0;overflow-x:auto}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f7f9f9;border:1px solid #e5e7eb;padding:14px;border-radius:10px;font-family:Menlo,Consolas,monospace;font-size:13px;break-inside:avoid}
table{border-collapse:collapse;width:100%;break-inside:avoid;font-size:14px}th,td{border:1px solid #cfd9de;padding:6px 8px;text-align:start;vertical-align:top;overflow-wrap:anywhere}thead{display:table-header-group}
.cell-translation{font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;display:block;margin-top:3px;padding:1px 6px;border-radius:5px;background:#f3f4f6;font-size:13px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.note{font-family:"PingFang SC",-apple-system,sans-serif;font-size:13px;color:#536471}@page{size:A4;margin:16mm 17mm}@media print{body{--asset-scale:1;max-width:none;margin:0;padding:0;font-size:9.8pt;line-height:1.56}.note{display:none}.translation{font-size:9.2pt;padding:2.2mm 3.5mm;border-radius:2mm}.figure img,.formula img{max-height:225mm}.table img{max-width:min(100%,calc(var(--asset-width,100%) * var(--asset-scale) + 7mm));max-height:225mm;padding:2mm 3mm;border:.5pt solid #e5e7eb;border-radius:1.5mm}a{color:inherit}}
.boxed{margin:0;padding:6px 20px;border:0 solid #cfd9de;border-left-width:1px;border-right-width:1px}.boxed.box-start{margin-top:24px;padding-top:16px;border-top-width:1px;border-radius:10px 10px 0 0}.boxed.box-end{margin-bottom:24px;padding-bottom:16px;border-bottom-width:1px;border-radius:0 0 10px 10px}.boxed.box-start.box-end{border-radius:10px}
:not(pre)>code{padding:.1em .35em;border-radius:4px;background:rgba(128,128,128,.13);font-family:Menlo,Consolas,monospace;font-size:.86em}
.translation:lang(zh) em,.translation:lang(ja) em,.translation:lang(ko) em{font-style:normal;font-weight:600}`;

const EPUB_STYLE = `body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",serif;line-height:1.65;margin:1em}
h1,h2,h3,h4,h5,h6{line-height:1.3;page-break-after:avoid;break-after:avoid;margin:1.4em 0 .5em}
section{margin:0 0 1em}p{margin:0;overflow-wrap:anywhere}
.translation{background:rgba(128,128,128,0.1);border-left:3px solid rgba(128,128,128,0.35);border-radius:4px;padding:.5em .75em;margin-top:.45em}
.heading .translation{display:inline-block;padding:.2em .6em;margin-top:.3em}.heading .translation h1,.heading .translation h2,.heading .translation h3,.heading .translation h4,.heading .translation h5,.heading .translation h6{margin:0;font-size:.92em}
.list{margin:0 0 .5em;padding-left:.6em}.list .source,.list .translation{display:block}.list .marker{font-weight:600;margin-right:.45em}
.caption p,.reference p{font-size:.9em}.footnote p{font-size:.82em;opacity:.78}
.figure,.table{text-align:center;page-break-inside:avoid;break-inside:avoid;margin:1.2em 0}.figure img,.table img{max-width:100%;height:auto}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:rgba(128,128,128,0.08);padding:.7em .9em;border-radius:6px;font-size:.85em;font-family:monospace}
table{border-collapse:collapse;width:100%;font-size:.88em;margin:.8em 0}th,td{border:1px solid rgba(128,128,128,0.35);padding:.35em .5em;text-align:start;vertical-align:top}
.cell-translation{display:block;margin-top:.25em;padding:.15em .4em;background:rgba(128,128,128,0.1);border-radius:3px;font-size:.9em}
.note{font-size:.82em;opacity:.7}.cover-wrap{text-align:center;margin:1.5em 0}.cover-wrap img{max-width:100%;max-height:85vh;height:auto}
.boxed{margin:0;padding:6px 20px;border:0 solid #cfd9de;border-left-width:1px;border-right-width:1px}.boxed.box-start{margin-top:24px;padding-top:16px;border-top-width:1px;border-radius:10px 10px 0 0}.boxed.box-end{margin-bottom:24px;padding-bottom:16px;border-bottom-width:1px;border-radius:0 0 10px 10px}.boxed.box-start.box-end{border-radius:10px}
:not(pre)>code{padding:.1em .35em;border-radius:4px;background:rgba(128,128,128,.13);font-family:Menlo,Consolas,monospace;font-size:.86em}
.translation:lang(zh) em,.translation:lang(ja) em,.translation:lang(ko) em{font-style:normal;font-weight:600}`;

interface SectionOptions {
  role: FrontMatterRole | undefined;
  target: string | undefined;
  language: string;
  bilingual: boolean;
  sourceOnly: boolean;
  image: string | undefined;
  widthPt: number | undefined;
  /** EPUB chapters are XML, so void elements are closed. */
  xhtml: boolean;
  /** Classes that join the block with its neighbours in one frame. */
  frame: string;
}

/** One block as a page shows it, for the HTML and EPUB exports alike; empty for notes left out of the document. */
function sectionHtml(block: DocumentBlock, { role, target, language, bilingual, sourceOnly, image, widthPt, xhtml, frame }: SectionOptions): string {
  if (role === 'ignored') return '';
  if (role === 'abstract-body') {
    const parts = splitInlineAbstract(block.text, target);
    const headingTr = parts.translatedHeading ?? (target !== undefined && language.toLowerCase().startsWith('zh') ? '摘要' : undefined);
    const headingInner = sourceOnly
      ? `<div class="source"><h2>${escapeHtml(parts.heading)}</h2></div>`
      : `${bilingual || !headingTr ? `<div class="source"><h2>${escapeHtml(parts.heading)}</h2></div>` : ''}${headingTr ? `<div class="translation" dir="auto"><h2>${escapeHtml(headingTr)}</h2></div>` : ''}`;
    const bodyInner = sourceOnly
      ? `<div class="source"><p>${rich(parts.body, xhtml)}</p></div>`
      : `${bilingual || parts.translatedBody === undefined ? `<div class="source"><p>${rich(parts.body, xhtml)}</p></div>` : ''}${parts.translatedBody !== undefined ? `<div class="translation" dir="auto"><p>${rich(parts.translatedBody, xhtml)}</p></div>` : '<p class="note">Untranslated source</p>'}`;
    return `<section class="heading front-abstract">${headingInner}</section>\n<section class="paragraph">${bodyInner}</section>`;
  }
  const sourceText = role === 'keywords' ? formatKeywordsText(block.text) : block.text;
  const translatedText = target !== undefined && role === 'keywords' ? formatKeywordsText(target) : target;
  const plain = (text: string) => blockHtml(block, text, undefined, undefined, xhtml);
  let inner: string;
  if (!isBlockTranslatable(block, role)) inner = blockHtml(block, sourceText, image, widthPt, xhtml);
  else if (sourceOnly) inner = `<div class="source">${plain(sourceText)}</div>`;
  else if (block.type === 'table' && translatedText !== undefined) inner = bilingual ? tableHtml(sourceText, translatedText, xhtml) : tableHtml(translatedText, undefined, xhtml);
  else if (bilingual && translatedText?.trim() === sourceText.trim()) inner = `<div class="source">${plain(sourceText)}</div>`;
  else inner = `${bilingual || translatedText === undefined ? `<div class="source">${plain(sourceText)}</div>` : ''}${translatedText !== undefined ? `<div class="translation" dir="auto">${plain(translatedText)}</div>` : '<p class="note">Untranslated source</p>'}`;
  if (block.type === 'list') inner = `<span class="marker">${escapeHtml(block.marker ?? '•')}</span><div>${inner}</div>`;
  const indent = block.type === 'list' && (block.level ?? 1) > 1 ? ` style="margin-left:${(Math.min(6, block.level!) - 1) * 1.75}em"` : '';
  return `<section class="${block.type}${role ? ` front-${role}` : ''}${frame ? ` ${frame}` : ''}"${indent}>${inner}</section>`;
}

/** The blocks to export with their front-matter roles, which are told from the whole document even for one chapter. */
function selectBlocks({ document }: DocumentRecord, chapterId?: string): Array<{ block: DocumentBlock; role: FrontMatterRole | undefined }> {
  const roles = frontMatterRoles(document.blocks);
  const chapter = chapterId ? document.chapters?.find(item => item.id === chapterId) : undefined;
  return document.blocks.map((block, index) => ({ block, role: roles.get(index) })).slice(chapter?.startBlock ?? 0, chapter?.endBlock);
}

export function exportDocument(
  record: DocumentRecord,
  language: string,
  format: string,
  mode: string,
  images: ReadonlyMap<string, string> = new Map(),
  assetWidthsPt: ReadonlyMap<string, number> = new Map(),
  options: { chapterId?: string } = {},
) {
  const translation = record.translations[language];
  const sourceOnly = mode === 'source';
  const bilingual = mode !== 'translated' && !sourceOnly;
  const blocks = selectBlocks(record, options.chapterId);
  const title = record.document.metadata?.title || record.document.name;
  if (format === 'md') {
    return `# ${title}\n\n` + blocks.map(({ block, role }) => {
      const image = block.asset ? images.get(block.asset) : undefined;
      const render = (source: string) => {
        const text = block.type === 'code' || block.type === 'formula' ? source : displayTaggedMath(source);
        return block.type === 'heading' ? `${'#'.repeat(block.level || 2)} ${text}`
        : block.type === 'code' ? `\`\`\`\n${text}\n\`\`\`` : block.type === 'formula' ? (text.trim() ? `$$\n${repairLatex(text)}\n$$` : image ? `![](${image})` : '')
        : block.type === 'figure' ? (image ? `![](${image})` : '')
        : block.type === 'table' ? (image ? `![](${image})` : text)
        : block.type === 'list' ? markdownItem(block, text) : text;
      };
      if (role === 'ignored') return '';
      if (sourceOnly || !isBlockTranslatable(block, role)) return render(block.text);
      const target = translation?.units[block.id];
      return bilingual ? `${render(block.text)}${target ? `\n\n${render(target)}` : '\n\n[Untranslated source]'}` : target !== undefined ? render(target) : `${render(block.text)}\n\n[Untranslated source]`;
    }).filter(Boolean).join('\n\n');
  }
  const htmlLang = sourceOnly ? 'und' : escapeHtml(language);
  const modeLabel = sourceOnly ? 'Source' : bilingual ? 'Bilingual' : 'Translated';
  const selected = blocks.map(({ block }) => block);
  const sections = blocks.map(({ block, role }, index) => sectionHtml(block, {
    frame: frameClasses(selected, index),
    role, target: translation?.units[block.id], language, bilingual, sourceOnly,
    image: block.asset ? images.get(block.asset) : undefined, widthPt: block.widthPt ?? (block.asset ? assetWidthsPt.get(block.asset) : undefined), xhtml: false,
  })).filter(Boolean).join('\n');
  return `<!doctype html><html lang="${htmlLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${blocks.some(({ role }) => role) ? '' : `<p class="note">Open Immersive Translator${sourceOnly ? '' : ` · ${escapeHtml(language)}`} · ${modeLabel}</p>`}${sections}</body></html>`;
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
  const sourceOnly = mode === 'source', bilingual = mode !== 'translated' && !sourceOnly;
  const roles = frontMatterRoles(document.blocks);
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
    const sections = slice.map((block, offset) => {
      let imageHref: string | undefined;
      if (block.asset && usesAssetImage(block) && rawImages.has(block.asset)) {
        usedAssets.add(block.asset);
        imageHref = `images/${block.asset}`;
      }
      return sectionHtml(block, { frame: frameClasses(record.document.blocks, chapter.startBlock + offset), role: roles.get(chapter.startBlock + offset), target: translation?.units[block.id], language, bilingual, sourceOnly, image: imageHref, widthPt: undefined, xhtml: true });
    });
    const body = sections.filter(Boolean).join('\n');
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
