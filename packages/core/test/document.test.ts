import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleTranslation, blockContexts, bookGlossarySample, chapterProgress, chaptersFromOutline, displayTaggedMath, documentContext, formatTable, glossarySample, inferChapters, isTranslatable, outlineChaptersByPage, parseTable, protect, repairLatex, restore, splitMath, splitRich, translationSegments, type DocumentBlock } from '../src/index.ts';

const table: DocumentBlock = { id: 't', type: 'table', text: formatTable([['Model', 'Size (#params)', 'Success Rate (%)'], ['CodeGen | multi', '16B', '50.20 ± 0.12'], ['prior only', '2B', '$N = 4$']]) };

test('tables round-trip escaped pipes for rendering without being sent for translation', () => {
  assert.deepEqual(parseTable(table.text), [['Model', 'Size (#params)', 'Success Rate (%)'], ['CodeGen | multi', '16B', '50.20 ± 0.12'], ['prior only', '2B', '$N = 4$']]);
  assert.equal(isTranslatable(table), false);
  assert.deepEqual(translationSegments(table), []);
  const paragraph: DocumentBlock = { id: 'p', type: 'paragraph', text: 'Hello.' };
  assert.deepEqual(translationSegments(paragraph), [{ id: 'p', text: 'Hello.' }]);
  assert.equal(assembleTranslation(paragraph, new Map([['p', '你好。']])), '你好。');
  assert.equal(assembleTranslation(paragraph, new Map()), undefined);
});

