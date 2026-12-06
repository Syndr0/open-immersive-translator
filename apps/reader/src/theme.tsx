import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';
/** Also read by public/theme.js, which applies a saved choice before the page first paints. */
const KEY = 'oit.theme.v1';
const DARK = '(prefers-color-scheme: dark)';
const saved = (): Theme | null => {
  try { const value = localStorage.getItem(KEY); return value === 'light' || value === 'dark' ? value : null; }
  catch { return null; }
};
const systemTheme = (): Theme => window.matchMedia(DARK).matches ? 'dark' : 'light';

/** Light or dark: the system's until the reader picks one, then the reader's choice. */
export function useTheme() {
  const [choice, setChoice] = useState<Theme | null>(saved);
  const [system, setSystem] = useState<Theme>(systemTheme);
  useEffect(() => {
    const query = window.matchMedia(DARK);
    const update = () => setSystem(query.matches ? 'dark' : 'light');
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    if (choice) root.dataset.theme = choice; else delete root.dataset.theme;
    // The browser's own toolbar colour follows the page.
    for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
      meta.content = (choice ?? (meta.media.includes('dark') ? 'dark' : 'light')) === 'dark' ? '#000000' : '#ffffff';
    }
  }, [choice]);
  const theme = choice ?? system;
  const toggle = useCallback(() => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    // Colours ease into the new theme alongside the switch's knob.
    const root = document.documentElement;
    root.classList.add('theme-changing');
    root.dataset.theme = next;
    window.setTimeout(() => root.classList.remove('theme-changing'), 400);
    setChoice(next);
    try { localStorage.setItem(KEY, next); } catch { /* Applies until the page reloads. */ }
  }, [theme]);
  return { theme, toggle };
}

/** The knob of the light and dark switch: a sun by day, a crescent moon by night. */
export function ThemeGlyph({ dark, size = 16 }: { dark: boolean; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    {dark
      ? <path fill="currentColor" d="M10.81 4.09A8 8 0 1 0 19.91 13.19A6.5 6.5 0 0 1 10.81 4.09Z" />
      : <g stroke="currentColor" strokeWidth={2} strokeLinecap="round">
        <circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none" />
        <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8" />
      </g>}
  </svg>;
}
