import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleTranslation, blockContexts, bookGlossarySample, chapterHeadings, chapterProgress, chaptersFromOutline, displayTaggedMath, documentContext, documentOutline, exportFilename, exportLanguageTag, formatKeywordsText, formatTable, frameClasses, frontMatterRoles, glossarySample, inferChapters, isBlockTranslatable, isByline, isTranslatable, outlineChaptersByPage, parseTable, plainHeadingText, protect, repairLatex, restore, splitInlineAbstract, splitMath, splitRich, translatableBlocks, translationSegments, type DocumentBlock, type OutlineNode } from '../src/index.ts';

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
  assert.deepEqual(splitRich('我们提出*上下文验证*与__加粗__及 _italic_ 方法'), [
    { kind: 'text', value: '我们提出' },
    { kind: 'text', value: '上下文验证', em: true },
    { kind: 'text', value: '与' },
    { kind: 'text', value: '加粗', strong: true },
    { kind: 'text', value: '及 ' },
    { kind: 'text', value: 'italic', em: true },
    { kind: 'text', value: ' 方法' },
  ]);
  assert.deepEqual(splitRich('keep foo_bar_baz untouched'), [{ kind: 'text', value: 'keep foo_bar_baz untouched' }]);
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
    'ch-2': { translated: 2, total: 2, title: '第 1 章' },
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

test('exportFilename follows Immersive Translate naming (zh-CN-dual / zh-CN-mono / source)', () => {
  assert.equal(exportLanguageTag('zh-Hans'), 'zh-CN');
  assert.equal(exportLanguageTag('zh-Hant'), 'zh-TW');
  assert.equal(exportLanguageTag('ja'), 'ja');
  assert.equal(exportFilename('CLIP.pdf', 'zh-Hans', 'bilingual', 'pdf'), 'CLIP-zh-CN-dual.pdf');
  assert.equal(exportFilename('CLIP.pdf', 'zh-Hans', 'translated', 'pdf'), 'CLIP-zh-CN-mono.pdf');
  assert.equal(exportFilename('CLIP.pdf', 'zh-Hans', 'source', 'pdf'), 'CLIP-source.pdf');
  assert.equal(exportFilename('CLIP.pdf', 'zh-Hant', 'bilingual', 'html'), 'CLIP-zh-TW-dual.html');
  assert.equal(exportFilename('reading-notes.md', 'ja', 'bilingual', 'md'), 'reading-notes-ja-dual.md');
});

test('authors stay in the original, title-page notes are left out, and the text around them is translated', () => {
  const page = (id: string, type: DocumentBlock['type'], text: string, number = 1): DocumentBlock => ({ id, type, page: number, text, ...(type === 'heading' ? { level: id === 'title' ? 1 : 2 } : {}) });
  const abstract = `Existing models at every university and institute need data. ${'They are costly to label. '.repeat(12)}`;
  const marked = [
    page('title', 'heading', 'Cheap but Correct?'),
    page('a1', 'paragraph', '**Yang Han** Johns Hopkins University [y@jh.edu](mailto:y@jh.edu)'),
    page('a2', 'paragraph', 'Ada Lovelace, Alan Turing'),
    page('abs', 'heading', 'Abstract'), page('body', 'paragraph', abstract),
    page('n1', 'footnote', '\\*Equal contribution 1OpenAI, San Francisco, CA 94110, USA. Correspondence to: <a@openai.com>.'),
    page('n2', 'footnote', '1School of Computing, KAIST 2Department of Statistics, University of Oxford'),
    page('n3', 'footnote', '\\*Corresponding authors'),
    page('bold', 'paragraph', '**Key idea.** We compare two models.'), page('italic', 'paragraph', '*Setting.* We are given a schema.'),
    page('intro', 'heading', '1 Introduction', 2),
    page('n5', 'footnote', '2The authors of Spider, at Yale University, spent 450 hours on these checks.', 2),
    page('ack', 'paragraph', 'This work was supported by the Institute of Information, Korea.', 9),
  ];
  assert.deepEqual(translatableBlocks(marked).map(block => block.id), ['title', 'abs', 'body', 'bold', 'italic', 'intro', 'n5', 'ack']);
  assert.deepEqual(marked.filter((_, index) => frontMatterRoles(marked).get(index) === 'authors').map(block => block.id), ['a1', 'a2']);
  assert.deepEqual(marked.filter((_, index) => frontMatterRoles(marked).get(index) === 'ignored').map(block => block.id), ['n1', 'n2', 'n3']);

  // ACM journals: no Abstract heading.
  const journal = [
    page('title', 'heading', 'Automated Validating and Fixing'),
    page('a1', 'paragraph', '[YICUN YANG](https://orcid.org/0009-0004-5303-2599), Shanghai Jiao Tong University, China'),
    page('body', 'paragraph', abstract), page('n1', 'footnote', '∗Corresponding author (z@sjtu.edu.cn)'),
    // As older readings of the same page kept them.
    page('n2', 'paragraph', '∗Corresponding author (z@sjtu.edu.cn)'), page('n3', 'paragraph', 'Authors’ Contact Information: Yicun Yang, Shanghai Jiao Tong University, China.'),
    page('bold', 'paragraph', '**Key idea.** Each query is checked twice.'), page('intro', 'heading', '1 Introduction', 2),
  ];
  assert.deepEqual(translatableBlocks(journal).map(block => block.id), ['title', 'body', 'bold', 'intro']);

  // Anything not known to be a paper is translated in full.
  const letter = [page('title', 'heading', 'Welcome'), page('p', 'paragraph', 'Johns Hopkins University, Baltimore'), page('n', 'footnote', 'Department of History')];
  assert.deepEqual(translatableBlocks(letter), letter);
});

