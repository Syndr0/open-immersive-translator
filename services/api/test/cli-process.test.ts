import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { CallPacer, CliProviderError, checkPlaces, cliFailure, readAnswer, translateWithRecovery, type CliMessages } from '../src/cli-process.ts';

const never = new AbortController().signal;
const refusal = () => new CliProviderError('limit', { refused: true });
const inputs = (texts: string[]) => texts.map((text, index) => ({ id: `s${index}`, text }));

test('after a refusal a single call tries again, then half as many run at once', async () => {
  const pacer = new CallPacer(8, 4, 20);
  let running = 0, refusing = true, refusedCalls = 0, peakAfter = 0;
  const alone: number[] = [];
  const call = async () => {
    running++;
    const refused = refusing;
    if (refusedCalls >= 8) { alone.push(running); peakAfter = Math.max(peakAfter, running); }
    await delay(10);
    running--;
    if (refused) { if (++refusedCalls === 9) refusing = false; throw refusal(); }
    return 'done';
  };
  assert.deepEqual(await Promise.all(Array.from({ length: 24 }, () => pacer.run(never, call))), Array(24).fill('done'));
  assert.equal(refusedCalls, 9, 'eight side by side count as one refusal; the single try after them was refused once more');
  assert.deepEqual(alone.slice(0, 2), [1, 1]);
  assert.ok(peakAfter >= 4 && peakAfter < 8, `${peakAfter} calls ran side by side afterwards`);
});

test('the calls that wait start again as soon as the one trying gets an answer, not when it ends', async () => {
  const pacer = new CallPacer(4, 4, 5);
  await assert.rejects(pacer.run(never, async () => { throw refusal(); }, () => false), /limit/);
  const order: string[] = [];
  await Promise.all([
    pacer.run(never, async answering => { order.push('trying'); await delay(20); answering(); await delay(60); order.push('ended'); }),
    pacer.run(never, async () => { order.push('next'); }),
  ]);
  assert.deepEqual(order, ['trying', 'next', 'ended']);
});

test('a refused call is given up after its tries, and a stop ends the wait at once', async () => {
  let calls = 0;
  await assert.rejects(new CallPacer(4, 2, 5).run(never, async () => { calls++; throw refusal(); }), /limit/);
  assert.equal(calls, 3);
  const controller = new AbortController();
  const waiting = new CallPacer(4, 2, 60_000).run(controller.signal, async () => { throw refusal(); });
  await delay(10);
  controller.abort(new Error('stopped'));
  await assert.rejects(waiting, /stopped/);
});

test('failures are told apart: sign-in and plan limits are final, short limits and overload are worth a wait', () => {
  const messages = { authentication: 'sign in', rateLimited: 'limit', failed: 'failed' } as CliMessages;
  const kind = (printed: string) => { const { message, refused, final } = cliFailure(printed, messages); return [message, refused ? 'wait' : final ? 'final' : 'other'].join(': '); };
  assert.equal(kind('You are not signed in'), 'sign in: final');
  for (const text of ['5-hour usage limit reached', "You've reached your quota limit. Resets 4h.", 'individual quota reached', "You've hit your usage limit"]) assert.equal(kind(text), 'limit: final', text);
  for (const text of ['RESOURCE_EXHAUSTED', 'exceeded retry limit, last status: 429 Too Many Requests', 'you have exhausted your capacity on this model; quota resets', "You've hit your rate limit"]) assert.equal(kind(text), 'limit: wait', text);
  for (const text of ['The model is overloaded', '503 Service Unavailable']) assert.equal(kind(text), 'failed: wait', text);
  assert.equal(kind('panic: something else'), 'failed: other');
});

test('a cut-off answer counts as far as its texts are surely in place', () => {
  const lengths = [12, 300, 40, 520, 18, 260, 90, 410, 30, 350];
  const segments = inputs(lengths.map(length => 'x'.repeat(length)));
  const texts = lengths.map(length => '译'.repeat(Math.round(length / 3)));
  assert.deepEqual(checkPlaces(segments, texts), { sure: 3, shifted: false }, 'more must follow');
  const shifted = checkPlaces(segments, [...texts.slice(0, 3), ...texts.slice(4)]);
  assert.ok(shifted.sure <= 3 && shifted.shifted);

  const whole = JSON.stringify(Object.fromEntries(texts.map((text, index) => [index, text])));
  assert.equal(readAnswer(whole, segments, 'CLI').failed.length, 0);
  const cut = readAnswer(whole.slice(0, whole.indexOf('"9":') + 20), segments, 'CLI');
  assert.deepEqual([...cut.valid.keys()], ['s0', 's1', 's2']);
  assert.deepEqual(cut.failed.map(segment => segment.id), ['s3', 's4', 's5', 's6', 's7', 's8', 's9']);
  assert.throws(() => readAnswer('Sorry, I cannot help.', segments, 'CLI'), /invalid JSON/);
  // Quotes and keys inside a text are part of the text.
  const tricky = inputs(['He wrote {"0":"a","1":"b"}.', 'Second.']);
  assert.equal(readAnswer(JSON.stringify({ 0: 'Il a écrit {"0":"a","1":"b"}.', 1: 'Deux.' }), tricky, 'CLI').valid.get('s0')!.text, 'Il a écrit {"0":"a","1":"b"}.');
});

