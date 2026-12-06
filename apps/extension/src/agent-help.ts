import { buildAgentPrompt, type InterfaceLanguage } from '@oit/agent-prompts';

export interface AgentHelpText { copied: string; select: string }
const english: AgentHelpText = {
  copied: 'Copied. Paste this into Codex or your coding agent.',
  select: 'Copy the selected text, then paste it into your agent.',
};

/** A user-triggered copy only; setup commands are never executed by the extension. */
export function bindAgentHelp(locale: InterfaceLanguage = 'en', text: AgentHelpText = english) {
  const button = document.getElementById('copy-agent') as HTMLButtonElement | null;
  const prompt = document.getElementById('agent-prompt') as HTMLTextAreaElement | null;
  const preview = document.getElementById('agent-preview') as HTMLDetailsElement | null;
  const message = document.getElementById('agent-copy-status');
  if (!button || !prompt || !preview || !message) return;
  prompt.value = buildAgentPrompt({ kind: 'website', locale });
  button.addEventListener('click', () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(prompt.value);
        message.textContent = text.copied;
      } catch {
        preview.open = true;
        prompt.focus(); prompt.select();
        message.textContent = text.select;
      }
    })();
  });
}
