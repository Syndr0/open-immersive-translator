import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

/** A minimal OpenAI-compatible service that records the credentials it was sent. */
async function fakeService(prefix: string) {
  const authorizations: Array<string | undefined> = [];
  const server = createServer((request, response) => {
    authorizations.push(request.headers.authorization);
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/v1/models') { response.end(JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 42 }] })); return; }
      const parsed = JSON.parse(body) as { response_format?: unknown; messages: Array<{ content: string }> };
      const raw = parsed.messages[1]!.content;
      if (parsed.response_format) {
        const input = JSON.parse(raw.slice(raw.indexOf('{'))) as Record<string, string>;
        const out = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, `${prefix}${v}`]));
        response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
      } else if (/^\d+\|/.test(raw)) {
        const content = raw.split('\n').map(line => line.replace(/^(\d+)\|(.*)$/, `$1|${prefix}$2`)).join('\n');
        response.end(JSON.stringify({ choices: [{ message: { content } }] }));
      } else {
        response.end(JSON.stringify({ choices: [{ message: { content: `${prefix}${raw}` } }] }));
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, authorizations, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}
const listen = async (app: Awaited<ReturnType<typeof createApp>>['app']) => {
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};
const closeAll = (...servers: Server[]) => Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
const json = (method: string, body?: unknown, headers: Record<string, string> = {}) => ({ method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

test('the translation service switches at runtime, persists, and never returns or misdirects API keys', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-settings-test-`);
  const env = { TRANSLATION_PROVIDER: 'demo' };
  const first = await fakeService('A:'), second = await fakeService('B:');
  const api = await createApp({ dataDir, env });
  const { server, base } = await listen(api.app);
  const translate = () => fetch(`${base}/api/translate`, json('POST', { segments: [{ id: 's', text: 'Hello' }], targetLanguage: 'fr' })).then(r => r.json());
  try {
    const initial = await fetch(`${base}/api/settings`).then(r => r.json());
    assert.deepEqual(initial.active, { kind: 'demo', model: 'fixture-only', configured: true });
    assert.equal(initial.source, 'environment');
    assert.equal(initial.provider.compatible.hasApiKey, false);
    assert.equal((await translate()).results[0].text, '[Demo · fr] Hello');

    // Unsaved choices can be tried and their models listed without changing the active service.
    const candidate = { kind: 'compatible', compatible: { baseUrl: first.baseUrl, model: 'model-a', apiKey: 'test-key-1' } };
    const tested = await fetch(`${base}/api/settings/provider/test`, json('POST', { ...candidate, targetLanguage: 'fr' })).then(r => r.json());
    assert.equal(tested.ok, true); assert.equal(tested.text, 'A:Open tools make research reproducible.'); assert.equal(tested.model, 'model-a');
    assert.deepEqual((await fetch(`${base}/api/settings/provider/models`, json('POST', candidate)).then(r => r.json())).models, ['model-a', 'model-b']);
    assert.equal((await fetch(`${base}/api/health`).then(r => r.json())).provider.kind, 'demo');

    const savedResponse = await fetch(`${base}/api/settings/provider`, json('PUT', candidate));
    const savedText = await savedResponse.text();
    assert.equal(savedResponse.status, 200); assert.equal(savedText.includes('test-key-1'), false);
    const saved = JSON.parse(savedText);
    assert.deepEqual(saved.active, { kind: 'compatible', model: 'model-a', configured: true });
    assert.equal(saved.source, 'saved'); assert.equal(saved.provider.compatible.hasApiKey, true);
    assert.equal((await translate()).results[0].text, 'A:Hello');
    assert.ok(first.authorizations.every(value => value === 'Bearer test-key-1'));
    assert.equal((await stat(`${dataDir}/settings.json`)).mode & 0o077, 0, 'the settings file is private to its owner');
    assert.ok((await readFile(`${dataDir}/settings.json`, 'utf8')).includes('test-key-1'));

    // Changing only the model keeps the key; changing the server drops it.
    const sameServer = await fetch(`${base}/api/settings/provider`, json('PUT', { kind: 'compatible', compatible: { model: 'model-b' } })).then(r => r.json());
    assert.equal(sameServer.provider.compatible.hasApiKey, true); assert.equal(sameServer.active.model, 'model-b');
    const moved = await fetch(`${base}/api/settings/provider/test`, json('POST', { kind: 'compatible', compatible: { baseUrl: second.baseUrl } })).then(r => r.json());
    assert.equal(moved.ok, true); assert.equal(moved.text.startsWith('B:'), true);
    assert.deepEqual(second.authorizations, [undefined], 'a key is never sent to a server it was not entered for');

    // Extensions may read status but not redirect the service; invalid input changes nothing.
    assert.equal((await fetch(`${base}/api/settings`, { headers: { Origin: `chrome-extension://${'a'.repeat(32)}` } })).status, 200);
    for (const path of ['/api/settings/provider', '/api/settings/provider/test', '/api/settings/provider/models']) {
      assert.equal((await fetch(`${base}${path}`, json(path.endsWith('provider') ? 'PUT' : 'POST', { kind: 'microsoft-free' }, { Origin: `chrome-extension://${'a'.repeat(32)}` }))).status, 403);
    }
    for (const invalid of [{ kind: 'demo' }, { kind: 'compatible', compatible: { baseUrl: 'file:///etc/passwd' } }, { kind: 'compatible', compatible: { baseUrl: 'http://user:pass@127.0.0.1:1/v1' } }, { kind: 'codex', codex: { cliPath: '/bin/sh' } }]) {
      const response = await fetch(`${base}/api/settings/provider`, json('PUT', invalid));
      if (invalid.kind === 'codex') assert.equal(JSON.stringify(await response.json()).includes('/bin/sh'), false, 'the Codex executable is not settable');
      else assert.equal(response.status, 400);
    }
    await fetch(`${base}/api/settings/provider`, json('PUT', { kind: 'compatible' }));
    assert.equal((await fetch(`${base}/api/health`).then(r => r.json())).provider.model, 'model-b');

    // A restart keeps the saved choice; resetting returns to the environment.
    const restarted = await createApp({ dataDir, env });
    const again = await listen(restarted.app);
    try {
      assert.deepEqual((await fetch(`${again.base}/api/settings`).then(r => r.json())).active, { kind: 'compatible', model: 'model-b', configured: true });
      const reset = await fetch(`${again.base}/api/settings/provider`, { method: 'DELETE' }).then(r => r.json());
      assert.equal(reset.source, 'environment'); assert.equal(reset.active.kind, 'demo');
      assert.equal((await readFile(`${dataDir}/settings.json`, 'utf8')).includes('test-key-1'), false);
    } finally { restarted.close(); await closeAll(again.server); }
  } finally { api.close(); await closeAll(server, first.server, second.server); await rm(dataDir, { recursive: true, force: true }); }
});

