import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { parseEpub, validateEpubArchive } from '../src/epub.ts';
import { exportEpub } from '../src/export.ts';
import type { DocumentRecord } from '../src/store.ts';

// Minimal valid 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function buildTextbookEpub(): Buffer {
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:textbook-1</dc:identifier>
    <dc:title>Linear Algebra &amp; Optimization</dc:title>
    <dc:creator>G. Strang</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="fig1" href="images/eigen.png" media-type="image/png"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;
  const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Chapter 1: Eigenvalues</a></li><li><a href="ch2.xhtml">Chapter 2: Convexity</a></li></ol></nav></body></html>`;
  const ch1 = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Ch 1</title><script>alert('xss')</script><style>body{color:red}</style></head>
<body>
  <h1>Chapter 1: Eigenvalues</h1>
  <p>A <strong>nonzero</strong> vector <math><semantics><mi>v</mi><annotation encoding="application/x-tex">v \\in \\mathbb{R}^n</annotation></semantics></math> satisfies <a href="https://example.org/ref">reference</a> and <a href="javascript:evil()">bad link</a>.</p>
  <math display="block"><mfrac><mrow><msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><mn>1</mn></mrow><msqrt><mi>α</mi></msqrt></mfrac></math>
  <figure>
    <img src="images/eigen.png" alt="Eigenvector diagram"/>
    <figcaption>Figure 1.1: Geometric action of an eigenvector.</figcaption>
  </figure>
  <pre><code>import numpy as np\nw, v = np.linalg.eig(A)</code></pre>
  <table>
    <tr><th>Matrix</th><th colspan="2">Spectrum</th></tr>
    <tr><td>Identity</td><td>1</td><td>1</td></tr>
  </table>
  <aside epub:type="footnote">1. Real symmetric matrices always have real eigenvalues.</aside>
</body></html>`;
  const ch2 = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <h1>Chapter 2: Convexity</h1>
  <p>A set is <em>convex</em> if <math alttext="\\theta x + (1-\\theta)y \\in C"><mi>C</mi></math> holds.</p>
  <ol><li>First property of convex sets.</li><li>Second property.</li></ol>
</body></html>`;

  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(container),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(nav),
    'OEBPS/ch1.xhtml': strToU8(ch1),
    'OEBPS/ch2.xhtml': strToU8(ch2),
    'OEBPS/images/cover.png': new Uint8Array(PNG),
    'OEBPS/images/eigen.png': new Uint8Array(PNG),
  }));
}

test('validateEpubArchive rejects malformed, encrypted, and oversized ZIP directories', () => {
  assert.throws(() => validateEpubArchive(Buffer.from('not an epub')), /invalid ZIP/);
  const oversized = Buffer.alloc(68);
  oversized.writeUInt32LE(0x02014b50, 0);
  oversized.writeUInt32LE(60 * 1024 * 1024, 24);
  oversized.writeUInt32LE(0x06054b50, 46);
  oversized.writeUInt16LE(1, 56);
  assert.throws(() => validateEpubArchive(oversized), /expanded-size/);
  const encrypted = Buffer.alloc(68);
  encrypted.writeUInt32LE(0x02014b50, 0);
  encrypted.writeUInt16LE(1, 8); // general purpose bit 0 = encrypted
  encrypted.writeUInt32LE(100, 24);
  encrypted.writeUInt32LE(0x06054b50, 46);
  encrypted.writeUInt16LE(1, 56);
  assert.throws(() => validateEpubArchive(encrypted), /encrypted/);
});

test('parseEpub reads EPUB 3 textbooks with metadata, cover, chapters, MathML, figures, tables, code and footnotes', () => {
  const parsed = parseEpub(buildTextbookEpub(), 'linear-algebra.epub');
  assert.equal(parsed.metadata.title, 'Linear Algebra & Optimization');
  assert.equal(parsed.metadata.author, 'G. Strang');
  assert.equal(parsed.metadata.language, 'en');
  assert.equal(parsed.metadata.coverAsset, 'cover.png');
  assert.equal(parsed.chapters.length, 2);
  assert.deepEqual(parsed.chapters.map(c => [c.id, c.title]), [
    ['ch-1', 'Chapter 1: Eigenvalues'],
    ['ch-2', 'Chapter 2: Convexity'],
  ]);
  const ch1Blocks = parsed.blocks.slice(parsed.chapters[0]!.startBlock, parsed.chapters[0]!.endBlock);
  assert.deepEqual(ch1Blocks.map(b => b.type), ['heading', 'paragraph', 'formula', 'figure', 'caption', 'code', 'table', 'footnote']);
  // Inline MathML TeX annotation and safe external link preserved; scripts & javascript: stripped.
  assert.ok(ch1Blocks[1]!.text.includes('**nonzero**'));
  assert.ok(ch1Blocks[1]!.text.includes('$v \\in \\mathbb{R}^n$'));
  assert.ok(ch1Blocks[1]!.text.includes('[reference](https://example.org/ref)'));
  assert.equal(ch1Blocks[1]!.text.includes('javascript:'), false);
  assert.equal(ch1Blocks.some(b => b.text.includes('alert')), false);
  // Presentation MathML fallback converted to LaTeX.
  assert.equal(ch1Blocks[2]!.text, '\\frac{{x}^{2} + 1}{\\sqrt{\\alpha}}');
  // Figure image extracted.
  assert.equal(ch1Blocks[3]!.asset, 'figure-1.png');
  assert.ok(parsed.assets.some(a => a.name === 'cover.png'));
  assert.ok(parsed.assets.some(a => a.name === 'figure-1.png'));
  // Colspan expanded in table.
  assert.ok(ch1Blocks[6]!.text.includes('| Matrix | Spectrum | Spectrum |'));
  // Chapter 2 uses alttext math and numbered list.
  const ch2Blocks = parsed.blocks.slice(parsed.chapters[1]!.startBlock, parsed.chapters[1]!.endBlock);
  assert.deepEqual(ch2Blocks.map(b => b.type), ['heading', 'paragraph', 'list', 'list']);
  assert.ok(ch2Blocks[1]!.text.includes('$\\theta x + (1-\\theta)y \\in C$'));
  assert.equal(ch2Blocks[2]!.marker, '1.');
  assert.equal(ch2Blocks[3]!.marker, '2.');
});

test('parseEpub reads EPUB 2 NCX TOC and SVG-wrapped cover images', () => {
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Classic Novel</dc:title><meta name="cover" content="cov"/></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="cov" href="cover.jpg" media-type="image/jpeg"/><item id="p1" href="part1.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="p1"/></spine></package>`;
  const ncx = `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap><navPoint id="n1"><navLabel><text>Part One: Arrival</text></navLabel><content src="part1.xhtml"/></navPoint></navMap></ncx>`;
  const p1 = `<html><body><svg><image xlink:href="cover.jpg"/></svg><p>It was a bright cold day.</p></body></html>`;
  const epub = Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(container),
    'content.opf': strToU8(opf),
    'toc.ncx': strToU8(ncx),
    'part1.xhtml': strToU8(p1),
    'cover.jpg': new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
  }));
  const parsed = parseEpub(epub, 'classic.epub');
  assert.equal(parsed.metadata.coverAsset, 'cover.jpg');
  assert.equal(parsed.chapters[0]!.title, 'Part One: Arrival');
  assert.equal(parsed.blocks[0]!.type, 'figure');
  assert.equal(parsed.blocks[1]!.text, 'It was a bright cold day.');
});

