import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BlockType } from '@oit/core';
import { arrangeBlocks } from '../src/arrange.ts';

const block = (type: BlockType, text: string, page = 1) => ({ type, text, page });
const figure = (page: number, asset = `figure-${page}.jpg`) => ({ type: 'figure' as const, text: '', page, asset });
const table = (page: number, asset = `table-${page}.jpg`) => ({ type: 'table' as const, text: '', page, asset });
const order = (blocks: Array<{ text: string; asset?: string }>) => blocks.map(item => item.asset ?? item.text);

test('publisher notices are left out; text that only mentions them, and real footnotes, stay', () => {
  const kept = [
    block('heading', 'A Paper'), block('paragraph', 'CCS Concepts: Information systems.'), block('footnote', '1Spider is mostly written by students.'),
    block('paragraph', 'Copyright law shapes which datasets can be shared.'), block('paragraph', 'Received signals are filtered before training.'),
    block('paragraph', 'Permission to use the data was given by its owners.'), block('footnote', '∗Equal contribution. Copyright 2024 by the author(s).'),
  ];
  const notices = [
    block('footnote', 'Permission to make digital or hard copies of all or part of this work for personal or classroom use is granted without fee.'),
    block('footnote', '© 2025 Copyright held by the owner/author(s). Publication rights licensed to ACM.'),
    block('footnote', 'ACM 2836-6573/2025/6-ART134'), block('footnote', '979-8-3503-1234-5/24/$31.00 ©2024 IEEE'),
    block('paragraph', 'Authors’ Contact Information: Yicun Yang, yang@example.edu, First University, China.'),
    block('heading', 'ACM Reference Format:'), block('paragraph', 'Yicun Yang and Yu Xia. 2025. A Paper. Proc. ACM Manag. Data 3, 3 (June 2025), 28 pages.'),
    block('paragraph', '**PVLDB Reference Format:** Yicun Yang. A Paper. PVLDB, 14(1): 1 - 12, 2025.'),
    block('paragraph', 'This work is licensed under the Creative Commons BY-NC-ND 4.0 International License.'),
    block('paragraph', 'Received October 2024; revised January 2025; accepted February 2025'), block('footnote', 'Received 20 February 2007; revised 12 March 2009'),
  ];
  assert.deepEqual(arrangeBlocks([notices[0]!, ...kept.slice(0, 3), ...notices.slice(1), ...kept.slice(3)]), kept);
});

test('each figure and table moves to the paragraph that presents it', () => {
  const blocks = [
    block('paragraph', 'We gain accuracy (Figure 2).', 1),
    block('paragraph', 'Figures 1 and 3 show the errors.', 1),
    figure(2, 'f1'), block('caption', 'Fig. 1. An error.', 2),
    block('paragraph', 'Rates are in Table $1 ^ { 3 }$ below.', 2),
    figure(3, 'f2'), block('caption', 'Figure 2: Accuracy.', 3), figure(3, 'f3'), block('caption', 'Figure 3: More errors.', 3),
    block('caption', 'Table 1. Rates.', 3), table(3, 't1'),
    block('paragraph', 'As shown in Figure 2, accuracy grows.', 3),
    block('paragraph', 'The end.', 3),
  ];
  assert.deepEqual(order(arrangeBlocks(blocks)), [
    'We gain accuracy (Figure 2).', 'Figures 1 and 3 show the errors.', 'f1', 'Fig. 1. An error.', 'f3', 'Figure 3: More errors.',
    'Rates are in Table $1 ^ { 3 }$ below.', 'Table 1. Rates.', 't1', 'As shown in Figure 2, accuracy grows.', 'f2', 'Figure 2: Accuracy.', 'The end.',
  ]);
});

test('a figure never lands inside a list, between a paragraph and its formula, or far from where it was printed', () => {
  assert.deepEqual(order(arrangeBlocks([
    figure(1, 'f1'), block('caption', 'Figure 1. Steps.'), block('paragraph', 'Figure 1 shows the steps:'), block('list', 'First.'), block('list', 'Second.'), block('paragraph', 'Then we stop.'),
  ])), ['Figure 1 shows the steps:', 'First.', 'Second.', 'f1', 'Figure 1. Steps.', 'Then we stop.']);
  assert.deepEqual(order(arrangeBlocks([
    figure(1, 'f1'), block('caption', 'Figure 1. Loss.'), block('paragraph', 'With the loss in Figure 1 we have'), block('formula', 'x = 1'), block('paragraph', 'where x is one.'), block('paragraph', 'Next.'),
  ])), ['With the loss in Figure 1 we have', 'x = 1', 'where x is one.', 'f1', 'Figure 1. Loss.', 'Next.']);
  const appendix = [
    block('paragraph', 'Table 9 lists all settings.', 1), ...[2, 3, 4, 5].map(page => block('paragraph', `Text of page ${page}.`, page)),
    block('caption', 'Table 9. Settings.', 5), table(5, 't9'), figure(5, 'unnamed'), block('paragraph', 'Last.', 5),
  ];
  assert.deepEqual(arrangeBlocks(appendix), appendix);
  // Pages that hold only figures do not count as distance.
  assert.deepEqual(order(arrangeBlocks([block('paragraph', 'See Figure 4.', 1), block('paragraph', 'Last.', 1), figure(4, 'f2'), block('caption', 'Figure 2. A.', 4), figure(6, 'f4'), block('caption', 'Figure 4. B.', 6)])),
    ['See Figure 4.', 'f4', 'Figure 4. B.', 'Last.', 'f2', 'Figure 2. A.']);
});

test('panels, notes and captions stay with their figure or table', () => {
  assert.deepEqual(order(arrangeBlocks([
    figure(1, 'a'), block('caption', '(a) NL query'), figure(1, 'b'), block('caption', '(b) SQL query'), block('caption', 'Fig. 12. Rates.'), block('footnote', 'A note on the rates.'),
    block('paragraph', 'Text.'), block('paragraph', 'Fig. 12 shows rates.'), block('paragraph', 'End.'),
  ])), ['Text.', 'Fig. 12 shows rates.', 'a', '(a) NL query', 'b', '(b) SQL query', 'Fig. 12. Rates.', 'A note on the rates.', 'End.']);
  // MinerU can hang a chart's caption, or the caption printed under a table, on the table that follows.
  assert.deepEqual(order(arrangeBlocks([
    figure(1, 'chart'), block('caption', 'Figure 3: Scale.'), block('caption', 'Table 7: Levels.'), table(1, 't7'),
    table(1, 't5'), block('caption', 'Table 5: One.'), block('caption', 'Table 6: Two.'), table(1, 't6'),
    block('paragraph', 'Table 5 is first.'), block('paragraph', 'Table 6 is second.'), block('paragraph', 'Table 7 is third.'), block('paragraph', 'Figure 3 is last.'),
  ])), ['Table 5 is first.', 't5', 'Table 5: One.', 'Table 6 is second.', 'Table 6: Two.', 't6', 'Table 7 is third.', 'Table 7: Levels.', 't7', 'Figure 3 is last.', 'chart', 'Figure 3: Scale.']);
});
