import katex from 'katex';
import { displayTaggedMath, formatKeywordsText, frontMatterRoles, isBlockTranslatable, repairLatex, parseTable, splitInlineAbstract, splitRich, type DocumentBlock } from '@oit/core';
import type { DocumentRecord } from './store.ts';

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

/** Exports are standalone files, so formulas become MathML that browsers render without fonts. */
const math = (latex: string, displayMode: boolean) => katex.renderToString(repairLatex(latex), { displayMode, throwOnError: false, output: 'mathml' });
const rich = (text: string) => splitRich(text).map(part => {
  let html = part.kind === 'text' ? escapeHtml(part.value).replace(/\n/g, '<br>') : math(part.value, part.display);
  if (part.href) html = `<a href="${escapeHtml(part.href)}">${html}</a>`;
  if (part.em) html = `<em>${html}</em>`;
  if (part.strong) html = `<strong>${html}</strong>`;
  return html;
}).join('');

function tableHtml(text: string, translation?: string) {
  const rows = parseTable(text), other = translation === undefined ? undefined : parseTable(translation);
  const cell = (value: string, r: number, c: number) => {
    const translated = other?.[r]?.[c];
    return `${rich(value)}${translated && translated !== value ? `<span class="cell-translation">${rich(translated)}</span>` : ''}`;
  };
  return `<table>${rows.map((row, r) => `<tr>${row.map((value, c) => `<${r ? 'td' : 'th'}>${cell(value, r, c)}</${r ? 'td' : 'th'}>`).join('')}</tr>`).join('')}</table>`;
}

function imageHtml(src: string, widthPt?: number) {
  const valid = typeof widthPt === 'number' && Number.isFinite(widthPt) && widthPt > 0 ? Math.round(widthPt * 10) / 10 : undefined;
  return `<img src="${src}" alt=""${valid ? ` style="--asset-width:${valid}pt"` : ''}>`;
}

