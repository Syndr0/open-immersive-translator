/** Only computed presentation values are copied; source attributes and IDs stay local. */
const TYPOGRAPHY = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
  'line-height', 'letter-spacing', 'word-spacing', 'color', 'text-align',
  'text-transform', 'text-decoration-line', 'text-decoration-style',
  'text-decoration-color', 'white-space',
] as const;
const INLINE_TAGS = new Set(['A', 'SPAN', 'EM', 'STRONG', 'B', 'I', 'SMALL', 'LABEL']);
const APPEND_TAGS = new Set(['TD', 'TH', 'LI', 'DD', 'DT', 'BODY']);
const INLINE_DISPLAYS = new Set(['inline', 'inline-block', 'inline-flex', 'inline-grid']);
/** Inline sources longer than this get their translation on its own line, not run on after them. */
const INLINE_LIMIT = 80;
/** Short items in a horizontal flex list (such as nav bars) stay inline on one row. */
const NAV_INLINE_LIMIT = 40;

type ParentFlow =
  | { kind: 'block' }
  | { kind: 'vertical-flex'; rowGap: number }
  | { kind: 'horizontal-flex'; columnGap: number; wraps: boolean; distributed: boolean; spaceBetween: boolean }
  | { kind: 'vertical-grid'; rowGap: number }
  | { kind: 'multi-grid' }
  | { kind: 'other' };

function computed(element: Element): CSSStyleDeclaration | undefined {
  return element.ownerDocument.defaultView?.getComputedStyle(element);
}

function pxValue(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed === '0') return 0;
  if (!/^-?\d+(?:\.\d+)?px$/.test(trimmed)) return undefined;
  const parsed = parseFloat(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatPx(value: number): string {
  return `${Math.round(value * 100) / 100}px`;
}

function hasVisibleBackground(style: CSSStyleDeclaration): boolean {
  const background = style.backgroundColor;
  return !!background && background !== 'transparent' && !/^rgba?\([^)]*[,/]\s*0(?:\.0+)?\s*\)$/.test(background);
}

/**
 * Walk the flattened tree to find the element that actually formats `host`,
 * stepping through Shadow DOM `<slot>` projection and `display: contents` wrappers.
 */
function layoutParent(host: Element): Element | null {
  let current: Element | null = host;
  while (current) {
    const next: Element | null = current.assignedSlot ?? current.parentElement;
    if (!next) return null;
    if (next.tagName === 'SLOT' || computed(next)?.display === 'contents') {
      current = next;
      continue;
    }
    return next;
  }
  return null;
}

function parentFlow(host: Element, parent: Element | null): ParentFlow {
  const style = parent ? computed(parent) : undefined;
  if (!style) return { kind: 'block' };
  const display = style.display;
  if (display === 'flex' || display === 'inline-flex') {
    const direction = style.flexDirection || 'row';
    if (direction === 'column') return { kind: 'vertical-flex', rowGap: Math.max(0, pxValue(style.rowGap) ?? 0) };
    if (direction === 'row') {
      const justify = style.justifyContent || '';
      const spaceBetween = /\bspace-between\b/.test(justify);
      const distributed = spaceBetween || /\bspace-(?:around|evenly)\b/.test(justify);
      const wraps = style.flexWrap === 'wrap' || style.flexWrap === 'wrap-reverse';
      return { kind: 'horizontal-flex', columnGap: Math.max(0, pxValue(style.columnGap) ?? 0), wraps, distributed, spaceBetween };
    }
    return { kind: 'other' };
  }
  if (display === 'grid' || display === 'inline-grid') {
    if ((style.gridAutoFlow || '').includes('column')) return { kind: 'multi-grid' };
    const cols = (style.gridTemplateColumns || '').trim();
    const tracks = !cols || cols === 'none' ? 1 : /repeat\s*\(/i.test(cols) ? 2 : cols.replace(/\([^)]*\)/g, 'x').trim().split(/\s+/).length;
    if (tracks === 1) return { kind: 'vertical-grid', rowGap: Math.max(0, pxValue(style.rowGap) ?? 0) };
    return { kind: 'multi-grid' };
  }
  return { kind: 'block' };
}

function pairingGap(host: Element, style: CSSStyleDeclaration | undefined, existingGap: number, parent?: Element | null): number {
  const fontSize = pxValue(style?.fontSize) ?? 16;
  const isHeading = /^H[1-6]$/.test(host.tagName) || /^H[1-6]$/.test(parent?.tagName ?? '');
  // Keep each source/translation pair visually tighter than the surrounding block rhythm.
  const base = isHeading
    ? clamp(Math.round(fontSize * 0.16), 3, 7)
    : clamp(Math.round(fontSize * 0.36), 4, 10);
  if (existingGap > 0) {
    const ratioCap = Math.max(2, Math.floor(existingGap * (isHeading ? 0.5 : 0.45)));
    return Math.min(base, ratioCap);
  }
  return base;
}

