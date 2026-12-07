import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleTranslation, displayTaggedMath, documentContext, emphasisPairs, formatTable, isTranslatable, parseTable, repairLatex, splitMath, splitRich, translationSegments, type DocumentBlock } from '../src/index.ts';

const table: DocumentBlock = { id: 't', type: 'table', text: formatTable([['Model', 'Size (#params)', 'Success Rate (%)'], ['CodeGen | multi', '16B', '50.20 ± 0.12'], ['prior only', '2B', '$N = 4$']]) };

test('tables round-trip escaped pipes and translate only cells with words', () => {
  assert.deepEqual(parseTable(table.text), [['Model', 'Size (#params)', 'Success Rate (%)'], ['CodeGen | multi', '16B', '50.20 ± 0.12'], ['prior only', '2B', '$N = 4$']]);
  assert.deepEqual(translationSegments(table).map(segment => segment.text), ['Model', 'Size (#params)', 'Success Rate (%)', 'CodeGen | multi', 'prior only']);
  const results = new Map(translationSegments(table).map(segment => [segment.id, `[${segment.text}]`]));
  assert.deepEqual(parseTable(assembleTranslation(table, results)!), [['[Model]', '[Size (#params)]', '[Success Rate (%)]'], ['[CodeGen | multi]', '16B', '50.20 ± 0.12'], ['[prior only]', '2B', '$N = 4$']]);
  results.delete(translationSegments(table)[0]!.id);
  assert.equal(assembleTranslation(table, results), undefined, 'a table is saved only when every cell succeeded');
});

test('table cells holding only names, numbers or math are not translated', () => {
  const names: DocumentBlock = { id: 'n', type: 'table', text: formatTable([
    ['Model', 'Context type', 'Success Rate (%)'],
    ['SantaCoder', 'prior', '39.51 ± 0.12'],
    ['CodeT5-base (FT)', 'post+prior', '0.22B'],
    ['NT-Prior-Last', 'StarCoderBase', 'RepoFusion (N = 4, l = 512)'],
    ['Pretrained', 'without Surrounding Context', 'BM25'],
  ]) };
  assert.deepEqual(translationSegments(names).map(segment => segment.text), ['Model', 'Context type', 'Success Rate (%)', 'prior', 'post+prior', 'Pretrained', 'without Surrounding Context']);
});

test('figures, formulas and code are never sent for translation', () => {
  for (const type of ['figure', 'formula', 'code'] as const) {
    assert.equal(isTranslatable({ type }), false);
    assert.deepEqual(translationSegments({ id: 'x', type, text: 'E = mc^2' }), []);
  }
  assert.deepEqual(translationSegments({ id: 'p', type: 'reference', text: '[1] A. Author. A title.' }), [{ id: 'p', text: '[1] A. Author. A title.' }]);
});

test('inline and display math are split from prose, prices are not', () => {
  assert.deepEqual(splitMath('Let $k = \\lceil L/l \\rceil$ and $$\\sum_i x_i$$ cost $5 or $10.'), [
    { kind: 'text', value: 'Let ' }, { kind: 'math', value: 'k = \\lceil L/l \\rceil', display: false },
    { kind: 'text', value: ' and ' }, { kind: 'math', value: '\\sum_i x_i', display: true }, { kind: 'text', value: ' cost $5 or $10.' },
  ]);
});

test('a numbered equation a parser left inline is display math', () => {
  const text = 'we use $|\\max_a \\phi - \\max_a \\psi| \\leq \\max_a |\\phi - \\psi| \\tag{5.6}$ for any $\\phi, \\psi$.';
  assert.deepEqual(splitMath(text), [
    { kind: 'text', value: 'we use ' }, { kind: 'math', value: '|\\max_a \\phi - \\max_a \\psi| \\leq \\max_a |\\phi - \\psi| \\tag{5.6}', display: true },
    { kind: 'text', value: ' for any ' }, { kind: 'math', value: '\\phi, \\psi', display: false }, { kind: 'text', value: '.' },
  ]);
  assert.equal(displayTaggedMath(text), 'we use $$|\\max_a \\phi - \\max_a \\psi| \\leq \\max_a |\\phi - \\psi| \\tag{5.6}$$ for any $\\phi, \\psi$.');
  assert.deepEqual(splitMath('$x \\tag*{A}$'), [{ kind: 'math', value: 'x \\tag*{A}', display: true }]);
});

