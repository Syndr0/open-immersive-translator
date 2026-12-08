import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutBlocks, type PdfPage, type PdfTextItem } from '../src/pdf-text.ts';

const item = (str: string, x: number, y: number, size = 10, width = str.length * size * 0.5): PdfTextItem => ({ str, transform: [size, 0, 0, size, x, y], width, height: size });
const page = (items: PdfTextItem[]): PdfPage => ({ width: 612, height: 792, items });
const lines = (texts: string[], x: number, top: number, size = 10, pitch = 12) => texts.map((text, index) => item(text, x, top - index * pitch, size));
/** Justified lines between x0 and x1 (the text's edges, 72 and 540, by default): all but the last reach x1. */
const justified = (texts: string[], top: number, size = 10, pitch = 12, x0 = 72, x1 = 540) => texts.map((text, index) => item(text, x0, top - index * pitch, size, index < texts.length - 1 ? x1 - x0 : undefined));
/** A line in a monospaced font, as PDF.js reports code. */
const code = (str: string, x: number, y: number, size = 9): PdfTextItem => ({ ...item(str, x, y, size), mono: true });
/** A footnote line as LaTeX sets it: the mark at 6pt, raised 3.3 over 8pt text and flush against it. */
const note = (mark: string, text: string, y: number) => [item(mark, 80, y + 3.3, 6), item(text, 83, y, 8)];
/** Body text: enough of it that its size, 10, is the page's main one. */
const prose = [
  'Bilingual reading tools place a translation next to each paragraph of',
  'the original. They depend on knowing where paragraphs begin and end,',
  'which a PDF does not record: its text layer is a list of positioned',
  'lines, and type size is one of the few hints about structure it keeps.',
];

test('headings, hyphenation, page numbers, rotated banners and cross-page paragraphs', () => {
  const first = page([
    item('A Study of Reading', 150, 720, 17),
    ...lines(['1 Introduction'], 72, 680),
    ...lines(['Large models of code are signifi-', 'cantly better with context. They', 'struggle with unseen and private'], 72, 660),
    item('9', 300, 30),
    { str: 'arXiv:2306.10998v1 [cs.LG]', transform: [0, 10, -10, 0, 20, 400], width: 200, height: 10 },
  ]);
  const second = page([...lines(['repositories, as shown below.'], 72, 720), item('10', 300, 30)]);
  const blocks = layoutBlocks([first, second]);
  assert.deepEqual(blocks.map(block => [block.type, block.level ?? null, block.text]), [
    ['heading', 1, 'A Study of Reading'],
    ['heading', 2, '1 Introduction'],
    ['paragraph', null, 'Large models of code are significantly better with context. They struggle with unseen and private repositories, as shown below.'],
  ]);
});

test('two columns read left before right, and a sentence continues into the next column', () => {
  const blocks = layoutBlocks([page([
    ...lines(['Right column starts afresh.', 'It has two lines.'], 320, 700),
    ...lines(['Left column paragraph begins', 'and is not finished at the'], 72, 700),
    ...lines(['First left paragraph.'], 72, 740),
    ...lines(['bottom, so it continues here.'], 320, 760),
  ])]);
  assert.deepEqual(blocks.map(block => block.text), [
    'First left paragraph.',
    'Left column paragraph begins and is not finished at the bottom, so it continues here.',
    'Right column starts afresh. It has two lines.',
  ]);
});

test('captions keep sub-items; lists, references and footnotes are separate blocks', () => {
  const blocks = layoutBlocks([page([
    ...lines(['Figure 1: A caption that runs', '(d) with a sub-item.'], 72, 700),
    ...lines(['• First bullet point.', '• Second bullet point.'], 72, 640, 10, 18),
    ...lines(['References'], 72, 580),
    ...lines(['[1] A. Author. A paper title.', 'Venue, 2020.', '[2] B. Author. Another one.'], 72, 560),
    item('1 https://example.com/footnote', 72, 80, 8),
  ])]);
  assert.deepEqual(blocks.map(block => [block.type, block.marker ?? null, block.text]), [
    ['caption', null, 'Figure 1: A caption that runs (d) with a sub-item.'],
    ['list', '•', 'First bullet point.'],
    ['list', '•', 'Second bullet point.'],
    ['heading', null, 'References'],
    ['reference', null, '[1] A. Author. A paper title. Venue, 2020.'],
    ['reference', null, '[2] B. Author. Another one.'],
    ['footnote', null, '1 https://example.com/footnote'],
  ]);
});

