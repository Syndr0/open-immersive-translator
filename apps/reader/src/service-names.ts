import type { TranslationKey } from './i18n';

/** Display names for each translation service, shared by the sidebar and the settings panel. */
export const SERVICE_NAMES: Record<string, TranslationKey> = {
  'google-free': 'googleFreeTranslation', google: 'googleTranslation', ollama: 'localTranslation',
  compatible: 'compatibleTranslation', codex: 'codexTranslation', demo: 'demoProvider',
};
