import { expect, test } from '@playwright/test';
import { openSettings, targetLanguage } from './settings';

test('an agent result link selects the right document and language without changing translations', async ({ page }) => {
  const upload = async (name: string, text: string) => {
    const response = await page.request.post('/api/documents', {
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name) },
      data: Buffer.from(text),
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).document as { id: string };
  };
  const desired = await upload('agent-result.md', '# Agent result\n\nThe requested document stays distinct from the recent document.\n');
  const other = await upload('other-recent.md', '# Other recent document\n\nThis must not replace the agent result.\n');
  const started = await page.request.post(`/api/documents/${desired.id}/translate`, { data: { targetLanguage: 'es' } });
  expect(started.ok()).toBe(true);
  const { jobId } = await started.json();
  await expect.poll(async () => (await (await page.request.get(`/api/jobs/${jobId}`)).json()).status).toBe('completed');
  await page.addInitScript(id => localStorage.setItem('oit.recent-document-ids.v1', JSON.stringify([id])), other.id);
  let translationPosts = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/documents\/[^/]+\/translate$/.test(new URL(request.url()).pathname)) translationPosts++;
  });
  await page.goto(`/?document=${desired.id}&targetLanguage=es`);
  await expect(page.getByRole('heading', { name: 'agent-result.md', exact: true })).toBeVisible();
  await openSettings(page);
  await expect(targetLanguage(page)).toHaveValue('es');
  await expect(page.locator('.translated-content')).toHaveCount(2);
  const translations = await page.locator('.translated-content').allTextContents();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'agent-result.md', exact: true })).toBeVisible();
  await openSettings(page);
  await expect(targetLanguage(page)).toHaveValue('es');
  await expect(page.locator('.translated-content')).toHaveText(translations);
  expect(translationPosts).toBe(0);
});

test('invalid or unavailable document links never silently select a different recent document', async ({ page }) => {
  const response = await page.request.post('/api/documents', {
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'recent-link-test.md' },
    data: Buffer.from('A recent document that is not the linked result.'),
  });
  const { document: recent } = await response.json();
  await page.addInitScript(id => localStorage.setItem('oit.recent-document-ids.v1', JSON.stringify([id])), recent.id);
  await page.goto('/?document=../../private&targetLanguage=%3Cscript%3E');
  await expect(page.getByRole('alert')).toContainText('invalid document ID or target language');
  await expect(page.locator('.source-content')).toHaveCount(0);
  await page.goto('/?document=00000000-0000-0000-0000-000000000000&targetLanguage=en');
  await expect(page.getByRole('alert')).toContainText('document from this link could not be opened');
  await expect(page.locator('.source-content')).toHaveCount(0);
});