test('frontMatterRoles marks title, authors and Abstract heading only on paper-like openings', () => {
  const paper: DocumentBlock[] = [
    { id: '0', type: 'heading', level: 1, page: 1, text: 'Learning Transferable Visual Models From Natural Language Supervision' },
    { id: '1', type: 'paragraph', page: 1, text: '**Alec Radford** * 1 **Jong Wook Kim** * 1' },
    { id: '2', type: 'heading', level: 2, page: 1, text: 'Abstract' },
    { id: '3', type: 'paragraph', page: 1, text: 'State-of-the-art computer vision systems...' },
  ];
  assert.deepEqual([...frontMatterRoles(paper).entries()], [[0, 'title'], [1, 'authors'], [2, 'abstract']]);

  const inlineAbstract: DocumentBlock[] = [
    { id: '0', type: 'heading', level: 1, page: 1, text: 'Paper Title' },
    { id: '1', type: 'paragraph', page: 1, text: 'Alice Smith, Bob Jones' },
    { id: '2', type: 'paragraph', page: 1, text: 'Abstract. We study vision models.' },
    { id: '3', type: 'paragraph', page: 1, text: 'Keywords: Medical image segmentation · In-context learning.' },
    { id: '4', type: 'paragraph', page: 1, text: '⋆ A. Smith and B. Jones contributed equally. Corresponding authors: A. Smith.' },
  ];
  assert.deepEqual([...frontMatterRoles(inlineAbstract).entries()], [[0, 'title'], [1, 'authors'], [2, 'abstract-body'], [3, 'keywords'], [4, 'ignored']]);
  assert.deepEqual(translatableBlocks(inlineAbstract).map(b => b.id), ['0', '2', '3']);
  assert.equal(isBlockTranslatable(inlineAbstract[1]!, 'authors'), false);
  assert.equal(isBlockTranslatable(inlineAbstract[4]!, 'ignored'), false);
  assert.deepEqual(splitInlineAbstract('Abstract. We study vision models.', '摘要。我们研究视觉模型。'), {
    heading: 'Abstract',
    body: 'We study vision models.',
    translatedHeading: '摘要',
    translatedBody: '我们研究视觉模型。',
  });
  assert.equal(formatKeywordsText('Keywords: Medical image segmentation.'), '**Keywords:** Medical image segmentation.');
  assert.equal(formatKeywordsText('关键词：医学图像分割。'), '**关键词：**医学图像分割。');

  const multiAuthor: DocumentBlock[] = [
    { id: 'n', type: 'paragraph', page: 1, text: 'Provided proper attribution is provided, permission is granted.' },
    { id: 't', type: 'heading', level: 1, page: 1, text: 'Attention Is All You Need' },
    ...Array.from({ length: 8 }, (_, index) => ({ id: `a${index}`, type: 'paragraph' as const, page: 1, text: `Author ${index + 1}` })),
    { id: 'abs', type: 'heading', level: 2, page: 1, text: 'Abstract' },
    { id: 'body', type: 'paragraph', page: 1, text: 'The dominant sequence transduction models...' },
    { id: 'fn', type: 'footnote', page: 1, text: '\\*Equal contribution. Correspondence to: author@example.com' },
  ];
  assert.equal(frontMatterRoles(multiAuthor).get(0), 'ignored');
  assert.equal(frontMatterRoles(multiAuthor).get(1), 'title');
  assert.equal(frontMatterRoles(multiAuthor).get(9), 'authors');
  assert.equal(frontMatterRoles(multiAuthor).get(10), 'abstract');
  assert.equal(frontMatterRoles(multiAuthor).get(12), 'ignored');

  // ACM journals print the abstract without a heading.
  const journal: DocumentBlock[] = [
    { id: '0', type: 'heading', level: 1, page: 1, text: 'Automated Validating and Fixing of Text-to-SQL Translation' },
    { id: '1', type: 'paragraph', page: 1, text: '[YICUN YANG](https://orcid.org/0009-0004-5303-2599), Institute of Parallel and Distributed Systems, China' },
    { id: '2', type: 'paragraph', page: 1, text: 'HAIBO CHEN, Department of Computer Science, New York University, USA' },
    { id: '3', type: 'paragraph', page: 1, text: `State-of-the-art models at every university and institute rely on fine-tuning. ${'They need data. '.repeat(12)}` },
    { id: '4', type: 'paragraph', page: 1, text: 'CCS Concepts: Information systems.' },
    { id: '5', type: 'heading', level: 2, page: 2, text: '1 Introduction' },
  ];
  assert.deepEqual([...frontMatterRoles(journal).entries()], [[0, 'title'], [1, 'authors'], [2, 'authors']]);
  assert.equal(frontMatterRoles(journal.slice(0, 5)).size, 0, 'no Introduction: not known to be a paper');
  assert.equal(frontMatterRoles(journal.filter(block => block.id !== '1' && block.id !== '2')).size, 0, 'no author lines');

  const plainNote: DocumentBlock[] = [
    { id: '0', type: 'heading', level: 1, text: 'Reading across languages' },
    { id: '1', type: 'paragraph', text: 'A short markdown note without an abstract.' },
  ];
  assert.equal(frontMatterRoles(plainNote).size, 0);
});

