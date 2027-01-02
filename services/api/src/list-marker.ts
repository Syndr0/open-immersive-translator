/**
 * What opens a list item, for every importer: bullets in any font, dashes, check boxes and numbers.
 *
 * Word sets most bullets in the Symbol and Wingdings fonts, whose characters a PDF or DOCX gives as
 * private-use code points (U+F0B7 for •). No other font can show those, so they become the Unicode
 * character that looks the same.
 */
const SYMBOL_FONT: Record<number, string> = {
  0x2d: '–', 0x6c: '●', 0x6d: '❍', 0x6e: '■', 0x6f: '□', 0x71: '❑', 0x72: '❒', 0x73: '⬧', 0x74: '⧫', 0x75: '◆', 0x76: '❖', 0x77: '⬥',
  0x9e: '·', 0x9f: '•', 0xa7: '▪', 0xa8: '☐', 0xb7: '•', 0xd8: '➢', 0xe0: '→', 0xe8: '➔', 0xf0: '⇨', 0xfb: '✗', 0xfc: '✓', 0xfd: '☒', 0xfe: '☑',
};
/** Characters that are hardly ever anything but a bullet when a line opens with them. */
const BULLETS = '•◦▪▫‣⁃∙●○◯■□▢◆◇◊❖►▶▸▹▷➢➣➤➔➜✓✔✗✘☐☑☒❑❒❍◉⦿⬧⬥⧫\\uF000-\\uF0FF';
/** Dashes and stars are bullets only with a space after them. */
const BULLET = new RegExp(`^(?:([${BULLETS}])\\s*|([\\-–—*·])\\s+)`, 'u');
const BULLET_ONLY = new RegExp(`^[${BULLETS}]$`, 'u');
const ENUMERATED = /^(\(?(?:\d{1,2}|[a-z]|[ivx]{1,4})[.)])\s+/;

/** The bullet as any font shows it. */
export function bulletGlyph(marker: string): string {
  const code = marker.codePointAt(0) ?? 0;
  return code >= 0xf000 && code <= 0xf0ff ? SYMBOL_FONT[code - 0xf000] ?? '•' : marker;
}

/** Whether a character is a bullet wherever it opens a line, unlike a dash or a star. */
export const isBullet = (character: string) => BULLET_ONLY.test(character);

export interface ListItem { marker: string; text: string }

/** Splits `• text` into its bullet and text. */
export function bulletItem(text: string): ListItem | undefined {
  const match = BULLET.exec(text);
  return match ? { marker: bulletGlyph(match[1] ?? match[2]!), text: text.slice(match[0].length) } : undefined;
}

/** Splits `• text`, `1. text` or `(a) text` into its marker and text. */
export function listItem(text: string): ListItem | undefined {
  const number = ENUMERATED.exec(text);
  return bulletItem(text) ?? (number ? { marker: number[1]!, text: text.slice(number[0].length) } : undefined);
}

/**
 * How deep each item of a list is nested, from 1, told by where it starts on the line. `tolerance`
 * is how far items of one level may differ, in the unit of the positions given.
 */
export class ListDepth {
  private starts: number[] = [];
  private end = -Infinity;
  constructor(private readonly tolerance: number) {}
  /** The list has ended: the next item starts one of its own. */
  reset() { this.starts = []; }
  /** The level of an item that starts at `start` and ends at `end`. */
  next(start: number, end = start): number {
    // An item beside the last one is in another column, where positions start over.
    if (this.starts.length && (start >= this.end || end <= this.starts[0]!)) this.starts = [];
    while (this.starts.length && start < this.starts.at(-1)! - this.tolerance) this.starts.pop();
    if (!this.starts.length || start > this.starts.at(-1)! + this.tolerance) this.starts.push(start);
    this.end = Math.max(end, start);
    return this.starts.length;
  }
}