test('small text that is clearly prose stays one block, and a footnote stays apart from it', () => {
  const blocks = layoutBlocks([page([
    ...lines(['Abstract'], 280, 720),
    // An abstract one point smaller than the body, justified within an indent on each side.
    ...justified(['We study how readers move between a source text and its translation when', 'both are shown as aligned paragraphs, and find that sentence boundaries', 'matter more than layout.'], 702, 9, 11, 100, 512),
    ...lines(['1 Introduction'], 72, 650),
    ...justified(prose, 630), ...justified(prose, 570),
    // A small caption whose first line reaches the right edge, and a footnote right under it.
    ...justified(['Figure 1: The reader with the translation under each source paragraph, as it', 'appears on a wide screen.'], 230, 9, 11),
    ...lines(['1 Readers were students of two universities.'], 72, 197, 8),
  ])]);
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['heading', 'Abstract'],
    ['paragraph', 'We study how readers move between a source text and its translation when both are shown as aligned paragraphs, and find that sentence boundaries matter more than layout.'],
    ['heading', '1 Introduction'],
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
    ['caption', 'Figure 1: The reader with the translation under each source paragraph, as it appears on a wide screen.'],
    ['footnote', '1 Readers were students of two universities.'],
  ]);
});

test('footnotes that follow one another are separate blocks', () => {
  const blocks = layoutBlocks([page([
    ...lines(prose, 72, 400),
    // LaTeX raises each mark and sets it smaller, flush against the footnote's text.
    item('∗', 80, 133.3, 6), item('Equal contribution.', 83, 130, 8),
    item('1', 80, 123.8, 6), item('We trained on a cluster with', 83, 120.5, 8),
    item('8 NVIDIA A100 GPUs.', 72, 111, 8),
    item('2', 80, 104.8, 6), item('https://example.com/survey', 83, 101.5, 8),
  ])]);
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['footnote', '∗Equal contribution.'],
    // "8" is not the number after 1, so that line carries on the first footnote.
    ['footnote', '1We trained on a cluster with 8 NVIDIA A100 GPUs.'],
    ['footnote', '2https://example.com/survey'],
  ]);
});

test('small references at the bottom of a page are references, a line with a label starts afresh, and one that runs onto the next page is rejoined', () => {
  const blocks = layoutBlocks([
    page([
      ...lines(prose, 72, 400),
      ...lines(['References'], 72, 320),
      ...lines(['[1] A. Author. Reading in two languages. In', 'Proceedings of a Workshop, 2020.', '[2] B. Author. Paragraph recovery from text, a'], 72, 190, 9, 11),
      // A footnote with a mark is still one, even among the references.
      item('3 The appendix follows.', 72, 100, 8),
    ]),
    page(lines(['study of layouts. Journal of Layout, 2021.', '[3] C. Author. Venue, 2022.'], 72, 720, 9, 11)),
  ]);
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['heading', 'References'],
    // A small line that opens with a label, like an entry of a list, does not take the next line in, as on main.
    ['reference', '[1] A. Author. Reading in two languages. In'],
    ['reference', 'Proceedings of a Workshop, 2020.'],
    ['footnote', '3 The appendix follows.'],
    ['reference', '[2] B. Author. Paragraph recovery from text, a study of layouts. Journal of Layout, 2021.'],
    ['reference', '[3] C. Author. Venue, 2022.'],
  ]);
});

