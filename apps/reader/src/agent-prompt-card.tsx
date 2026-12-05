import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { ReadingDocument } from './api';
import { useI18n } from './i18n';
import { buildAgentPrompt, type AgentPromptKind } from './agent-prompts';

export function AgentPromptCard({ kind, document, targetLanguage }: {
  kind: AgentPromptKind; document?: ReadingDocument | null; targetLanguage?: string;
}) {
  const { locale, t } = useI18n();
  const prompt = buildAgentPrompt({ kind, locale, documentId: document?.id, documentName: document?.name, targetLanguage });
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'fallback'>('idle');
  const [previewOpen, setPreviewOpen] = useState(false);
  const promptField = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { setCopyState('idle'); }, [prompt]);
  useEffect(() => {
    if (copyState !== 'fallback' || !previewOpen) return;
    const frame = requestAnimationFrame(() => {
      promptField.current?.focus();
      promptField.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [copyState, previewOpen]);

  async function copyPrompt() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(prompt);
      setCopyState('copied');
    } catch {
      setPreviewOpen(true);
      setCopyState('fallback');
    }
  }

  return <section className="agent-assist" data-agent-prompt={kind}>
    {kind !== 'document' && <h3>{t('letAgentSetup')}</h3>}
    <button className="button primary agent-copy-button" onClick={() => void copyPrompt()}>{copyState === 'copied' ? <Check size={16} /> : <Copy size={16} />}{t('copyForAgent')}</button>
    {copyState !== 'idle' && <p className={`agent-copy-status ${copyState}`} role="status" aria-live="polite">{t(copyState === 'copied' ? 'promptCopied' : 'promptCopyFallback')}</p>}
    <details className="agent-prompt-preview" open={previewOpen} onToggle={(event) => setPreviewOpen(event.currentTarget.open)}>
      <summary>{t('previewAgentRequest')}</summary>
      <textarea ref={promptField} aria-label={t('agentRequestLabel')} value={prompt} readOnly rows={9} spellCheck={false} />
    </details>
  </section>;
}