test('a missing key or unreachable service reports a failed test instead of an error page', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-settings-test-`);
  const api = await createApp({ dataDir, env: { TRANSLATION_PROVIDER: 'demo' } });
  const { server, base } = await listen(api.app);
  try {
    const missing = await fetch(`${base}/api/settings/provider/test`, json('POST', { kind: 'compatible' })).then(r => r.json());
    assert.deepEqual(missing, { ok: false, error: 'This service is not fully set up yet.' });
    const unreachable = await fetch(`${base}/api/settings/provider/test`, json('POST', { kind: 'compatible', compatible: { baseUrl: 'http://127.0.0.1:9/v1', model: 'none' } })).then(r => r.json());
    assert.equal(unreachable.ok, false); assert.match(unreachable.error, /Cannot reach compatible/);
    assert.deepEqual(await fetch(`${base}/api/settings/provider/models`, json('POST', { kind: 'compatible', compatible: { baseUrl: 'http://127.0.0.1:9/v1' } })).then(r => r.json()), { models: [] });
    const unconfigured = await fetch(`${base}/api/settings/provider`, json('PUT', { kind: 'compatible' })).then(r => r.json());
    assert.deepEqual(unconfigured.active, { kind: 'compatible', model: '', configured: false });
  } finally { api.close(); await closeAll(server); await rm(dataDir, { recursive: true, force: true }); }
});

test('the quick switch changes between set-up services and listed models, from the app or the extension, and nothing else', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-switch-test-`);
  const service = await fakeService('A:');
  const api = await createApp({ dataDir, env: { TRANSLATION_PROVIDER: 'demo' } });
  const { server, base } = await listen(api.app);
  const extension = { Origin: `chrome-extension://${'a'.repeat(32)}` };
  try {
    await fetch(`${base}/api/settings/provider`, json('PUT', { kind: 'compatible', compatible: { baseUrl: service.baseUrl, model: 'model-a', apiKey: 'test-key-1' } }));
    const choices = await fetch(`${base}/api/settings/services`, { headers: extension }).then(r => r.json());
    assert.deepEqual(choices.active, { kind: 'compatible', model: 'model-a', configured: true });
    assert.deepEqual(choices.models, ['model-a', 'model-b']);
    assert.equal(choices.services.find((item: { kind: string }) => item.kind === 'microsoft-free').configured, true);
    assert.equal(choices.services.some((item: { kind: string }) => item.kind === 'google-free'), false);
    assert.doesNotMatch(JSON.stringify(choices), /test-key/);

    // The extension may pick a listed model, or another service that is set up.
    const model = await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'compatible', model: 'model-b' }, extension)).then(r => r.json());
    assert.deepEqual(model.active, { kind: 'compatible', model: 'model-b', configured: true });
    const microsoft = await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'microsoft-free' }, extension)).then(r => r.json());
    assert.equal(microsoft.active.kind, 'microsoft-free');
    // Free Microsoft has no models to choose, so asking for one is refused.
    assert.equal((await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'microsoft-free', model: 'model-b' }, extension))).status, 400);
    // Switching back keeps the saved server, model and key.
    const back = await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'compatible' })).then(r => r.json());
    assert.deepEqual(back.active, { kind: 'compatible', model: 'model-b', configured: true });
    const saved = await fetch(`${base}/api/settings`).then(r => r.json());
    assert.equal(saved.provider.compatible.baseUrl, service.baseUrl);
    assert.equal(saved.provider.compatible.hasApiKey, true);

    // A model the service does not list, a service that is not set up, or any other field is refused.
    for (const body of [{ kind: 'compatible', model: 'elsewhere' }, { kind: 'compatible:missing' }, { kind: 'compatible', compatible: { baseUrl: 'http://127.0.0.1:9/v1' } }]) {
      assert.equal((await fetch(`${base}/api/settings/provider/active`, json('PUT', body, extension))).status, 400, JSON.stringify(body));
    }
    assert.equal((await fetch(`${base}/api/settings`).then(r => r.json())).active.model, 'model-b');
  } finally {
    await closeAll(server, service.server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('websites never use a CLI: they keep the last other service while documents use Codex or Antigravity', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-website-test-`);
  // Any executable stands in for the CLIs: nothing here translates.
  const env = { TRANSLATION_PROVIDER: 'demo', CODEX_CLI_PATH: '/bin/echo', ANTIGRAVITY_CLI_PATH: '/bin/echo' };
  const api = await createApp({ dataDir, env });
  const { server, base } = await listen(api.app);
  const extension = { Origin: `chrome-extension://${'a'.repeat(32)}` };
  const health = () => fetch(`${base}/api/health`).then(r => r.json()) as Promise<{ provider: { kind: string }; website: { kind: string } }>;
  const kinds = async () => { const value = await health(); return [value.provider.kind, value.website.kind]; };
  const services = (headers = {}) => fetch(`${base}/api/settings/services`, { headers }).then(r => r.json()) as Promise<{ active: { kind: string }; services: Array<{ kind: string }> }>;
  const service = await fakeService('W:');
  try {
    await fetch(`${base}/api/settings/provider`, json('PUT', { kind: 'compatible', compatible: { baseUrl: service.baseUrl, model: 'model-a' } }));
    assert.deepEqual(await kinds(), ['compatible', 'compatible'], 'a service that suits websites serves both');
    await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'codex' }));
    assert.deepEqual(await kinds(), ['codex', 'compatible'], 'choosing a CLI changes documents only');

    // The extension sees no CLI and cannot choose one; the app still lists both.
    const forExtension = await services(extension);
    assert.equal(forExtension.active.kind, 'compatible');
    assert.deepEqual(forExtension.services.map(item => item.kind), ['microsoft-free', 'compatible']);
    assert.ok((await services()).services.some(item => item.kind === 'antigravity'));
    assert.equal((await services()).active.kind, 'codex');
    for (const body of [{ kind: 'antigravity' }, { kind: 'codex', for: 'website' }]) {
      const refused = await fetch(`${base}/api/settings/provider/active`, json('PUT', body, extension));
      assert.equal(refused.status, 400);
      assert.match((await refused.json()).error, /documents, not websites/);
    }

    // A website choice while documents use a CLI leaves the CLI in place.
    const chosen = await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'microsoft-free', for: 'website' }, extension)).then(r => r.json());
    assert.equal(chosen.active.kind, 'microsoft-free');
    assert.deepEqual(await kinds(), ['codex', 'microsoft-free']);
    await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'antigravity' }));
    assert.deepEqual(await kinds(), ['antigravity', 'microsoft-free']);

    // Both choices survive a restart.
    const restarted = await createApp({ dataDir, env });
    const again = await listen(restarted.app);
    try {
      const value = await fetch(`${again.base}/api/health`).then(r => r.json());
      assert.deepEqual([value.provider.kind, value.website.kind], ['antigravity', 'microsoft-free']);
    } finally { restarted.close(); await closeAll(again.server); }

    // The extension changes only websites while documents use a CLI; the app's own choice of
    // a service that suits websites serves both again.
    await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'compatible' }, extension));
    assert.deepEqual(await kinds(), ['antigravity', 'compatible']);
    await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'microsoft-free' }));
    assert.deepEqual(await kinds(), ['microsoft-free', 'microsoft-free']);
    await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'compatible' }, extension));
    assert.deepEqual(await kinds(), ['compatible', 'compatible'], 'with no CLI in use, a choice in the extension applies to both');
  } finally {
    api.close(); await closeAll(server, service.server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('OpenAI-compatible API counts as not configured until a server URL and model are saved', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-compatible-setup-`);
  const service = await fakeService('C:');
  const api = await createApp({ dataDir, env: { TRANSLATION_PROVIDER: 'microsoft-free' } });
  const { server, base } = await listen(api.app);
  const extension = { Origin: `chrome-extension://${'a'.repeat(32)}` };
  const listed = async () => {
    const choices = await fetch(`${base}/api/settings/services`, { headers: extension }).then(r => r.json()) as { services: Array<{ kind: string; model: string; configured: boolean }> };
    return choices.services.find(item => item.kind === 'compatible');
  };
  try {
    assert.deepEqual(await listed(), { kind: 'compatible', model: '', configured: false });
    const refused = await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'compatible' }, extension));
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /Set up this service/);

    await fetch(`${base}/api/settings/provider`, json('PUT', { kind: 'microsoft-free', compatible: { baseUrl: service.baseUrl, model: 'model-a' } }));
    assert.deepEqual(await listed(), { kind: 'compatible', model: 'model-a', configured: true });
    const chosen = await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'compatible' }, extension)).then(r => r.json());
    assert.deepEqual(chosen.active, { kind: 'compatible', model: 'model-a', configured: true });
  } finally {
    api.close(); await closeAll(server, service.server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('multiple named OpenAI-compatible APIs can be saved, switched independently, persisted and deleted', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-multi-api-test-`);
  const first = await fakeService('D:'), second = await fakeService('O:');
  const api = await createApp({ dataDir, env: { TRANSLATION_PROVIDER: 'microsoft-free' } });
  const { server, base } = await listen(api.app);
  const extension = { Origin: `chrome-extension://${'a'.repeat(32)}` };
  const translate = () => fetch(`${base}/api/translate`, json('POST', { segments: [{ id: 's', text: 'Hello' }], targetLanguage: 'fr' })).then(r => r.json());
  try {
    await fetch(`${base}/api/settings/provider`, json('PUT', { kind: 'compatible', compatible: { name: 'DeepSeek', baseUrl: first.baseUrl, model: 'model-a', apiKey: 'key-deepseek' } }));
    const added = await fetch(`${base}/api/settings/provider`, json('PUT', { kind: 'compatible:api-2', compatible: { name: 'OpenAI', baseUrl: second.baseUrl, model: 'model-b', apiKey: 'key-openai' } })).then(r => r.json());
    assert.deepEqual(added.active, { kind: 'compatible:api-2', name: 'OpenAI', model: 'model-b', configured: true });
    assert.equal(added.provider.apis.length, 2);
    assert.equal(JSON.stringify(added).includes('key-'), false);

    const choices = await fetch(`${base}/api/settings/services`, { headers: extension }).then(r => r.json());
    assert.deepEqual(choices.active, { kind: 'compatible:api-2', name: 'OpenAI', model: 'model-b', configured: true });
    assert.deepEqual(
      choices.services.filter((item: { kind: string }) => item.kind.startsWith('compatible')),
      [
        { kind: 'compatible', name: 'DeepSeek', model: 'model-a', configured: true },
        { kind: 'compatible:api-2', name: 'OpenAI', model: 'model-b', configured: true },
      ],
    );
    assert.equal((await translate()).results[0].text, 'O:Hello');
    assert.ok(second.authorizations.length > 0 && second.authorizations.every(value => value === 'Bearer key-openai'));

    // Quick-switching from the extension selects the first saved API without leaking keys.
    const switched = await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'compatible' }, extension)).then(r => r.json());
    assert.deepEqual(switched.active, { kind: 'compatible', name: 'DeepSeek', model: 'model-a', configured: true });
    assert.equal((await translate()).results[0].text, 'D:Hello');
    assert.ok(first.authorizations.length > 0 && first.authorizations.every(value => value === 'Bearer key-deepseek'));

    // Unknown custom API IDs cannot be activated from the extension, nor deleted from it.
    assert.equal((await fetch(`${base}/api/settings/provider/active`, json('PUT', { kind: 'compatible:missing' }, extension))).status, 400);
    assert.equal((await fetch(`${base}/api/settings/apis/api-2`, { method: 'DELETE', headers: extension })).status, 403);

    // Persists across restart, and deleting the active API falls back cleanly.
    const restarted = await createApp({ dataDir, env: { TRANSLATION_PROVIDER: 'microsoft-free' } });
    const again = await listen(restarted.app);
    try {
      const loaded = await fetch(`${again.base}/api/settings`).then(r => r.json());
      assert.equal(loaded.provider.apis.length, 2);
      assert.equal(loaded.active.name, 'DeepSeek');
      const afterDelete = await fetch(`${again.base}/api/settings/apis/default`, { method: 'DELETE' }).then(r => r.json());
      assert.equal(afterDelete.provider.apis.length, 1);
      assert.deepEqual(afterDelete.active, { kind: 'compatible:api-2', name: 'OpenAI', model: 'model-b', configured: true });
    } finally { restarted.close(); await closeAll(again.server); }
  } finally {
    api.close(); await closeAll(server, first.server, second.server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a saved or configured free Google service comes back as free Microsoft', async () => {
  const dir = await mkdtemp(`${tmpdir()}/oit-renamed-`);
  try {
    const { writeFile } = await import('node:fs/promises');
    const { SettingsFile, settingsFromEnv } = await import('../src/settings.ts');
    assert.equal(settingsFromEnv({ TRANSLATION_PROVIDER: 'google-free' }).kind, 'microsoft-free');
    const saved = settingsFromEnv({});
    await writeFile(`${dir}/settings.json`, JSON.stringify({ version: 1, provider: { ...saved, kind: 'google-free' } }));
    assert.equal((await new SettingsFile(dir).load())?.kind, 'microsoft-free');
    const { app } = await createApp({ dataDir: dir, env: { TRANSLATION_PROVIDER: 'demo' } });
    const { server, base } = await listen(app);
    try {
      assert.equal((await fetch(`${base}/api/settings`).then(r => r.json())).active.kind, 'microsoft-free');
    } finally { await closeAll(server); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('corrupted settings.json does not silently fall back to microsoft-free and recovers once re-saved', async () => {
  const dir = await mkdtemp(`${tmpdir()}/oit-corrupt-settings-`);
  try {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(`${dir}/settings.json`, '{', 'utf8');
    const api = await createApp({ dataDir: dir, env: {} });
    const { server, base } = await listen(api.app);
    try {
      const health = await fetch(`${base}/api/health`).then(r => r.json());
      assert.equal(health.provider.kind, 'unconfigured');
      assert.equal(health.provider.configured, false);
      assert.equal(health.website.kind, 'unconfigured');
      assert.equal(health.website.configured, false);
      const translated = await fetch(`${base}/api/translate`, json('POST', { segments: [{ id: '1', text: 'Hello' }], targetLanguage: 'zh-Hans' })).then(r => r.json());
      assert.equal(translated.results.length, 0);
      assert.equal(translated.errors.length, 1);
      assert.match(translated.errors[0].message, /settings\.json/i);

      // Re-saving a valid service clears the corrupted state.
      const saved = await fetch(`${base}/api/settings/provider`, json('PUT', { kind: 'microsoft-free' })).then(r => r.json());
      assert.equal(saved.active.kind, 'microsoft-free');
      assert.equal(saved.active.configured, true);
    } finally { api.close(); await closeAll(server); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