const shape = (nodes: OutlineNode[]): unknown[] =>
  nodes.map((node) => ({ id: node.id, depth: node.depth, ...(node.children.length ? { children: shape(node.children) } : {}) }));

test('documentOutline groups flat parser headings into major chapters and collapsible subsections', () => {
  assert.equal(plainHeadingText('**2.4.** Choosing `CLIP` [model](https://example.com)'), '2.4. Choosing CLIP model');

  // Academic paper where MinerU emits level 2 for every section and subsection.
  const clipLike: DocumentBlock[] = [
    { id: 'title', type: 'heading', level: 1, page: 1, text: 'Learning Transferable Visual Models From Natural Language Supervision' },
    { id: 'authors', type: 'paragraph', page: 1, text: 'Alec Radford, Jong Wook Kim' },
    { id: 'abs', type: 'heading', level: 2, page: 1, text: 'Abstract' },
    { id: 'p0', type: 'paragraph', page: 1, text: 'State-of-the-art computer vision systems...' },
    { id: 's1', type: 'heading', level: 2, text: '1. Introduction and Motivating Work' },
    { id: 's2', type: 'heading', level: 2, text: '2. Approach' },
    { id: 's2_1', type: 'heading', level: 2, text: '2.1. Natural Language Supervision' },
    { id: 's2_4', type: 'heading', level: 2, text: '2.4. Choosing and Scaling a Model' },
    { id: 's2_5', type: 'heading', level: 2, text: '2.5. Training' },
    { id: 's3', type: 'heading', level: 2, text: '3. Experiments' },
    { id: 's3_1', type: 'heading', level: 2, text: '3.1. Zero-Shot Transfer' },
    { id: 's3_1_1', type: 'heading', level: 2, text: '3.1.1. Motivation' },
    { id: 's3_2', type: 'heading', level: 2, text: '3.2. Representation Learning' },
    { id: 'ref', type: 'heading', level: 2, text: 'References' },
    { id: 'app_a', type: 'heading', level: 2, text: 'A. Linear-probe evaluation' },
    { id: 'app_a1', type: 'heading', level: 2, text: 'A.1. Datasets' },
  ];
  assert.deepEqual(shape(documentOutline(clipLike)), [
    { id: 'title', depth: 0 },
    { id: 'abs', depth: 0 },
    { id: 's1', depth: 0 },
    {
      id: 's2', depth: 0, children: [
        { id: 's2_1', depth: 1 },
        { id: 's2_4', depth: 1 },
        { id: 's2_5', depth: 1 },
      ],
    },
    {
      id: 's3', depth: 0, children: [
        { id: 's3_1', depth: 1, children: [{ id: 's3_1_1', depth: 2 }] },
        { id: 's3_2', depth: 1 },
      ],
    },
    { id: 'ref', depth: 0 },
    { id: 'app_a', depth: 0, children: [{ id: 'app_a1', depth: 1 }] },
  ]);

  // Spaced numbering (LaTeX without dots), Markdown levels, IEEE Roman numerals and CJK chapters.
  const spaced: DocumentBlock[] = [
    { id: 'h1', type: 'heading', level: 2, text: '1 Introduction' },
    { id: 'h2', type: 'heading', level: 2, text: '2 Model Architecture' },
    { id: 'h2_1', type: 'heading', level: 2, text: '2.1 Attention' },
    { id: 'h3', type: 'heading', level: 2, text: '3 Conclusion' },
  ];
  assert.deepEqual(shape(documentOutline(spaced)), [
    { id: 'h1', depth: 0 },
    { id: 'h2', depth: 0, children: [{ id: 'h2_1', depth: 1 }] },
    { id: 'h3', depth: 0 },
  ]);

  const markdown: DocumentBlock[] = [
    { id: 'm1', type: 'heading', level: 1, text: 'Introduction' },
    { id: 'm2', type: 'heading', level: 2, text: 'Model Architecture' },
    { id: 'm3', type: 'heading', level: 3, text: 'Multi-Head Attention' },
  ];
  assert.deepEqual(shape(documentOutline(markdown)), [
    { id: 'm1', depth: 0, children: [{ id: 'm2', depth: 1, children: [{ id: 'm3', depth: 2 }] }] },
  ]);

  const ieee: DocumentBlock[] = [
    { id: 'r1', type: 'heading', level: 2, text: 'I. INTRODUCTION' },
    { id: 'r2', type: 'heading', level: 2, text: 'II. METHOD' },
    { id: 'r2a', type: 'heading', level: 2, text: 'A. Backbone' },
    { id: 'r2a1', type: 'heading', level: 2, text: '1) Encoder' },
    { id: 'r3', type: 'heading', level: 2, text: 'III. EXPERIMENTS' },
  ];
  assert.deepEqual(shape(documentOutline(ieee)), [
    { id: 'r1', depth: 0 },
    { id: 'r2', depth: 0, children: [{ id: 'r2a', depth: 1, children: [{ id: 'r2a1', depth: 2 }] }] },
    { id: 'r3', depth: 0 },
  ]);

  const chinese: DocumentBlock[] = [
    { id: 'c1', type: 'heading', level: 2, text: '第一章 引言' },
    { id: 'c1_1', type: 'heading', level: 2, text: '第一节 研究背景' },
    { id: 'c1_2', type: 'heading', level: 2, text: '第二节 主要贡献' },
    { id: 'c2', type: 'heading', level: 2, text: '第二章 实验结果' },
  ];
  assert.deepEqual(shape(documentOutline(chinese)), [
    { id: 'c1', depth: 0, children: [{ id: 'c1_1', depth: 1 }, { id: 'c1_2', depth: 1 }] },
    { id: 'c2', depth: 0 },
  ]);

  // Excerpt starting at 3.1 normalizes to root chapters and nests theorems underneath.
  const excerpt: DocumentBlock[] = [
    { id: 'doc', type: 'heading', level: 1, text: 'Fixed Horizon' },
    { id: 's31', type: 'heading', level: 2, text: '3.1 Setting' },
    { id: 'thm', type: 'heading', level: 4, text: 'Theorem 3.1: Adequacy of Markov policies' },
    { id: 's32', type: 'heading', level: 2, text: '3.2 Evaluation' },
  ];
  assert.deepEqual(shape(documentOutline(excerpt)), [
    { id: 'doc', depth: 0 },
    { id: 's31', depth: 0, children: [{ id: 'thm', depth: 1 }] },
    { id: 's32', depth: 0 },
  ]);

  // Numbers inside prose titles like "2.5x Speedup" or "A Survey" do not trigger false nesting.
  const nonNumbered: DocumentBlock[] = [
    { id: 'n1', type: 'heading', level: 2, text: 'A Survey of Vision Models' },
    { id: 'n2', type: 'heading', level: 2, text: '2.5x Speedup with Quantization' },
    { id: 'n3', type: 'heading', level: 2, text: '3.14159 Numerical Notes' },
  ];
  assert.deepEqual(shape(documentOutline(nonNumbered)), [
    { id: 'n1', depth: 0 },
    { id: 'n2', depth: 0 },
    { id: 'n3', depth: 0 },
  ]);
});