test('a small caption goes on to its own next lines but not into the table under it', () => {
  const blocks = layoutBlocks([page([
    ...justified(prose, 700),
    ...justified(prose, 640),
    // One centred line of caption, and the table 13.5pt under it in the same 9pt type, one item per row.
    item('Table 1: Accuracy on three benchmarks.', 220, 590, 9),
    item('Model MNLI SST-2', 150, 576.5, 9), item('BERT 84.6 93.5', 150, 566.5, 9),
    // A caption whose first line reaches the edge goes on to its second.
    item('Table 2: Accuracy again, with a caption long enough that it needs a', 72, 530, 9, 468),
    item('second line.', 72, 519, 9),
    item('Model QQP', 150, 505.5, 9),
    item('Figure 3: Accuracy against model size for the three datasets we study, with', 72, 470, 9, 468),
    item('error bars over five seeds.', 72, 459, 9),
  ])]);
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
    ['caption', 'Table 1: Accuracy on three benchmarks.'],
    ['paragraph', 'Model MNLI SST-2'],
    ['paragraph', 'BERT 84.6 93.5'],
    ['caption', 'Table 2: Accuracy again, with a caption long enough that it needs a second line.'],
    ['paragraph', 'Model QQP'],
    ['caption', 'Figure 3: Accuracy against model size for the three datasets we study, with error bars over five seeds.'],
  ]);
});

test('a footnote line that starts with a number carries on the footnote, whatever the mark', () => {
  // Marks set raised, as LaTeX and Word set them: only a raised mark starts a footnote.
  const raised = layoutBlocks([page([
    ...justified(prose, 400), ...justified(prose, 340),
    ...note('∗', 'This work was supported by the Science Fund and the', 140),
    item('973 Program under Grant 2015CB351800.', 72, 130.5, 8),
    ...note('1', 'All runs used a single node with', 121),
    item('2 A100 GPUs and 80 GB of memory, as listed at', 72, 111.5, 8),
    item('https://example.com/cluster', 72, 103, 6.5),
    ...note('2', 'The code is online.', 93.5),
  ])]);
  assert.deepEqual(raised.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
    ['footnote', '∗This work was supported by the Science Fund and the 973 Program under Grant 2015CB351800.'],
    // A link set smaller still is part of its footnote; the footnote has ended where that short line stops.
    ['footnote', '1All runs used a single node with 2 A100 GPUs and 80 GB of memory, as listed at https://example.com/cluster'],
    ['footnote', '2The code is online.'],
  ]);
  // Marks set in line with the text: a symbol, or the number after the last footnote's, starts one.
  const inline = layoutBlocks([page([
    ...justified(prose, 400), ...justified(prose, 340),
    ...lines(['† This work was supported by the Science Fund and the', '973 Program under Grant 2015CB351800.', '1 The code is online.', '2 Tables are in the appendix.'], 72, 140, 8, 9.5),
  ])]);
  assert.deepEqual(inline.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
    ['footnote', '† This work was supported by the Science Fund and the 973 Program under Grant 2015CB351800.'],
    ['footnote', '1 The code is online.'],
    ['footnote', '2 Tables are in the appendix.'],
  ]);
});

test('raised marks start footnotes wherever the footnotes begin and whatever follows the mark', () => {
  const blocks = layoutBlocks([
    page([
      ...justified(prose, 700), ...justified(prose, 640),
      ...lines(['A paragraph that runs to the bottom of the text and is not finished at the'], 72, 300),
      // Footnotes that begin above a quarter of the page, after marks whose text alone would not tell.
      ...note('5', 'https://huggingface.co/datasets/bigcode/the-stack-dedup', 260),
      ...note('6', '[., (, ), [, ], {, }, :, ;]', 250.5),
      ...note('7', 'e.g., brackets and commas.', 241),
      ...note('§', 'Corresponding author.', 231.5),
    ]),
    page([...lines(['end of the page, so it carries on here.'], 72, 720), ...lines(prose, 72, 700)]),
  ]);
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
    ['footnote', '5https://huggingface.co/datasets/bigcode/the-stack-dedup'],
    ['footnote', '6[., (, ), [, ], {, }, :, ;]'],
    ['footnote', '7e.g., brackets and commas.'],
    ['footnote', '§Corresponding author.'],
    ['paragraph', 'A paragraph that runs to the bottom of the text and is not finished at the end of the page, so it carries on here.'],
    ['paragraph', prose.join(' ')],
  ]);
});

