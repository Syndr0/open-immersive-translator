import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A button that opens a small menu beside it. A click outside, Escape or choosing an
 * item closes it; Escape returns focus to the button.
 */
export function Menu({ className = '', buttonClassName = 'icon-button', label, title, disabled, onOpen, button, children }: {
  className?: string; buttonClassName?: string; label: string; title?: string; disabled?: boolean; onOpen?: () => void;
  button: (open: boolean) => ReactNode; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } };
    globalThis.document.addEventListener('pointerdown', outside);
    globalThis.document.addEventListener('keydown', key);
    root.current?.querySelector<HTMLElement>('[role="menu"] button:not(:disabled)')?.focus();
    return () => { globalThis.document.removeEventListener('pointerdown', outside); globalThis.document.removeEventListener('keydown', key); };
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  return <div ref={root} className={`menu-anchor ${className}`}>
    <button ref={trigger} type="button" className={`${buttonClassName} ${open ? 'selected' : ''}`} aria-label={label} title={title} aria-haspopup="menu" aria-expanded={open} disabled={disabled}
      onClick={() => { if (!open) onOpen?.(); setOpen(!open); }}>{button(open)}</button>
    {open && <div className="menu" role="menu" aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')];
        const at = items.indexOf(globalThis.document.activeElement as HTMLElement);
        items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }}>{children(() => setOpen(false))}</div>}
  </div>;
}
