import { Fragment, useMemo, type ReactNode } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { repairLatex, splitRich } from '@oit/core/document';

// KaTeX escapes its input and runs without `trust`, so its markup is safe to mount.
// Rendering is the slow part of a paper, and the same formulas come back on every
// poll, edit and mode switch, so recent output is kept (oldest entry dropped first).
const CACHE_SIZE = 2000;
const cache = new Map<string, string>();
export function render(latex: string, displayMode: boolean): string {
  const key = (displayMode ? 'D' : 'I') + latex;
  const hit = cache.get(key);
  if (hit !== undefined) { cache.delete(key); cache.set(key, hit); return hit; }
  const html = katex.renderToString(repairLatex(latex), { displayMode, throwOnError: false, output: 'htmlAndMathml' });
  cache.set(key, html);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return html;
}

/** Prose with `$…$` / `$$…$$` formulas rendered in place, and its Markdown bold and italic shown. */
export function RichText({ text }: { text: string }) {
  const parts = useMemo(() => splitRich(text).map(part => part.kind === 'text' ? part : { ...part, html: render(part.value, part.display) }), [text]);
  const only = parts[0];
  if (parts.length === 1 && only!.kind === 'text' && !only!.strong && !only!.em && !only!.code && !only!.href) return <>{only!.value}</>;
  return <>{parts.map((part, index) => {
    let node: ReactNode = 'html' in part
      ? <span className={part.display ? 'math-display' : 'math-inline'} dangerouslySetInnerHTML={{ __html: part.html }} />
      : part.href ? <a href={part.href} target="_blank" rel="noopener noreferrer">{part.value}</a> : part.code ? <code dir="ltr">{part.value}</code> : part.value;
    if (part.em) node = <em>{node}</em>;
    if (part.strong) node = <strong>{node}</strong>;
    return <Fragment key={index}>{node}</Fragment>;
  })}</>;
}

export function MathBlock({ latex }: { latex: string }) {
  const html = useMemo(() => render(latex, true), [latex]);
  return <div className="math-display" dangerouslySetInnerHTML={{ __html: html }} />;
}
