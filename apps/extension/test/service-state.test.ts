import assert from 'node:assert/strict';
import test from 'node:test';
import { hasReachedService, rememberServiceReached, SERVICE_REACHED_KEY, serviceHost, serviceState } from '../src/service-state';

function area(initial: Record<string, unknown> = {}) {
  const data = { ...initial };
  return { data, async get(key: string) { return key in data ? { [key]: data[key] } : {}; }, async set(items: Record<string, unknown>) { Object.assign(data, items); } } as never as chrome.storage.StorageArea & { data: Record<string, unknown> };
}

test('an answering server is ready or needs a provider, whatever was seen before', () => {
  for (const seen of [true, false]) {
    assert.equal(serviceState({ ok: true, provider: { configured: true, kind: 'compatible' } }, seen), 'ready');
    assert.equal(serviceState({ ok: true, provider: { configured: false } }, seen), 'needs-provider');
    assert.equal(serviceState({ ok: true }, seen), 'needs-provider');
    assert.equal(serviceState({ ok: false, provider: { configured: true } }, seen), 'needs-provider');
  }
});

test('an unreachable server is "stopped" only if it was reached before', () => {
  assert.equal(serviceState(undefined, true), 'stopped');
  assert.equal(serviceState(undefined, false), 'not-set-up');
});

test('the reached flag round-trips through storage and tolerates missing or broken storage', async () => {
  const storage = area();
  assert.equal(await hasReachedService(storage), false);
  await rememberServiceReached(storage, 1234);
  assert.equal(storage.data[SERVICE_REACHED_KEY], 1234);
  assert.equal(await hasReachedService(storage), true);
  assert.equal(await hasReachedService(area({ [SERVICE_REACHED_KEY]: 'yes' })), false);
  assert.equal(await hasReachedService(undefined), false);
  assert.equal(await hasReachedService({ async get() { throw new Error('denied'); }, async set() {} } as never), false);
});

test('service host drops the scheme for messages', () => {
  assert.equal(serviceHost('http://127.0.0.1:8787'), '127.0.0.1:8787');
  assert.equal(serviceHost('http://localhost:9000/'), 'localhost:9000');
  assert.equal(serviceHost('not a url'), 'not a url');
});
