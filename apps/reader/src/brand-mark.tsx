/**
 * The product mark: Lucide's "languages" glyph (文 and A, ISC licence), drawn a little smaller,
 * with a rounded corner bracket in each of its two empty corners. Keep in step with
 * public/favicon.svg and the extension's src/brand.ts.
 */
export function BrandMark({ size = 24 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6.4 8.8l4.8 4.8" /><path d="M5.6 13.6l4.8-4.8 1.6-2.4" /><path d="M4 6.4h9.6" /><path d="M8 4h.8" />
    <path d="m20 20-4-8-4 8" /><path d="M13.6 16.8h4.8" />
    <path d="M15.5 2.5H19a2.5 2.5 0 0 1 2.5 2.5v3.5" /><path d="M2.5 15.5V19a2.5 2.5 0 0 0 2.5 2.5h3.5" />
  </svg>;
}
