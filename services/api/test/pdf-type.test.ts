import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ListDepth, bulletGlyph, listItem } from '../src/list-marker.ts';
import { breakLines, markType, repairWords, type PdfRun } from '../src/pdf-type.ts';

const run = (kind: PdfRun['kind'], text: string, before: string, after: string, tex?: string): PdfRun => ({ page: 0, kind, text, before, after, ...(tex ? { tex } : {}) });

test('markers: symbol-font bullets become ones any font has, and depth follows the indent', () => {
  assert.equal(bulletGlyph('\uf0b7'), '•');
  assert.equal(bulletGlyph('\uf0a7'), '▪');
  assert.deepEqual(listItem('\uf0b7 Keep it'), { marker: '•', text: 'Keep it' });
  assert.deepEqual(listItem('2) Then this'), { marker: '2)', text: 'Then this' });
  assert.equal(listItem('A sentence.'), undefined);
  const depth = new ListDepth(1);
  assert.deepEqual([0, 4, 8, 4, 0].map(start => depth.next(start, Infinity)), [1, 2, 3, 2, 1]);
});

test('italic, bold and code words are marked where the words around them say, once', () => {
  const text = 'Some call this policy iteration here. A policy iteration ends when gofmt\\_all() runs, and **bold** stays.';
  const runs = [run('em', 'policy iteration', 'heresome call this', 'hereapolicyiterationends'), run('code', 'gofmt_all()', 'iterationendswhen', 'runsandboldstays'), run('strong', 'bold', 'allrunsand', 'stays')];
  assert.equal(markType(text, runs), 'Some call this *policy iteration* here. A policy iteration ends when `gofmt_all()` runs, and **bold** stays.');
  assert.deepEqual(runs.map(item => item.kind), ['strong'], 'only the run that is marked already is left');
});

test('a passage that cannot be placed, fills its block or is part of a word stays as it was', () => {
  for (const [text, item] of [
    ['The word again and the word again.', run('em', 'word', 'elsewhere', 'other')],
    ['A caption all in italics', run('em', 'A caption all in italics', '', '')],
    ['We value unhappiness greatly here', run('em', 'happiness', 'wevalueun', 'greatlyhere')],
  ] as const) assert.equal(markType(text, [item]), text);
});

test('labels that a block is told by stay bare: abstracts, keywords, captions and numbers', () => {
  for (const [text, label, after] of [
    ['Abstract—We study how a policy improves while it is evaluated.', 'Abstract', 'westudyhowapolicy'], ['Index Terms—policy iteration and value functions', 'Index Terms', 'policyiterationand'],
    ['Figure 3. The steps of the method in order', 'Figure 3.', 'thestepsofthemethod'], ['1. First step of the method that we use', '1. First', 'stepofthemethod'],
  ] as const) assert.equal(markType(text, [run('em', label, '', after)]), text);
  assert.equal(markType('Pattern 1. An improper join leaves out records', [run('em', 'Pattern 1.', '', 'animproperjoin')]), '*Pattern 1*. An improper join leaves out records');
});

test('symbols a broken font names wrongly, or not at all, come back as math', () => {
  assert.equal(markType('Once a policy, ⇡, has been improved using $v$ to yield', [run('math', '⇡', 'onceapolicy', 'hasbeenimprovedusing', '\\pi')]), 'Once a policy, $\\pi$, has been improved using $v$ to yield');
  assert.equal(markType('called the discount rate , and it is fixed', [run('math', '', 'calledthediscountrate', 'anditisfixed', '\\gamma')]), 'called the discount rate $\\gamma$, and it is fixed');
  assert.equal(markType('The algorithm TD( ) only approximates it', [run('math', '', 'thealgorithmtd', 'onlyapproximatesit', '\\lambda')]), 'The algorithm TD($\\lambda$) only approximates it');
  assert.equal(markType('If in state s the agent acts', [run('math', 's', 'ifinstate', 'theagentacts', 's')]), 'If in state $s$ the agent acts');
  assert.equal(repairWords('A di↵erent eciency, o↵-line; $↵$ and `di↵erent` stay.', [['di↵erent', 'different'], ['eciency', 'efficiency']]), 'A different efficiency, off-line; $↵$ and `di↵erent` stay.');
  assert.equal(repairWords('An arrow ↵ alone', []), 'An arrow ↵ alone');
});

test('a framed algorithm gets its lines and indents back; prose that fills its frame stays one paragraph', () => {
  const text = 'Policy Evaluation Loop: $\\Delta \\gets 0$ Loop for each state $v \\gets V ( s )$ until small enough 2. Policy Improvement';
  const lines = [['Policy Evaluation', 1, 0.4], ['Loop:', 2.5, 0.2], ['0', 4, 0.3], ['Loop for each state', 4, 0.5], ['vV(s)', 5.5, 0.4], ['until small enough', 2.5, 0.5], ['2. Policy Improvement', 1, 0.4]] as const;
  const page = lines.map(([line, indent, end]) => ({ text: line, indent, end }));
  assert.deepEqual(breakLines(text, page).split('\n'), ['Policy Evaluation', '\u2003Loop:', '\u2003\u2003$\\Delta \\gets 0$', '\u2003\u2003Loop for each state', '\u2003\u2003\u2003$v \\gets V ( s )$', '\u2003until small enough', '2. Policy Improvement']);
  assert.equal(breakLines(text, page.map(line => ({ ...line, end: 0.95 }))), text);
  const beside = ['The objective in this task is to', 'maneuver a rod around some badly', 'placed obstacles within a small', 'work space to a goal position in', 'the fewest number of steps.'];
  assert.equal(breakLines(beside.join(' '), beside.map(line => ({ text: line, indent: 1, end: 0.5 }))), beside.join(' '), 'prose beside a figure');
  assert.equal(breakLines('Words of quite another passage that stands somewhere else.', page), 'Words of quite another passage that stands somewhere else.');
});