test('bylines name people, stay in the original and stay out of the outline', () => {
  const paragraph = (text: string) => ({ type: 'paragraph' as const, text });
  for (const text of ['Written by Tom Manshreck and Caitlin Sadowski', '**Edited by Lisa Carey**', 'By Hyrum Wright', 'by Titus Winters , Tom Manshreck , and Hyrum Wright',
    'Written and edited by Ludwig van Beethoven & Ana María López', 'By J. K. Rowling', 'Written by Alexander Neubeck and Ben St. John.', 'WRITTEN BY TIM O’REILLY', 'Curated by Titus Winters, Tom Manshreck & Hyrum Wright']) {
    assert.equal(isByline(paragraph(text)), true, text);
    assert.equal(isBlockTranslatable(paragraph(text)), false, text);
  }
  for (const text of ['By Business Segment', 'By Geographic Region', 'By Popular Demand', 'By default', 'By Design', 'By comparison, testing helps.', 'Written by the platform team', 'By Adam Smith. Published in 1776', 'Edited by hand']) {
    assert.equal(isByline(paragraph(text)), false, text);
    assert.equal(isBlockTranslatable(paragraph(text)), true, text);
  }
  assert.equal(isByline({ type: 'code', text: 'By Hyrum Wright' }), false);
  const heading = (id: string, text: string) => ({ id, type: 'heading' as const, text, level: 2 });
  const outline = documentOutline([
    heading('a', 'Ownership'), heading('b', 'By Hyrum Wright'), heading('c', '[3](https://example.com/ch09.html#ch01fn105-marker) [https://example.com/status/1](https://example.com/status/1)'),
    heading('d', '12 https://example.com/search/'), heading('e', '[12](https://example.com/ch16.html#ch01fn160-marker) See [Chapter 14](#ch14)'), heading('f', 'Code Review Benefits'),
  ]);
  assert.deepEqual(outline.map(node => node.text), ['Ownership', 'Code Review Benefits']);
});

