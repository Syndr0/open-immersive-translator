import { useEffect, useId, useRef, useState } from 'react';
import { Settings } from 'lucide-react';
import { useI18n } from './i18n';
import { ThemeGlyph, useTheme } from './theme';

export const LANGUAGES = [
  ['zh-Hans', '简体中文'], ['zh-Hant', '繁體中文'], ['en', 'English'], ['ja', '日本語'],
  ['ko', '한국어'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'],
  ['pt', 'Português'], ['it', 'Italiano'], ['ar', 'العربية'], ['hi', 'हिन्दी'],
] as const;

/**
 * The sidebar's settings: the language documents are translated into, the interface
 * language and day or night. A small panel above the button; a click outside or Escape
 * closes it, and it stays open while its controls change.
 */
export function SettingsMenu({ target, targetLocked, onTarget, onServiceSettings }: {
  target: string; targetLocked: boolean; onTarget: (language: string) => void; onServiceSettings: () => void;
}) {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggle: toggleTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } };
    globalThis.document.addEventListener('pointerdown', outside);
    globalThis.document.addEventListener('keydown', key);
    root.current?.querySelector<HTMLElement>('.settings-popover select, .settings-popover button')?.focus();
    return () => { globalThis.document.removeEventListener('pointerdown', outside); globalThis.document.removeEventListener('keydown', key); };
  }, [open]);

  return <div ref={root} className="menu-anchor settings-menu">
    <button ref={trigger} type="button" className={`icon-button settings-button ${open ? 'selected' : ''}`} aria-label={t('settings')} title={t('settings')}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}><Settings size={20} /></button>
    {open && <div id={id} className="menu settings-popover" role="dialog" aria-label={t('settings')}>
      <label className="settings-row">
        <span>{t('targetLanguage')}</span>
        <select value={target} disabled={targetLocked} onChange={(event) => onTarget(event.target.value)}>
          {!LANGUAGES.some(([code]) => code === target) && <option value={target}>{target}</option>}
          {LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>
      </label>
      <div className="settings-row">
        <span>{t('interfaceLanguage')}</span>
        <button type="button" role="switch" className="switch" data-testid="ui-language" aria-checked={locale === 'zh'} aria-label={t('chineseInterface')} title={t('switchLanguage')} onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}><span className={`switch-knob ${locale === 'zh' ? '' : 'end'}`} lang={locale === 'zh' ? 'zh-CN' : 'en'}>{locale === 'zh' ? '中' : 'EN'}</span></button>
      </div>
      <div className="settings-row">
        <span>{t('darkMode')}</span>
        <button type="button" role="switch" className="switch" aria-checked={theme === 'dark'} aria-label={t('darkMode')} title={t(theme === 'dark' ? 'toLightMode' : 'toDarkMode')} onClick={toggleTheme}><span className={`switch-knob ${theme === 'dark' ? '' : 'end'}`}><ThemeGlyph dark={theme === 'dark'} /></span></button>
      </div>
      <div className="menu-separator" role="separator" />
      <button type="button" className="menu-item" onClick={() => { setOpen(false); onServiceSettings(); }}>
        <span className="menu-label"><span>{t('translationSettings')}</span></span>
      </button>
    </div>}
  </div>;
}