test('exportEpub builds a valid EPUB 3 archive with uncompressed mimetype, MathML, cover, figures and round-trips through parseEpub', () => {
  const parsed = parseEpub(buildTextbookEpub(), 'linear-algebra.epub');
  const blocks = parsed.blocks.map((block, index) => ({ ...block, id: `b${index}` }));
  const record: DocumentRecord = {
    document: {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'linear-algebra.epub',
      format: 'epub',
      kind: 'book',
      sourceHash: 'abc',
      metadata: parsed.metadata,
      chapters: parsed.chapters,
      blocks,
      warnings: [],
      createdAt: '2026-12-10T00:00:00.000Z',
    },
    translations: {
      'zh-Hans': {
        targetLanguage: 'zh-Hans',
        units: Object.fromEntries(blocks.map(b => [b.id, `译：${b.text}`])),
      },
    },
  };
  // Give the formula block a backup crop asset to confirm MathML-rendered formulas do not bundle unused crop images.
  const formulaBlock = blocks.find(b => b.type === 'formula');
  if (formulaBlock) formulaBlock.asset = 'formula-crop-unused.png';
  const images = new Map([...parsed.assets.map(asset => [asset.name, asset.bytes] as const), ['formula-crop-unused.png', PNG]]);
  const out = exportEpub(record, 'zh-Hans', 'bilingual', images);

  // Per EPUB OCF spec, `mimetype` is the first ZIP entry, uncompressed (`method === 0`).
  assert.equal(out.subarray(0, 4).toString('binary'), 'PK\x03\x04');
  assert.equal(out.readUInt16LE(8), 0, 'mimetype must be stored uncompressed');
  assert.equal(out.subarray(30, 38).toString('ascii'), 'mimetype');
  assert.equal(out.subarray(38, 58).toString('ascii'), 'application/epub+zip');

  const files = unzipSync(new Uint8Array(out));
  assert.ok(files['META-INF/container.xml']);
  assert.ok(files['OEBPS/content.opf']);
  assert.ok(files['OEBPS/nav.xhtml']);
  assert.ok(files['OEBPS/toc.ncx']);
  assert.ok(files['OEBPS/images/cover.png']);
  assert.ok(files['OEBPS/images/figure-1.png']);
  assert.equal(files['OEBPS/images/formula-crop-unused.png'], undefined);
  const opf = strFromU8(files['OEBPS/content.opf']!);
  assert.match(opf, /properties="mathml"/);
  assert.match(opf, /properties="cover-image"/);
  const ch1Xhtml = strFromU8(files['OEBPS/chapter-001.xhtml']!);
  assert.match(ch1Xhtml, /译：Chapter 1: Eigenvalues/);
  assert.match(ch1Xhtml, /<math/);
  assert.equal(ch1Xhtml.includes('<script'), false);

  // Round-trip: our own parser reads the exported EPUB cleanly.
  const reparsed = parseEpub(out, 'exported.epub');
  assert.equal(reparsed.metadata.title, 'Linear Algebra & Optimization');
  assert.ok(reparsed.chapters.length >= 2);
  assert.ok(reparsed.blocks.some(b => b.type === 'formula'));
  assert.ok(reparsed.blocks.some(b => b.type === 'figure'));
});
