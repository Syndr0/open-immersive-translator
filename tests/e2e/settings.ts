import type { Page } from '@playwright/test';

const NAME = /^(Settings|设置)$/;

/** Opens the sidebar's Settings panel (target language, interface language, day or night) unless it is open. */
export async function openSettings(page: Page) {
  const button = page.getByRole('button', { name: NAME });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  return page.getByRole('dialog', { name: NAME });
}

export const targetLanguage = (page: Page) => page.getByRole('combobox', { name: /^(Target language|目标语言)$/ });