test('LaTeX slips from parsers and models are mended before drawing', () => {
  assert.equal(repairLatex('(T_\\pi_k v^{\\pi_k} - T_\\pi_k v_k)'), '(T_{\\pi_k} v^{\\pi_k} - T_{\\pi_k} v_k)');
  assert.equal(repairLatex('x^\\star^2 + y_\\mu_{ij}'), 'x^{\\star^2} + y_{\\mu_{ij}}');
  assert.equal(repairLatex('v^{\\pi} \\leq \\hat{v}\\'), 'v^{\\pi} \\leq \\hat{v}');
  // Valid LaTeX is left alone: a sub- and superscript together, and a line break.
  for (const valid of ['x^\\star_k', 'T_{\\pi_k}', 'a \\\\', '\\alpha_i']) assert.equal(repairLatex(valid), valid);
  // Math a parser wrapped in escaped dollars is math; an escaped price is not.
  assert.deepEqual(splitMath('Step 1: \\$v^{\\pi} \\leq \\hat{v}\\$ for all. It costs \\$5 or \\$10.'), [
    { kind: 'text', value: 'Step 1: ' }, { kind: 'math', value: 'v^{\\pi} \\leq \\hat{v}', display: false },
    { kind: 'text', value: ' for all. It costs \\$5 or \\$10.' },
  ]);
});

test('Markdown bold, italic and escapes from a parser become formatting and plain characters', () => {
  assert.deepEqual(splitRich('**RQ1: Efficacy.** How well do they do?'), [
    { kind: 'text', value: 'RQ1: Efficacy.', strong: true }, { kind: 'text', value: ' How well do they do?' },
  ]);
  assert.deepEqual(splitRich('We address **RQ1** by *applying* tools.'), [
    { kind: 'text', value: 'We address ' }, { kind: 'text', value: 'RQ1', strong: true }, { kind: 'text', value: ' by ' },
    { kind: 'text', value: 'applying', em: true }, { kind: 'text', value: ' tools.' },
  ]);
  // Bold text may hold a formula; the formula is drawn bold with it.
  assert.deepEqual(splitRich('**Let $x$ be fixed.**'), [
    { kind: 'text', value: 'Let ', strong: true }, { kind: 'math', value: 'x', display: false, strong: true }, { kind: 'text', value: ' be fixed.', strong: true },
  ]);
  assert.deepEqual(splitRich('***Both*** here'), [{ kind: 'text', value: 'Both', strong: true, em: true }, { kind: 'text', value: ' here' }]);
  // Escapes show their character; Chinese text right after the closing marks still closes them.
  assert.deepEqual(splitRich('search\\_method\\_in\\_class, (EditCode)\\*, \\~15% and \\$5'), [{ kind: 'text', value: 'search_method_in_class, (EditCode)*, ~15% and $5' }]);
  assert.deepEqual(splitRich('**RQ1：效能。**最先进的'), [{ kind: 'text', value: 'RQ1：效能。', strong: true }, { kind: 'text', value: '最先进的' }]);
  // Web and mail links become links; other brackets, and brackets inside math, stay as written.
  assert.deepEqual(splitRich('[Leonhard Applis](https://orcid.org/0000-0002-4341-8840) and [Nan\\_J](mailto:n@x.org)'), [
    { kind: 'text', value: 'Leonhard Applis', href: 'https://orcid.org/0000-0002-4341-8840' }, { kind: 'text', value: ' and ' },
    { kind: 'text', value: 'Nan_J', href: 'mailto:n@x.org' },
  ]);
  assert.deepEqual(splitRich('see [a](javascript:alert(1)) and [b](s)'), [{ kind: 'text', value: 'see [a](javascript:alert(1)) and [b](s)' }]);
  assert.deepEqual(splitRich('so $[T^{*}v](s)$ holds'), [{ kind: 'text', value: 'so ' }, { kind: 'math', value: '[T^{*}v](s)', display: false }, { kind: 'text', value: ' holds' }]);
  // Stars that are not emphasis stay as written.
  for (const plain of ['5*3*2 = 30', 'a * b * c', 'one ** unmatched', '**** rule', 'p < 0.05*']) assert.deepEqual(splitRich(plain), [{ kind: 'text', value: plain }]);
});