function siblingBlockMarginTop(host: Element, style: CSSStyleDeclaration, flow: ParentFlow, hasBackground: boolean, parent: Element | null): string {
  if (style.writingMode && style.writingMode !== 'horizontal-tb') return style.marginTop;
  if (style.position === 'absolute' || style.position === 'fixed' || (style.float && style.float !== 'none')) return style.marginTop;
  if (flow.kind === 'horizontal-flex' || flow.kind === 'multi-grid' || flow.kind === 'other') return style.marginTop;
  const hostMarginBottom = style.marginBottom ? pxValue(style.marginBottom) : 0;
  if (hostMarginBottom === undefined) return formatPx(pairingGap(host, style, 0, parent));
  if (hostMarginBottom < 0) return '0px';
  const rowGap = flow.kind === 'vertical-flex' || flow.kind === 'vertical-grid' ? flow.rowGap : 0;
  const existingGap = hostMarginBottom + rowGap;
  if (existingGap === 0) {
    if (hasBackground) return '0px';
    if ((pxValue(style.paddingBottom) ?? 0) > 0 && (pxValue(style.borderBottomWidth) ?? 0) === 0) return '0px';
  }
  const gap = pairingGap(host, style, existingGap, parent);
  if (flow.kind === 'block') return formatPx(hostMarginBottom > gap ? gap - hostMarginBottom : gap);
  return formatPx(gap - existingGap);
}

/** Also used for inline templates whose original ancestor selectors no longer match. */
export function copyTypography(source: Element, target: HTMLElement | SVGElement): void {
  const style = computed(source);
  if (!style) return;
  for (const property of TYPOGRAPHY) {
    const value = style.getPropertyValue(property);
    if (value) target.style.setProperty(property, value);
  }
}

export function presentationFingerprint(source: Element): string[] {
  const style = computed(source);
  // Layout geometry/margins may change when an owned sibling is inserted.
  return style ? [...TYPOGRAPHY, 'display'].map(property => style.getPropertyValue(property)) : [];
}

export interface TranslationPresentation {
  element: HTMLElement;
  placement: 'append' | 'after';
}

export interface PresentationOptions {
  /** True when the translation will be inserted inside the host (e.g. after inline text before nested blocks). */
  inside?: boolean;
}