test('a chapter takes its translated name from its heading once all of it is translated', () => {
  const block = (id: string, type: DocumentBlock['type'], text: string): DocumentBlock => ({ id, type, text, ...(type === 'heading' ? { level: 1 } : {}) });
  const blocks = [
    block('h1', 'heading', '**Chapter 1.** Code Review'), block('a1', 'paragraph', 'Written by Ada Lovelace'), block('p1', 'paragraph', 'Reviews catch mistakes.'),
    block('n2', 'heading', 'CHAPTER 2'), block('h2', 'heading', 'Testing'), block('p2', 'paragraph', 'Tests catch more.'),
    block('h3', 'heading', 'Builds'), block('p3', 'paragraph', 'Builds are quick.'),
    block('p4', 'paragraph', 'No heading here.'),
  ];
  const chapters = [
    { id: 'ch-1', title: 'Chapter 1. Code Review', startBlock: 0, endBlock: 3 }, { id: 'ch-2', title: 'Chapter 2: Testing', startBlock: 3, endBlock: 6 },
    { id: 'ch-3', title: 'Chapter 3 – Builds', startBlock: 6, endBlock: 8 }, { id: 'ch-4', title: 'Afterword', startBlock: 8, endBlock: 9 },
  ];
  assert.deepEqual(chapters.map(chapter => chapterHeadings(blocks, chapter)), [[0], [3, 4], [6], []]);
  const units = { h1: '第 1 章 代码审查', p1: '审查能发现错误。', n2: '第 2 章', h2: '测试', p2: '测试能发现更多。', h3: '构建', p4: '这里没有标题。' };
  assert.deepEqual(chapterProgress(blocks, chapters, units), {
    'ch-1': { translated: 2, total: 2, title: '第 1 章 代码审查' },
    'ch-2': { translated: 3, total: 3, title: '第 2 章 测试' },
    // Half done: it keeps its own name.
    'ch-3': { translated: 1, total: 2 },
    'ch-4': { translated: 1, total: 1 },
  });
});