test("among the references, a footnote with a raised mark stays a footnote and does not take a reference's next lines", () => {
  const blocks = layoutBlocks([
    page([
      ...lines(prose, 72, 700),
      ...lines(['References'], 72, 640),
      ...lines(['[1] A. Author. Reading in two languages. In Proceedings of the', 'Workshop on Bilingual Reading, 2020.', '[2] B. Author. Paragraph recovery from positioned text, a study of'], 72, 620),
      ...note('5', 'code.google.com/archive/p/word2vec', 100),
    ]),
    page(lines(['layouts and fonts. Journal of Layout, 2021.', '[3] C. Author. Venue, 2022.'], 72, 720)),
  ]);
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['heading', 'References'],
    ['reference', '[1] A. Author. Reading in two languages. In Proceedings of the Workshop on Bilingual Reading, 2020.'],
    ['footnote', '5code.google.com/archive/p/word2vec'],
    ['reference', '[2] B. Author. Paragraph recovery from positioned text, a study of layouts and fonts. Journal of Layout, 2021.'],
    ['reference', '[3] C. Author. Venue, 2022.'],
  ]);
});

test('a line carries on from the page before only into a block that starts in its own type size', () => {
  const blocks = layoutBlocks([
    page([
      ...justified(prose, 700), ...justified(prose, 640),
      ...lines(['Torsten Scholak ServiceNow Research'], 72, 580),
      ...lines(['Abstract'], 280, 550),
      ...justified(['We release the code, the data and the trained checkpoints of every model, which', 'can be found at:'], 530, 9, 11, 100, 512),
    ]),
    page([...lines(['https://huggingface.co/RepoFusion.'], 100, 720, 9), ...lines(prose, 72, 690)]),
  ]);
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
    ['paragraph', 'Torsten Scholak ServiceNow Research'],
    ['heading', 'Abstract'],
    ['paragraph', 'We release the code, the data and the trained checkpoints of every model, which can be found at:'],
    ['paragraph', 'https://huggingface.co/RepoFusion.'],
    ['paragraph', prose.join(' ')],
  ]);
});

test('captions narrower than the text stay whole, at body size as before and in small type when set centred', () => {
  const blocks = layoutBlocks([page([
    ...justified(prose, 720), ...justified(prose, 660),
    // Two figures side by side, each caption justified in its own 0.45\textwidth minipage.
    item('Figure 2: Accuracy of BERT, RoBERTa and', 72, 560, 10, 211), item('DeBERTa on MNLI as training data grows.', 72, 548, 10),
    item('Figure 3: Training curves on all datasets.', 329, 560, 10, 211), item('Dashed lines show the baseline.', 329, 548, 10),
    // A small caption set to 0.8 of the text width, centred.
    item('Figure 4: Attention of the last layer over the retrieved contexts for', 119, 500, 9, 374),
    item('CodeT5 and RepoFusion, averaged over the validation set.', 119, 489, 9),
    ...justified(prose, 450),
  ])]);
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
    ['caption', 'Figure 2: Accuracy of BERT, RoBERTa and DeBERTa on MNLI as training data grows.'],
    ['caption', 'Figure 3: Training curves on all datasets. Dashed lines show the baseline.'],
    ['caption', 'Figure 4: Attention of the last layer over the retrieved contexts for CodeT5 and RepoFusion, averaged over the validation set.'],
    ['paragraph', prose.join(' ')],
  ]);
});

test('on a page of tables, a small caption keeps out the table under it, whose rows stay apart', () => {
  const blocks = layoutBlocks([
    page([...justified(prose, 720), ...justified(prose, 660)]),
    // A float page with no body text: 9pt captions over 9pt tables.
    page([
      item('Table 5: Hyperparameters used for fine-tuning.', 190, 700, 9),
      item('Model', 150, 686.5, 9), item('LR', 230, 686.5, 9), item('Batch', 290, 686.5, 9),
      item('BERT', 150, 676.5, 9), item('2e-5', 230, 676.5, 9), item('32', 290, 676.5, 9),
      // No final full stop, a first cell in lower case, and each row one item.
      item('Table 6: Effect of the temperature τ', 200, 600, 9),
      item('τ 0.1 0.5 1.0 2.0', 150, 586.5, 9), item('Acc 81.2 84.6 85.0 83.9', 150, 576.5, 9),
    ]),
  ]);
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
    ['caption', 'Table 5: Hyperparameters used for fine-tuning.'],
    ['paragraph', 'Model'], ['paragraph', 'LR'], ['paragraph', 'Batch'], ['paragraph', 'BERT'], ['paragraph', '2e-5'], ['paragraph', '32'],
    ['caption', 'Table 6: Effect of the temperature τ'],
    ['paragraph', 'τ 0.1 0.5 1.0 2.0'], ['paragraph', 'Acc 81.2 84.6 85.0 83.9'],
  ]);
});