test('one spoiled segment is found in few calls, and a CLI that hardly works cannot use up the account', async () => {
  const segments = inputs(Array.from({ length: 80 }, (_, index) => `Text ${index}`));
  let calls = 0;
  const spoiled = await translateWithRecovery(segments, never, async batch => {
    calls++;
    if (batch.some(segment => segment.id === 's37')) throw new CliProviderError('refused to answer', { invalid: true });
    return { valid: new Map(batch.map(segment => [segment.id, segment])), failed: [] };
  });
  assert.deepEqual(spoiled.map(result => result.id), segments.map(segment => segment.id));
  assert.deepEqual(spoiled.filter(result => 'error' in result).map(result => result.id), ['s37']);
  assert.ok(calls <= 15, `${calls} calls`);

  calls = 0;
  const poor = await translateWithRecovery(segments, never, async batch => {
    calls++;
    return { valid: new Map([[batch[0]!.id, batch[0]!]]), failed: batch.slice(1), firstError: new Error('damaged') };
  });
  assert.ok(calls <= 32, `${calls} calls`);
  assert.equal(poor.filter(result => 'error' in result).length, 80 - calls);

  // Several spoiled segments do not use up the calls the good ones after them need.
  const several = await translateWithRecovery(segments, never, async batch => {
    if (batch.some(segment => ['s2', 's8', 's14', 's20'].includes(segment.id))) throw new CliProviderError('refused to answer', { invalid: true });
    return { valid: new Map(batch.map(segment => [segment.id, segment])), failed: [] };
  });
  assert.deepEqual(several.filter(result => 'error' in result).map(result => result.id), ['s2', 's8', 's14', 's20']);
});

test('translations shifted against their segments are never kept, however many were skipped and even if the count is right', () => {
  // Lengths as uneven as those of headings, paragraphs and code in a book, some with a protected token.
  const lengths = Array.from({ length: 80 }, (_, index) => 12 + (index * 7919) % 97 * ((index * 31) % 5 + 1));
  const segments = inputs(lengths.map((length, index) => 'x'.repeat(length) + (index % 5 ? '' : ' ⟪OIT_0⟫')));
  const truth = lengths.map((length, index) => `${index}`.padEnd(Math.ceil(length / 3) + 2, '译') + (index % 5 ? '' : ' ⟪OIT_0⟫'));
  const answer = (texts: string[]) => JSON.stringify(Object.fromEntries(texts.map((text, index) => [index, text])));
  assert.equal(readAnswer(answer(truth), segments, 'CLI').failed.length, 0);
  for (const skipped of [1, 2, 3, 4, 6]) {
    const short = [...truth.slice(0, 12), ...truth.slice(12 + skipped)];
    const endings = { short, repeated: [...short, ...Array(skipped).fill(short.at(-1))], empty: [...short, ...Array(skipped).fill('')] };
    for (const [ending, texts] of Object.entries(endings)) {
      const { valid, failed } = readAnswer(answer(texts), segments, 'CLI');
      const wrong = segments.filter((segment, index) => valid.has(segment.id) && valid.get(segment.id)!.text !== truth[index]);
      assert.deepEqual(wrong.map(segment => segment.id), [], `${skipped} skipped, ${ending}`);
      assert.equal(valid.size + failed.length, 80);
    }
  }
});

test('good translations stay when the call for the rest fails, unless the user stopped it', async () => {
  const segments = inputs(Array.from({ length: 16 }, (_, index) => `Text ${index}`));
  const controller = new AbortController();
  const run = (stop: boolean) => {
    let calls = 0;
    return translateWithRecovery(segments, controller.signal, async batch => {
      if (calls++) { if (stop) controller.abort(new Error('stopped')); throw new CliProviderError('timed out'); }
      return { valid: new Map(batch.slice(1).map(segment => [segment.id, segment])), failed: batch.slice(0, 1) };
    });
  };
  const kept = await run(false);
  assert.deepEqual(kept.filter(result => 'error' in result), [{ id: 's0', error: 'timed out' }]);
  assert.equal(kept.length, 16);
  await assert.rejects(run(true), /stopped/);
});

test('a sign-in error ends all calls at once, but once calls have worked only when the next one meets it too', async () => {
  const signedOut = () => new CliProviderError('sign in', { final: true });
  let calls = 0;
  const fresh = new CallPacer(4, 4, 5);
  const none = await Promise.allSettled(Array.from({ length: 12 }, () => fresh.run(never, async () => { calls++; await delay(5); throw signedOut(); })));
  assert.ok(none.every(result => result.status === 'rejected'));
  assert.equal(calls, 4, 'only those that ran side by side');

  const pacer = new CallPacer(4, 4, 5);
  calls = 0;
  const once = await Promise.allSettled(Array.from({ length: 24 }, () => pacer.run(never, async () => { const call = ++calls; await delay(5); if (call === 7) throw signedOut(); })));
  assert.ok(once.every(result => result.status === 'fulfilled'), 'one mistaken error costs nothing');
  calls = 0;
  const lost = await Promise.allSettled(Array.from({ length: 24 }, () => pacer.run(never, async () => { calls++; await delay(5); throw signedOut(); })));
  assert.ok(lost.every(result => result.status === 'rejected'));
  assert.ok(calls <= 5, `${calls} calls`);
});