/** Capture before insertion so a new sibling cannot change the style being sampled. */
export function createTranslationPresentation(host: Element, textLength = 0, options: PresentationOptions = {}): TranslationPresentation {
  const style = computed(host);
  const display = style?.display ?? '';
  // These containers need the translation in their existing table/list context.
  const placement: 'append' | 'after' = APPEND_TAGS.has(host.tagName) ? 'append' : 'after';
  const inside = placement === 'append' || options.inside === true;
  const parent = layoutParent(host);
  const flow = parentFlow(host, parent);
  const hostIsHorizontalFlex = (display === 'flex' || display === 'inline-flex') && !(style?.flexDirection || 'row').startsWith('column');
  const blockifiedInlineTag = flow.kind === 'horizontal-flex' && INLINE_TAGS.has(host.tagName);
  const horizontalNavItem = placement === 'append' && !options.inside && host.tagName === 'LI'
    && textLength <= NAV_INLINE_LIMIT && (flow.kind === 'horizontal-flex' || hostIsHorizontalFlex);
  const inline = textLength <= INLINE_LIMIT && (
    INLINE_DISPLAYS.has(display)
    || (!display && INLINE_TAGS.has(host.tagName))
    || blockifiedInlineTag
    || horizontalNavItem
  );
  const element = host.ownerDocument.createElement(inline ? 'span' : 'div');
  element.setAttribute('data-oit-layout', inline ? 'inline' : 'block');
  // Keep sibling translations inside the same Shadow DOM named slot as their source (e.g. Reddit shreddit-post titles).
  const slot = !inside ? host.getAttribute('slot') : null;
  if (slot) element.setAttribute('slot', slot);
  if (/^H[1-6]$/.test(host.tagName)) {
    element.setAttribute('role', 'heading');
    element.setAttribute('aria-level', host.tagName.slice(1));
  }
  copyTypography(host, element);
  element.style.display = inline ? 'inline' : 'block';
  if (inline) {
    if (style && !inside) {
      const rtl = style.direction === 'rtl';
      const startProp = rtl ? 'margin-right' : 'margin-left';
      const endProp = rtl ? 'margin-left' : 'margin-right';
      const firstOfSplitBar = flow.kind === 'horizontal-flex' && flow.spaceBetween && parent === host.parentElement
        && host.parentElement?.children.length === 2 && host.parentElement.firstElementChild === host;
      const endMargin = Math.max(0, pxValue(style.getPropertyValue(endProp)) ?? 0);
      const flexGap = flow.kind === 'horizontal-flex' && !flow.wraps && (!flow.distributed || firstOfSplitBar) ? flow.columnGap : 0;
      const pullEndMargin = endMargin > 0 && (flow.kind === 'horizontal-flex' ? !flow.wraps : textLength <= NAV_INLINE_LIMIT);
      if (firstOfSplitBar) element.style.setProperty(endProp, 'auto');
      else if (endMargin > 0) element.style.setProperty(endProp, style.getPropertyValue(endProp));
      const existingInlineGap = (pullEndMargin ? endMargin : 0) + flexGap;
      if (existingInlineGap > 0) element.style.setProperty(startProp, `calc(.35em - ${formatPx(existingInlineGap)})`);
    }
    return { element, placement };
  }
  if (inside) {
    element.style.marginTop = hostIsHorizontalFlex ? '0px' : formatPx(pairingGap(host, style, 0, parent));
    element.style.marginBottom = '0px';
    element.style.marginLeft = '0px';
    element.style.marginRight = '0px';
    return { element, placement };
  }
  if (style) {
    const hasBg = hasVisibleBackground(style);
    // A source-owned dark surface must not leave light text on a light page.
    if (hasBg) element.style.backgroundColor = style.backgroundColor;
    const marginTop = siblingBlockMarginTop(host, style, flow, hasBg, parent);
    if (marginTop) element.style.marginTop = marginTop;
    const hostMarginBottom = style.marginBottom ? pxValue(style.marginBottom) : 0;
    const padBottom = pxValue(style.paddingBottom) ?? 0;
    const borderBottom = pxValue(style.borderBottomWidth) ?? 0;
    if (hostMarginBottom === 0 && !hasBg && padBottom > 0 && borderBottom === 0) {
      element.style.marginBottom = style.paddingBottom;
    } else if (style.marginBottom) {
      element.style.marginBottom = style.marginBottom;
    }
    const padLeft = pxValue(style.paddingLeft) ?? 0;
    const padRight = pxValue(style.paddingRight) ?? 0;
    const borderLeft = pxValue(style.borderLeftWidth) ?? 0;
    const borderRight = pxValue(style.borderRightWidth) ?? 0;
    if (hasBg) {
      if (style.marginLeft) element.style.marginLeft = style.marginLeft;
      if (style.marginRight) element.style.marginRight = style.marginRight;
      if (padLeft > 0) element.style.paddingLeft = style.paddingLeft;
      if (padRight > 0) element.style.paddingRight = style.paddingRight;
      if (hostMarginBottom === 0 && padBottom > 0) element.style.paddingBottom = style.paddingBottom;
    } else {
      const marginLeft = style.marginLeft ? pxValue(style.marginLeft) : 0;
      const marginRight = style.marginRight ? pxValue(style.marginRight) : 0;
      if (marginLeft !== undefined && (padLeft > 0 || borderLeft > 0)) {
        element.style.marginLeft = formatPx(marginLeft + padLeft + borderLeft);
      } else if (style.marginLeft) {
        element.style.marginLeft = style.marginLeft;
      }
      if (marginRight !== undefined && (padRight > 0 || borderRight > 0)) {
        element.style.marginRight = formatPx(marginRight + padRight + borderRight);
      } else if (style.marginRight) {
        element.style.marginRight = style.marginRight;
      }
    }
  }
  return { element, placement };
}

/**
 * After inserting a block sibling after a former `:last-child`, rules like
 * `p:last-child { margin-bottom: 0 }` stop matching `host`. Recompute only the
 * pairing `margin-top` against `host`'s live `margin-bottom`, preserving the
 * originally captured `margin-bottom` below the pair.
 */
export function syncSiblingSpacing(host: Element, element: HTMLElement): void {
  if (element.getAttribute('data-oit-layout') !== 'block') return;
  const style = computed(host);
  if (!style) return;
  const parent = layoutParent(host);
  const marginTop = siblingBlockMarginTop(host, style, parentFlow(host, parent), hasVisibleBackground(style), parent);
  if (marginTop) element.style.marginTop = marginTop;
}