test('a table* caption on a two-column page keeps out the rows under it, which stay apart', () => {
  const column = (x: number, tag: string) => Array.from({ length: 12 }, (_, index) => item(`${tag} column line ${index} of ordinary body text set justified`, x, 640 - index * 12, 10, 218));
  const blocks = layoutBlocks([page([
    // A table across both columns, one item per row, its small caption above it.
    item('Table 2: Accuracy on the four benchmarks.', 220, 740, 9),
    item('Model MNLI SST-2 QQP RTE', 150, 726.5, 9), item('BERT 84.6 93.5 71.2 66.4', 150, 716.5, 9),
    ...column(72, 'Left'), ...column(322, 'Right'),
  ])]);
  assert.deepEqual(blocks.filter(block => !/ column line /.test(block.text)).map(block => [block.type, block.text]), [
    ['caption', 'Table 2: Accuracy on the four benchmarks.'],
    ['paragraph', 'Model MNLI SST-2 QQP RTE'],
    ['paragraph', 'BERT 84.6 93.5 71.2 66.4'],
  ]);
});

test('a raised run inside small text starts no footnote, and marks that are hard to see still do', () => {
  // A 9pt abstract whose third line opens with the raised mass number of ¹H: not clearly prose, so a block of its own
  // as on main, but a paragraph, not a footnote.
  const abstract = layoutBlocks([page([
    ...lines(['Abstract'], 280, 700),
    item('We report a new catalyst for the reduction of ketones, characterised by', 90, 680, 9, 432),
    item('X-ray diffraction and solution NMR. In particular, the', 90, 669, 9, 432),
    item('1', 90, 661.5, 6, 3), item('H NMR spectra show a single species in solution.', 93, 658, 9),
    ...justified(prose, 620), ...justified(prose, 560),
  ])]);
  assert.deepEqual(abstract.map(block => [block.type, block.text]), [
    ['heading', 'Abstract'],
    ['paragraph', 'We report a new catalyst for the reduction of ketones, characterised by X-ray diffraction and solution NMR. In particular, the'],
    ['paragraph', '1H NMR spectra show a single species in solution.'],
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
  ]);
  // A footnote whose 7pt link sits under a 6pt mark, and one that opens with two marks.
  const notes = layoutBlocks([page([
    ...justified(prose, 400), ...justified(prose, 340),
    ...note('1', 'We use the public checkpoints of all baselines.', 140),
    item('2', 80, 133.8, 6, 3), item('https://github.com/example-org/repository', 83, 130.5, 7),
    item('∗', 80, 124.3, 6, 3), item('†', 83, 124.3, 6, 3), item('Equal contribution.', 86, 121, 8),
  ])]);
  assert.deepEqual(notes.map(block => [block.type, block.text]), [
    ['paragraph', prose.join(' ')],
    ['paragraph', prose.join(' ')],
    ['footnote', '1We use the public checkpoints of all baselines.'],
    ['footnote', '2https://github.com/example-org/repository'],
    ['footnote', '∗†Equal contribution.'],
  ]);
});

test('small code, commands and pseudocode keep a block per line, as on main', () => {
  const blocks = layoutBlocks([page([
    ...justified(prose, 720), ...justified(prose, 660),
    // Python in a monospaced font: even lines without code symbols stay apart.
    code('client = Client(api_key="...", region="eu-west")', 90, 600),
    code('with client.session(batch_size=32) as session', 90, 589),
    code('return the results of the session to the caller and close it', 90, 578),
    // Shell commands with no font information: their flags and redirects tell.
    item('pip install routing-cli', 90, 540, 9),
    item('routing translate --target de input.txt > output.txt', 90, 529, 9),
    // Pseudocode with numbered steps.
    item('1: compute scores for every token', 90, 490, 9), item('2: for each token t do', 90, 479, 9), item('3: keep the k best experts', 90, 468, 9),
  ])]);
  assert.deepEqual(blocks.filter(block => block.text !== prose.join(' ')).map(block => block.text), [
    'client = Client(api_key="...", region="eu-west")',
    'with client.session(batch_size=32) as session',
    'return the results of the session to the caller and close it',
    'pip install routing-cli',
    'routing translate --target de input.txt > output.txt',
    '1: compute scores for every token',
    '2: for each token t do',
    '3: keep the k best experts',
  ]);
});

