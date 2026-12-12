import { useLayoutEffect, useRef } from 'react';

/**
 * A row of mutually exclusive buttons whose dark selection slides to the chosen one, the way
 * the switches' knobs slide. The selection is measured from the chosen button, so it follows
 * labels of any length and language.
 */
export function Segmented<T extends string>({ label, value, options, onChange, className = '' }: {
  label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (value: T) => void; className?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = group.current;
    if (!element) return;
    const place = () => {
      const selected = element.querySelector<HTMLElement>('button[aria-pressed="true"]');
      if (!selected) return;
      element.style.setProperty('--indicator-left', `${selected.offsetLeft}px`);
      element.style.setProperty('--indicator-width', `${selected.offsetWidth}px`);
      // Only moves after the first placement are animated.
      if (!('ready' in element.dataset)) requestAnimationFrame(() => { element.dataset.ready = ''; });
    };
    place();
    const observer = new ResizeObserver(place);
    for (const button of element.querySelectorAll('button')) observer.observe(button);
    return () => observer.disconnect();
  }, [value, options]);

  return <div ref={group} className={className ? `segmented-control ${className}` : 'segmented-control'} role="group" aria-label={label}>
    <span className="segment-indicator" aria-hidden="true" />
    {options.map(([option, text]) => <button key={option} type="button" className={value === option ? 'selected' : ''} aria-pressed={value === option} onClick={() => onChange(option)}>{text}</button>)}
  </div>;
}