test('inline code is a part of its own, literal inside', () => {
  assert.deepEqual(splitRich('Run `go *fmt* x_y` *now*'), [{ kind: 'text', value: 'Run ' }, { kind: 'text', value: 'go *fmt* x_y', code: true }, { kind: 'text', value: ' ' }, { kind: 'text', value: 'now', em: true }]);
  assert.deepEqual(splitRich('A lone ` stays'), [{ kind: 'text', value: 'A lone ` stays' }]);
});

test('headings show single symbols as characters in the contents, and leave formulas alone', () => {
  assert.equal(plainHeadingText('12.1 The $\\lambda$-return and $q_{*}$'), '12.1 The λ-return and q*');
  assert.equal(plainHeadingText('Costs of $\\frac{a}{b}$'), 'Costs of $\\frac{a}{b}$');
});

test('a translated algorithm keeps the indents of its source, line by line', () => {
  const block = { id: 'b', type: 'paragraph' as const, text: 'Loop:\n\u2003step\n\u2003\u2003inner' };
  assert.equal(assembleTranslation(block, new Map([['b', '循环：\n步骤\n 内层']])), '循环：\n\u2003步骤\n\u2003\u2003内层');
  assert.equal(assembleTranslation(block, new Map([['b', '循环：步骤 内层']])), '循环：步骤 内层');
});

test('neighbours in one box share a frame', () => {
  assert.deepEqual([{ box: 1 }, { box: 1 }, { box: 2 }, {}].map((_, index, blocks) => frameClasses(blocks, index)), ['boxed box-start', 'boxed box-end', 'boxed box-start box-end', '']);
});

test('a chapter numbered otherwise in the bookmarks than on its page has one name, numbered as its title', () => {
  const heading = (id: string, text: string) => ({ id, type: 'heading' as const, text }), prose = (id: string) => ({ id, type: 'paragraph' as const, text: 'Some text.' });
  const blocks = [heading('a', 'Part I: Tabular Solution Methods'), prose('b'), heading('c', 'Chapter 4'), heading('d', 'Dynamic Programming'), prose('e'), heading('f', '5'), heading('g', 'Part II: Tabular Solution Methods'), prose('h'), heading('i', 'Chapter 7'), heading('j', 'Bootstrapping'), prose('k')];
  const chapter = (title: string, startBlock: number, endBlock: number) => ({ id: title, title, startBlock, endBlock });
  const named = (title: string, start: number, end: number, units: Record<string, string>) => chapterProgress(blocks, [chapter(title, start, end)], { b: '文', e: '文', h: '文', k: '文', c: '第 4 章', f: '5', i: '第 7 章', ...units })[title]!.title;
  assert.deepEqual(chapterHeadings(blocks, chapter('I Tabular Solution Methods', 0, 2)), [0]);
  assert.deepEqual(chapterHeadings(blocks, chapter('Dynamic Programming', 2, 5)), [2, 3], 'the line "Chapter 4" belongs to the name below it');
  assert.deepEqual(chapterHeadings(blocks, chapter('4 Dynamic Programming', 2, 5)), [2, 3]);
  // Another number or another name is another heading.
  assert.deepEqual(chapterHeadings(blocks, chapter('III Tabular Solution Methods', 0, 2)), []);
  assert.deepEqual(chapterHeadings(blocks, chapter('I Approximate Solution Methods', 0, 2)), []);

  assert.equal(named('I Tabular Solution Methods', 0, 2, { a: '第一部分：表格型求解方法' }), 'I 表格型求解方法');
  assert.equal(named('I Tabular Solution Methods', 0, 2, { a: 'Parte I: Métodos tabulares' }), 'I Métodos tabulares');
  assert.equal(named('I Tabular Solution Methods', 0, 2, { a: '表の解法' }), '表の解法', 'a label that cannot be told is not doubled');
  assert.equal(named('Dynamic Programming', 2, 5, { d: '动态规划' }), '动态规划');
  assert.equal(named('4 Dynamic Programming', 2, 5, { d: '动态规划' }), '4 动态规划');
});