test('rows of a tight small table keep a block each, as on main', () => {
  const blocks = layoutBlocks([page([
    ...justified(prose, 720), ...justified(prose, 660),
    // One item per cell, 7.5 to 10pt apart: closer than 1.6 times the size, but much wider than a space.
    item('Version', 100, 600, 9), item('Released', 140, 600, 9), item('Installer size', 185, 600, 9),
    item('2.0.0', 100, 589, 9), item('2024-03-02', 130, 589, 9), item('48.2 MB', 185, 589, 9),
    item('1.4.1', 100, 578, 9), item('2024-01-15', 130, 578, 9), item('47.9 MB', 185, 578, 9),
  ])]);
  assert.deepEqual(blocks.filter(block => block.text !== prose.join(' ')).map(block => block.text), [
    'Version Released Installer size', '2.0.0 2024-03-02 48.2 MB', '1.4.1 2024-01-15 47.9 MB',
  ]);
});

test('small list and reference entries keep a block each when their marker is not recognised', () => {
  const blocks = layoutBlocks([page([
    ...justified(prose, 720), ...justified(prose, 660),
    // References under a heading in another language, then a list whose bullets are drawn, not set as text.
    ...lines(['参考文献'], 72, 600),
    ...justified(['[1] Martin L. Puterman. Markov Decision Processes: Discrete Stochastic Dynamic', 'Programming. John Wiley & Sons, 1994.'], 580, 9, 11),
    ...justified(['[2] Richard S. Sutton and Andrew G. Barto. Reinforcement Learning: An Introduction.', 'MIT Press, 2018.'], 555, 9, 11),
    ...lines(['At most 60 requests per minute per key', 'At most 5,000 characters per request', 'At most 32 sentences per batch'], 90, 500, 9, 13.5),
  ])]);
  assert.deepEqual(blocks.filter(block => block.text !== prose.join(' ')).map(block => block.text), [
    '参考文献',
    '[1] Martin L. Puterman. Markov Decision Processes: Discrete Stochastic Dynamic', 'Programming. John Wiley & Sons, 1994.',
    '[2] Richard S. Sutton and Andrew G. Barto. Reinforcement Learning: An Introduction.', 'MIT Press, 2018.',
    'At most 60 requests per minute per key', 'At most 5,000 characters per request', 'At most 32 sentences per batch',
  ]);
});

test('a body paragraph with one line wholly in small type stays one block', () => {
  const blocks = layoutBlocks([page([
    ...justified(prose, 720),
    item('The test is true when the first argument is one of the binary operators listed above, under', 72, 660, 10, 468),
    // A whole line set a point smaller, as groff sets an acronym and the text after it.
    item('CONDITIONAL EXPRESSIONS, the result of the expression is the result of the binary test', 72, 648, 9, 468),
    item('that uses the first and third arguments as operands.', 72, 636, 10),
    ...justified(prose, 600),
  ])]);
  assert.deepEqual(blocks.map(block => block.text), [
    prose.join(' '),
    'The test is true when the first argument is one of the binary operators listed above, under CONDITIONAL EXPRESSIONS, the result of the expression is the result of the binary test that uses the first and third arguments as operands.',
    prose.join(' '),
  ]);
});

test('a footnote line that opens with a raised run carries on the footnote', () => {
  const blocks = layoutBlocks([page([
    ...justified(prose, 400), ...justified(prose, 340),
    item('1', 80, 143.3, 6), item('Purity was checked by mass spectrometry, elemental analysis and by', 83, 140, 8, 457),
    // The mass number of ¹³C opens the next line of the same footnote.
    item('13', 72, 133.8, 6, 6), item('C NMR spectroscopy at 298 K for every compound.', 78, 130.5, 8),
    ...note('2', 'Yields are isolated yields.', 121),
  ])]);
  assert.deepEqual(blocks.filter(block => block.type === 'footnote').map(block => block.text), [
    '1Purity was checked by mass spectrometry, elemental analysis and by 13C NMR spectroscopy at 298 K for every compound.',
    '2Yields are isolated yields.',
  ]);
});