test('figures, formulas, code, tables and references are never sent for translation', () => {
  for (const type of ['figure', 'formula', 'code', 'table', 'reference'] as const) {
    assert.equal(isTranslatable({ type }), false);
    assert.deepEqual(translationSegments({ id: 'x', type, text: 'E = mc^2' }), []);
  }
  for (const type of ['heading', 'paragraph', 'list', 'caption', 'footnote'] as const) {
    assert.equal(isTranslatable({ type }), true);
    assert.deepEqual(translationSegments({ id: 'x', type, text: 'Body text.' }), [{ id: 'x', text: 'Body text.' }]);
  }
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

test('glossary sample combines title, abstract, section headings and opening prose within budget', () => {
  const blocks: DocumentBlock[] = [
    { id: '1', type: 'heading', text: 'Limits of RLVR', level: 1 },
    { id: '2', type: 'heading', text: 'Abstract', level: 2 },
    { id: '3', type: 'paragraph', text: 'We study base model reasoning boundaries.' },
    { id: '4', type: 'heading', text: '1. Introduction', level: 2 },
    { id: '5', type: 'paragraph', text: 'Chain-of-thought sampling improves pass@k.' },
    { id: '6', type: 'heading', text: '2. Method', level: 2 },
    { id: '7', type: 'reference', text: '[1] Ignored citation.' },
  ];
  const sample = glossarySample(blocks, 'paper.pdf');
  assert.match(sample, /Title: Limits of RLVR/);
  assert.match(sample, /Abstract: We study base model reasoning boundaries\./);
  assert.match(sample, /- 1\. Introduction/);
  assert.match(sample, /- 2\. Method/);
  assert.match(sample, /Chain-of-thought sampling improves pass@k\./);
  assert.equal(sample.includes('Ignored citation'), false);
  assert.ok(glossarySample(blocks, 'paper.pdf', 80).length <= 80);
});

test('block contexts carry active section and preceding body prose across figures without resetting on captions', () => {
  const blocks: DocumentBlock[] = [
    { id: 't', type: 'heading', text: 'Main Paper Title', level: 1 },
    { id: 'h1', type: 'heading', text: '1. Introduction', level: 2 },
    { id: 'p1', type: 'paragraph', text: 'In contrast to approaches relying on human-curated' },
    { id: 'f1', type: 'figure', text: '', asset: 'figure-1.jpg' },
    { id: 'c1', type: 'caption', text: 'Figure 1: A very long caption that sits between halves of a split paragraph.' },
    { id: 'p2', type: 'paragraph', text: 'annotations, RLVR optimizes directly with verifiable rewards.' },
    { id: 'h2', type: 'heading', text: '2. Method', level: 2 },
    { id: 'p3', type: 'paragraph', text: 'We formulate the policy gradient objective.' },
    { id: 'r1', type: 'reference', text: '[1] Author. Title.' },
  ];
  const contexts = blockContexts(blocks);
  assert.equal(contexts.t, undefined);
  assert.equal(contexts.h1, undefined);
  assert.equal(contexts.p1, 'Section: 1. Introduction');
  assert.equal(contexts.c1, 'Section: 1. Introduction\nPreceding text: In contrast to approaches relying on human-curated');
  // The continuation after Figure 1 still sees p1, not just the intervening caption.
  assert.equal(contexts.p2, 'Section: 1. Introduction\nPreceding text: In contrast to approaches relying on human-curated');
  // Entering a new section resets the preceding prose.
  assert.equal(contexts.p3, 'Section: 2. Method');
  assert.equal(contexts.r1, undefined);
});

test('restore keeps adjacent inline math and code spans separated when translation drops whitespace', () => {
  const source = 'Library $\\mathcal{B}^{(t)} =$ $\\{s_j\\}$, where $\\kappa_j$ is a tag, using `foo` `bar`.';
  const masked = protect(source);
  const translated = '技能库⟪OIT_0⟫⟪OIT_1⟫，其中⟪OIT_2⟫是标签，使用⟪OIT_3⟫⟪OIT_4⟫。';
  const restored = restore(translated, masked);
  assert.equal(restored, '技能库$\\mathcal{B}^{(t)} =$ $\\{s_j\\}$，其中$\\kappa_j$是标签，使用`foo` `bar`。');
  // Every inline math segment parses cleanly without collapsing into a stray $$ delimiter.
  const mathParts = splitMath(restored).filter(part => part.kind === 'math');
  assert.deepEqual(mathParts, [
    { kind: 'math', value: '\\mathcal{B}^{(t)} =', display: false },
    { kind: 'math', value: '\\{s_j\\}', display: false },
    { kind: 'math', value: '\\kappa_j', display: false },
  ]);
});

test('chaptersFromOutline maps textbook parts and chapters onto page-indexed blocks with front matter', () => {
  const blocks: DocumentBlock[] = [
    { id: 'b0', type: 'heading', text: 'Statistical Learning', level: 1, page: 1 },
    { id: 'b1', type: 'paragraph', text: 'Preface text before chapter one.', page: 2 },
    { id: 'b2', type: 'heading', text: 'Chapter 1: Foundations', level: 1, page: 5 },
    { id: 'b3', type: 'paragraph', text: 'Definition 1.1: A hypothesis class is a set of functions.', page: 5 },
    { id: 'b4', type: 'heading', text: 'Chapter 2: Convexity', level: 1, page: 20 },
    { id: 'b5', type: 'paragraph', text: 'Theorem 2.1: Every local minimum of a convex function is global.', page: 21 },
  ];
  const chapters = chaptersFromOutline(blocks, [
    { title: 'Part I: Theory', page: 5, level: 1 },
    { title: 'Chapter 1: Foundations', page: 5, level: 2 },
    { title: 'Chapter 2: Convexity', page: 20, level: 2 },
  ]);
  assert.ok(chapters);
  assert.deepEqual(chapters.map(c => [c.id, c.title, c.startBlock, c.endBlock, c.startPage, c.endPage]), [
    ['ch-1', 'Statistical Learning', 0, 2, 1, 2],
    ['ch-2', 'Chapter 1: Foundations', 2, 4, 5, 5],
    ['ch-3', 'Chapter 2: Convexity', 4, 6, 20, 21],
  ]);
  assert.deepEqual(chapterProgress(blocks, chapters, { b0: '统计学习', b2: '第 1 章', b3: '定义 1.1' }), {
    'ch-1': { translated: 1, total: 2 },
    'ch-2': { translated: 2, total: 2 },
    'ch-3': { translated: 0, total: 2 },
  });
});

test('inferChapters leaves short papers alone, detects chapter headings, and feeds chapter context and book glossary', () => {
  const paper: DocumentBlock[] = [
    { id: '1', type: 'heading', text: 'Short Note', level: 1 },
    { id: '2', type: 'paragraph', text: 'One paragraph.' },
  ];
  assert.equal(inferChapters(paper), undefined);
  const forced = inferChapters(paper, { force: true, name: 'note.md' });
  assert.equal(forced?.length, 1);

  const textbook: DocumentBlock[] = [
    { id: 'h1', type: 'heading', text: 'Chapter 1 Probability', level: 1 },
    { id: 's1', type: 'heading', text: '1.1 Sample Spaces', level: 2 },
    { id: 'p1', type: 'paragraph', text: 'Definition 1.1: A random variable maps outcomes in the sample space to real numbers.' },
    { id: 'h2', type: 'heading', text: 'Chapter 2 Markov Chains', level: 1 },
    { id: 'p2', type: 'paragraph', text: 'Theorem 2.1: An irreducible aperiodic finite Markov chain converges to a unique stationary distribution.' },
  ];
  const chapters = inferChapters(textbook);
  assert.ok(chapters && chapters.length === 2);
  const contexts = blockContexts(textbook, 220, chapters);
  assert.equal(contexts.p1, 'Chapter: Chapter 1 Probability\nSection: 1.1 Sample Spaces');
  assert.equal(contexts.p2, 'Chapter: Chapter 2 Markov Chains');
  const sample = bookGlossarySample(textbook, 'prob.pdf', chapters, { title: 'Probability Textbook', author: 'A. Author' });
  assert.match(sample, /Title: Probability Textbook \(A\. Author\)/);
  assert.match(sample, /- Chapter 1 Probability/);
  assert.match(sample, /- Chapter 2 Markov Chains/);
  assert.match(sample, /Theorem 2\.1/);
});

test('outlineChaptersByPage keeps leaf-section chapters whole while expanding Part containers with chapter children', () => {
  const outline = [
    { title: 'Preface', page: 13, level: 1 },
    { title: '1 Introduction', page: 23, level: 1, hasChildren: true },
    { title: '1.1 Reinforcement Learning', page: 23, level: 2 },
    { title: '1.2 Examples', page: 26, level: 2 },
    { title: 'I Tabular Solution Methods', page: 45, level: 1, hasChildren: true },
    { title: '2 Multi-armed Bandits', page: 47, level: 2, hasChildren: true },
    { title: '2.1 A k-armed Bandit Problem', page: 47, level: 3 },
    { title: '3 Finite Markov Decision Processes', page: 69, level: 2, hasChildren: true },
    { title: '4 Dynamic Programming', page: 95, level: 2, hasChildren: true },
    { title: 'References', page: 503, level: 1 },
  ];
  const chapters = outlineChaptersByPage(outline, 548);
  assert.ok(chapters);
  assert.deepEqual(chapters.map(c => [c.id, c.title, c.startPage, c.endPage, c.parsed]), [
    ['ch-1', 'Front Matter', 1, 12, false],
    ['ch-2', 'Preface', 13, 22, false],
    ['ch-3', '1 Introduction', 23, 44, false],
    ['ch-4', 'I Tabular Solution Methods', 45, 46, false],
    ['ch-5', '2 Multi-armed Bandits', 47, 68, false],
    ['ch-6', '3 Finite Markov Decision Processes', 69, 94, false],
    ['ch-7', '4 Dynamic Programming', 95, 502, false],
    ['ch-8', 'References', 503, 548, false],
  ]);
});