test('stars beside Chinese, Japanese or Korean letters show as written, as they always have', () => {
  for (const plain of [
    '体积=长*宽*高', '原告王*明与被告李*华', '张三*和李四*对本文贡献相同。', '당첨자: 김*수, 이*영, 박*호', '长*3*宽', 'BERT*模型*很好',
    '张三*（通讯作者），李四*，王五', '姓名*（必填）、电话*（必填）', '体积=（长+宽）*2*高', '面积=长*a*高', '总价=单价*（1+税率）*数量',
    '原告张*（化名）与被告李*（化名）', '피해자 김*(30)씨와 이*(25)씨', '《红楼梦》*和《水浒传》*都是名著', '“预训练”*一词与“微调”*一词',
    '田中*「部長」と鈴木*「課長」', '张三*[1]，李四*[2]', '王*（男）。后来*', '金额=单价*(1+税率)*数量', '这个*Transformer*模型',
  ]) assert.deepEqual(splitRich(plain), [{ kind: 'text', value: plain }]);
  assert.deepEqual(splitRich('金额=单价*$n$*数量'), [{ kind: 'text', value: '金额=单价*' }, { kind: 'math', value: 'n', display: false }, { kind: 'text', value: '*数量' }]);
});

test('long runs of brackets, marks and escaped dollars are read in linear time', () => {
  const started = performance.now();
  for (const text of ['['.repeat(100_000), '**a** $x$ '.repeat(10_000), '*a '.repeat(25_000) + 'b** '.repeat(25_000), '*\\$' + '\\a'.repeat(50_000)]) { splitRich(text); emphasisPairs(text); }
  assert.ok(performance.now() - started < 1000);
});

test('emphasis pairs are the stars splitRich turns into bold and italic, by offset', () => {
  const pair = (open: number, close: number, length: number, openRun = [open, open + length], closeRun = [close, close + length]) => ({
    open: { start: open, end: open + length }, close: { start: close, end: close + length },
    openRun: { start: openRun[0]!, end: openRun[1]! }, closeRun: { start: closeRun[0]!, end: closeRun[1]! },
  });
  assert.deepEqual(emphasisPairs('**Ashish Vaswani**∗ Google'), [pair(0, 16, 2)]);
  // `***` opens bold then italic; a lone star, an escaped one and stars in math have no pair.
  assert.deepEqual(emphasisPairs('***Both*** $a*b$ *x \\*y*'), [pair(0, 8, 2, [0, 3], [7, 10]), pair(2, 7, 1, [0, 3], [7, 10]), pair(17, 23, 1)]);
  for (const plain of ['5*3*2 = 30', 'a * b * c', '**** rule', '[**x**](https://x.org)']) assert.deepEqual(emphasisPairs(plain), []);
});

test('document context carries the title and abstract only', () => {
  const blocks: DocumentBlock[] = [
    { id: '1', type: 'heading', text: 'RepoFusion: Training Code Models', level: 1 },
    { id: '2', type: 'paragraph', text: 'Authors and affiliations' },
    { id: '3', type: 'heading', text: 'Abstract', level: 2 },
    { id: '4', type: 'paragraph', text: 'We propose   RepoFusion.' },
    { id: '5', type: 'paragraph', text: 'Body text.' },
  ];
  assert.equal(documentContext(blocks, 'paper.pdf'), 'Title: RepoFusion: Training Code Models\nAbstract: We propose RepoFusion.');
  assert.equal(documentContext([], 'notes.md'), 'Title: notes.md');
});