function blockHtml(block: DocumentBlock, text: string, image?: string, widthPt?: number) {
  if (block.type === 'code') return `<pre><code>${escapeHtml(text)}</code></pre>`;
  if (block.type === 'formula') return text.trim() ? math(text, true) : image ? imageHtml(image, widthPt) : '';
  if (block.type === 'figure') return image ? imageHtml(image, widthPt) : '';
  if (block.type === 'table') return image ? imageHtml(image, widthPt) : tableHtml(text);
  if (block.type === 'heading') { const level = Math.max(1, Math.min(6, block.level || 2)); return `<h${level}>${rich(text)}</h${level}>`; }
  return `<p>${rich(text)}</p>`;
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
.list{display:flex;gap:10px;padding-left:8px}.list>.marker{min-width:1.4em;text-align:right}.list>div{flex:1;min-width:0}
.caption p,.reference p{font-size:14px;line-height:1.55}.footnote p{font-size:12.5px;color:#536471;line-height:1.5}
.figure,.table,.formula{text-align:center;break-inside:avoid}
.figure img,.formula img{width:auto;max-width:min(100%,calc(var(--asset-width,100%) * var(--asset-scale)));height:auto}
.table img{width:auto;max-width:min(100%,calc(var(--asset-width,100%) * var(--asset-scale) + 30px));height:auto;padding:10px 14px;border:1px solid #e5e7eb;border-radius:10px;background:#fff;box-sizing:border-box}
math[display=block]{margin:8px 0;overflow-x:auto}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f7f9f9;border:1px solid #e5e7eb;padding:14px;border-radius:10px;font-family:Menlo,Consolas,monospace;font-size:13px;break-inside:avoid}
table{border-collapse:collapse;width:100%;break-inside:avoid;font-size:14px}th,td{border:1px solid #cfd9de;padding:6px 8px;text-align:start;vertical-align:top;overflow-wrap:anywhere}thead{display:table-header-group}
.cell-translation{font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;display:block;margin-top:3px;padding:1px 6px;border-radius:5px;background:#f3f4f6;font-size:13px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.note{font-family:"PingFang SC",-apple-system,sans-serif;font-size:13px;color:#536471}@page{size:A4;margin:16mm 17mm}@media print{body{--asset-scale:1;max-width:none;margin:0;padding:0;font-size:9.8pt;line-height:1.56}.note{display:none}.translation{font-size:9.2pt;padding:2.2mm 3.5mm;border-radius:2mm}.figure img,.formula img{max-height:225mm}.table img{max-width:min(100%,calc(var(--asset-width,100%) * var(--asset-scale) + 7mm));max-height:225mm;padding:2mm 3mm;border:.5pt solid #e5e7eb;border-radius:1.5mm}a{color:inherit}}`;

export function exportDocument(record: DocumentRecord, language: string, format: string, mode: string, images: ReadonlyMap<string, string> = new Map(), assetWidthsPt: ReadonlyMap<string, number> = new Map()) {
  const translation = record.translations[language];
  const sourceOnly = mode === 'source';
  const bilingual = mode !== 'translated' && !sourceOnly;
  const frontMatter = frontMatterRoles(record.document.blocks);
  if (format === 'md') {
    return `# ${record.document.name}\n\n` + record.document.blocks.map((block, index) => {
      const image = block.asset ? images.get(block.asset) : undefined;
      const render = (source: string) => {
        const text = block.type === 'code' || block.type === 'formula' ? source : displayTaggedMath(source);
        return block.type === 'heading' ? `${'#'.repeat(block.level || 2)} ${text}`
        : block.type === 'code' ? `\`\`\`\n${text}\n\`\`\`` : block.type === 'formula' ? (text.trim() ? `$$\n${repairLatex(text)}\n$$` : image ? `![](${image})` : '')
        : block.type === 'figure' ? (image ? `![](${image})` : '')
        : block.type === 'table' ? (image ? `![](${image})` : text)
        : block.type === 'list' ? `${block.marker ?? '-'} ${text}` : text;
      };
      const role = frontMatter.get(index);
      if (role === 'ignored') return '';
      if (sourceOnly || !isBlockTranslatable(block, role)) return render(block.text);
      const target = translation?.units[block.id];
      return bilingual ? `${render(block.text)}${target ? `\n\n${render(target)}` : '\n\n[Untranslated source]'}` : target !== undefined ? render(target) : `${render(block.text)}\n\n[Untranslated source]`;
    }).filter(Boolean).join('\n\n');
  }
  const htmlLang = sourceOnly ? 'und' : escapeHtml(language);
  const modeLabel = sourceOnly ? 'Source' : bilingual ? 'Bilingual' : 'Translated';
  return `<!doctype html><html lang="${htmlLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(record.document.name)}</title><style>${STYLE}</style></head><body>${frontMatter.size ? '' : `<p class="note">Open Immersive Translator${sourceOnly ? '' : ` · ${escapeHtml(language)}`} · ${modeLabel}</p>`}${record.document.blocks.map((block, index) => {
    const target = translation?.units[block.id];
    const role = frontMatter.get(index);
    if (role === 'ignored') return '';
    if (role === 'abstract-body') {
      const parts = splitInlineAbstract(block.text, target);
      const headingTr = parts.translatedHeading ?? (target !== undefined && language.toLowerCase().startsWith('zh') ? '摘要' : undefined);
      const headingInner = sourceOnly
        ? `<div class="source"><h2>${escapeHtml(parts.heading)}</h2></div>`
        : `${bilingual || !headingTr ? `<div class="source"><h2>${escapeHtml(parts.heading)}</h2></div>` : ''}${headingTr ? `<div class="translation" dir="auto"><h2>${escapeHtml(headingTr)}</h2></div>` : ''}`;
      const bodyInner = sourceOnly
        ? `<div class="source"><p>${rich(parts.body)}</p></div>`
        : `${bilingual || parts.translatedBody === undefined ? `<div class="source"><p>${rich(parts.body)}</p></div>` : ''}${parts.translatedBody !== undefined ? `<div class="translation" dir="auto"><p>${rich(parts.translatedBody)}</p></div>` : '<p class="note">Untranslated source</p>'}`;
      return `<section class="heading front-abstract">${headingInner}</section>\n<section class="paragraph">${bodyInner}</section>`;
    }
    const widthPt = block.widthPt ?? (block.asset ? assetWidthsPt.get(block.asset) : undefined);
    const sourceText = role === 'keywords' ? formatKeywordsText(block.text) : block.text;
    const translatedText = target !== undefined && role === 'keywords' ? formatKeywordsText(target) : target;
    let inner: string;
    if (!isBlockTranslatable(block, role)) inner = blockHtml(block, sourceText, block.asset ? images.get(block.asset) : undefined, widthPt);
    else if (sourceOnly) inner = `<div class="source">${blockHtml(block, sourceText)}</div>`;
    else if (block.type === 'table' && translatedText !== undefined) inner = bilingual ? tableHtml(sourceText, translatedText) : tableHtml(translatedText);
    else if (bilingual && translatedText?.trim() === sourceText.trim()) inner = `<div class="source">${blockHtml(block, sourceText)}</div>`;
    else inner = `${bilingual || translatedText === undefined ? `<div class="source">${blockHtml(block, sourceText)}</div>` : ''}${translatedText !== undefined ? `<div class="translation" dir="auto">${blockHtml(block, translatedText)}</div>` : '<p class="note">Untranslated source</p>'}`;
    if (block.type === 'list') inner = `<span class="marker">${escapeHtml(block.marker ?? '•')}</span><div>${inner}</div>`;
    return `<section class="${block.type}${role ? ` front-${role}` : ''}">${inner}</section>`;
  }).filter(Boolean).join('\n')}</body></html>`;
}
