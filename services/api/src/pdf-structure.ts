import type { MineruBBox, MineruBlock, MineruResult } from './mineru.ts';
import { bulletGlyph, bulletItem, isBullet } from './list-marker.ts';
import { breakLines, markType, repairWords, type PdfLine, type PdfRun } from './pdf-type.ts';

/**
 * What a PDF shows about its lists and headings that MinerU leaves out. MinerU gives list items as
 * plain paragraphs: it blanks bullets set in a symbol font, skips those drawn as shapes or small
 * images (as in a web page saved as PDF), and may run two items together. A section heading at the
 * very top of a page it can take for a running head. It says nothing of italics, inline code or the
 * box around a passage, and copies letters as a broken font names them. The PDF itself still has all of it.
 */

/** A bullet: where it stands (page-relative, from the top left), its line's height, how the text after it begins, and whether it is a shape and not a character. */
export interface PdfMark { page: number; marker: string; box: MineruBBox; line: number; text: string; drawn?: boolean }
/** A line at the top or bottom of a page set as a heading is, and not repeated on the pages around it. */
export interface PdfHead { page: number; text: string; box: MineruBBox }
/** A box drawn around text, and its lines. */
export interface PdfFrame { page: number; box: MineruBBox; lines: PdfLine[] }
export interface PdfStructure {
  marks: PdfMark[]; heads: PdfHead[];
  frames?: PdfFrame[]; runs?: PdfRun[];
  /** By page: words whose letters the text layer has wrong, and what they are. */
  words?: Record<number, Array<[seen: string, word: string]>>;
}

/** The pages (0-based) and the size of the PDF come as a line of JSON ahead of it; the answer is JSON too. */
export const STRUCTURE_SCRIPT = [
  'import sys, json, ctypes, re, collections',
  'import pypdfium2 as pdfium',
  'import pypdfium2.raw as c',
  'pages, size = json.loads(sys.stdin.buffer.readline())',
  'doc = pdfium.PdfDocument(sys.stdin.buffer.read(size))',
  'pages = [p for p in pages if 0 <= p < len(doc)]',
  'MARKS = set("\\u2022\\u25e6\\u25aa\\u25ab\\u2023\\u2043\\u2219\\u25cf\\u25cb\\u25ef\\u25a0\\u25a1\\u25a2\\u25c6\\u25c7\\u25ca\\u2756\\u25ba\\u25b6\\u25b8\\u25b9\\u25b7\\u27a2\\u27a3\\u27a4\\u2794\\u279c\\u2713\\u2714\\u2717\\u2718\\u2610\\u2611\\u2612\\u2751\\u2752\\u274d\\u25c9\\u29bf\\u2b27\\u2b25\\u29eb")',
  'WEAK = set("-*\\u2013\\u2014\\u2212\\u2217\\u00b7")',
  'strong = lambda ch: ch in MARKS or "\\uf000" <= ch <= "\\uf0ff"',
  'def font(tp, k):',
  '    buf, flags = ctypes.create_string_buffer(160), ctypes.c_int()',
  '    c.FPDFText_GetFontInfo(tp, k, buf, 160, ctypes.byref(flags))',
  '    return buf.value.decode("latin1")',
  '# The font most of a line is set in; a word or two of a heading can differ.',
  'def face(tp, line):',
  '    return collections.Counter(font(tp, g[5]) for g in line).most_common(1)[0][0]',
  '# The upright characters of a page in lines, top to bottom: (x0, x1, baseline, height, character, index).',
  '# Text a figure keeps outside the page, cut off from view, is left out.',
  'def rows(page, tp, wanted=lambda y: True):',
  '    left, bottom, right, top = page.get_bbox()',
  '    x, y, found = ctypes.c_double(), ctypes.c_double(), []',
  '    for k in range(tp.count_chars()):',
  '        code = c.FPDFText_GetUnicode(tp, k)',
  '        if code in (2, 9, 10, 13, 32, 0xa0, 0xad, 0xfffe, 0xffff):',
  '            continue',
  '        # A broken font may give a letter no name: it still takes up its place.',
  '        code = code if code > 32 else 0xfffd',
  '        if not c.FPDFText_GetCharOrigin(tp, k, ctypes.byref(x), ctypes.byref(y)) or not (left <= x.value <= right and bottom <= y.value <= top and wanted(y.value)):',
  '            continue',
  '        l, b, r, t = tp.get_charbox(k, loose=True)',
  '        angle = c.FPDFText_GetCharAngle(tp, k)',
  '        if r <= l or t <= b or 0.02 < angle < 6.26:',
  '            continue',
  '        found.append((l, r, y.value, t - b, chr(code), k))',
  '    found.sort(key=lambda g: (-g[2], g[0]))',
  '    lines = []',
  '    for g in found:',
  '        if lines and lines[-1][0][2] - g[2] < 0.3 * max(lines[-1][0][3], g[3]):',
  '            lines[-1].append(g)',
  '        else:',
  '            lines.append([g])',
  '    for line in lines:',
  '        line.sort()',
  '    return lines',
  '# The text from item `i` of a line up to the next wide gap, as a column gutter is.',
  'def run(line, i, wide=2.2):',
  '    end = i + 1',
  '    while end < len(line) and line[end][0] - line[end - 1][1] < wide * line[i][3]:',
  '        end += 1',
  '    return line[i:end]',
  '# Small drawn shapes and images, with what they look like, and the frames drawn around text: their corners in page units.',
  'def shapes(page, w, h):',
  '    found, frames = [], []',
  '    for n, obj in enumerate(page.get_objects(filter=[c.FPDF_PAGEOBJ_PATH, c.FPDF_PAGEOBJ_IMAGE])):',
  '        if n > 20000:',
  '            return [], []',
  '        l, b, r, t = obj.get_bounds()',
  '        corners, form = [(l, b), (l, t), (r, b), (r, t)], obj.container',
  '        while form is not None:',
  '            matrix = form.get_matrix()',
  '            corners, form = [matrix.on_point(px, py) for px, py in corners], form.container',
  '        xs, ys = zip(*corners)',
  '        l, b, r, t = min(xs), min(ys), max(xs), max(ys)',
  '        framing = obj.type == c.FPDF_PAGEOBJ_PATH and 0.35 * w <= r - l <= 0.97 * w and 0.04 * h <= t - b <= 0.92 * h',
  '        if not framing and not (1 <= r - l <= 14 and 1 <= t - b <= 14 and 0.6 <= (r - l) / (t - b) <= 1.7):',
  '            continue',
  '        look = "\\u2022"',
  '        if obj.type == c.FPDF_PAGEOBJ_PATH:',
  '            mode, stroke = ctypes.c_int(), ctypes.c_int()',
  '            c.FPDFPath_GetDrawMode(obj, ctypes.byref(mode), ctypes.byref(stroke))',
  '            if not mode.value and not stroke.value:',
  '                continue',
  '            red, green, blue, alpha = (ctypes.c_uint() for _ in range(4))',
  '            color = c.FPDFPageObj_GetFillColor if mode.value else c.FPDFPageObj_GetStrokeColor',
  '            if color(obj, ctypes.byref(red), ctypes.byref(green), ctypes.byref(blue), ctypes.byref(alpha)) and (alpha.value < 25 or min(red.value, green.value, blue.value) > 235):',
  '                continue',
  '            if framing:',
  '                if not any(l >= f[0] - 2 and r <= f[2] + 2 and b >= f[1] - 2 and t <= f[3] + 2 for f in frames):',
  '                    frames = [f for f in frames if not (f[0] >= l - 2 and f[2] <= r + 2 and f[1] >= b - 2 and f[3] <= t + 2)] + [(l, b, r, t)]',
  '                continue',
  '            kinds = [c.FPDFPathSegment_GetType(c.FPDFPath_GetPathSegment(obj, s)) for s in range(min(40, c.FPDFPath_CountSegments(obj)))]',
  '            curved = c.FPDF_SEGMENT_BEZIERTO in kinds',
  '            look = ("\\u2022" if curved else "\\u25aa") if mode.value else ("\\u25e6" if curved else "\\u25ab")',
  '        found.append((l, b, r, t, look))',
  '    return found, frames',
  '# Kinds of type. The letters of a math font are symbols, whatever character it says they are.',
  'MATH = re.compile("cmmi|cmsy|cmex|cmbsy|msam|msbm|eufm|rsfs|math|txsys|txmi|pxsys|pxmi|mtmi|mtsy")',
  'MONO = re.compile("cour|mono|consol|cmtt|typewriter|menlo|inconsol|txtt|sftt|lettergothic|sourcecode")',
  'def typeface(tp, k):',
  '    buf, flags = ctypes.create_string_buffer(160), ctypes.c_int()',
  '    c.FPDFText_GetFontInfo(tp, k, buf, 160, ctypes.byref(flags))',
  '    name = buf.value.decode("latin1").split("+")[-1].lower()',
  '    if MATH.search(name) or "symbol" in name or "dingbat" in name:',
  '        return "math", name',
  '    if MONO.search(name) or flags.value & 1:',
  '        return "code", name',
  '    if c.FPDFText_GetFontWeight(tp, k) >= 600 or flags.value & 262144 or re.search("bold|black|heavy|semib|cmbx|sfbx|-bd", name):',
  '        return "strong", name',
  '    return ("em" if flags.value & 64 or re.search("ital|obli|cmti|cmsl|sfti", name) else ""), name',
  '# PDFs of LaTeX saved again by macOS name some glyphs wrongly, and leave others without any name at all.',
  'OML = {"\\u21b5": "\\\\alpha", "\\u270f": "\\\\epsilon", "\\u2713": "\\\\theta", "\\u21e1": "\\\\pi", "\\u21e2": "\\\\rho", "\\u2327": "\\\\tau", \'"\': "\\\\varepsilon"}',
  'OMS = {"\\u21e4": "*", "\\u21e1": "\\\\approx", "\\u21e5": "\\\\times"}',
  'NAMELESS = {"cmmi10": {543: "\\\\gamma", 452: "\\\\delta", 583: "\\\\lambda", 571: "\\\\sigma"}, "cmmi9": {555: "\\\\gamma", 599: "\\\\lambda"}, "cmmi12": {556: "\\\\gamma", 571: "\\\\lambda"}}',
  'LIGATURES = {"\\u21b5": "ff", "\\u270f": "ffl", "\\0": "ffi"}',
  'OT1 = re.compile("^cm(r|bx|bxti|ti|sl|ss|ssi|csc|b)[0-9]")',
  'def advance(tp, k, em):',
  '    box = c.FS_RECTF()',
  '    c.FPDFText_GetLooseCharBox(tp, k, ctypes.byref(box))',
  '    return 1000 * (box.right - box.left) / em',
  '# What a character stands for: letters in text, LaTeX in math; None if that cannot be told.',
  'def meaning(tp, k, ch, kind, name, em):',
  '    if kind == "math":',
  '        if name.startswith("cmmib"):',
  '            return "\\\\boldsymbol{" + OML[ch] + "}" if ch in OML else "\\\\mathbf{" + ch + "}" if ch.isascii() and ch.isalpha() else None',
  '        if name.startswith("cmmi"):',
  '            if ch == "\\0":',
  '                return next((tex for width, tex in NAMELESS.get(name, {}).items() if abs(advance(tp, k, em) - width) < 1.5), None)',
  '            return OML.get(ch) or (ch if ch.isascii() and ch.isalpha() else None)',
  '        if name.startswith(("cmsy", "cmbsy")):',
  '            return OMS.get(ch)',
  '        # The square that closes a proof or an exercise.',
  '        if name.startswith("msam") and ch == "\u21e4":',
  '            return "\\square"',
  '        return ch if ch.isascii() and ch.isalpha() else None',
  '    if OT1.match(name):',
  '        return "\\\\Pi" if ch == "\\u21e7" else LIGATURES.get(ch, ch)',
  '    return ch',
  '# The characters of a page in reading order: (as extracted, what it is, kind, x0, y, em, whether a space comes before).',
  'def glyphs(page, tp):',
  '    left, bottom, right, top = page.get_bbox()',
  '    x, y, size, matrix = ctypes.c_double(), ctypes.c_double(), ctypes.c_float(), c.FS_MATRIX()',
  '    found, known, space = [], {}, True',
  '    for k in range(tp.count_chars()):',
  '        code = c.FPDFText_GetUnicode(tp, k)',
  '        if code in (9, 10, 13, 32, 0xa0):',
  '            space = True',
  '        if 0 < code <= 32 or code in (0xa0, 0xad, 0xfffe, 0xffff):',
  '            continue',
  '        obj = c.FPDFText_GetTextObject(tp, k)',
  '        if not obj:',
  '            continue',
  '        key = ctypes.cast(obj, ctypes.c_void_p).value',
  '        if key not in known:',
  '            c.FPDFTextObj_GetFontSize(obj, ctypes.byref(size))',
  '            c.FPDFPageObj_GetMatrix(obj, ctypes.byref(matrix))',
  '            known[key] = typeface(tp, k) + (abs(size.value) * (matrix.a ** 2 + matrix.b ** 2) ** 0.5 or 1, abs(matrix.b) > abs(matrix.a))',
  '        kind, name, em, turned = known[key]',
  '        if turned or not c.FPDFText_GetCharOrigin(tp, k, ctypes.byref(x), ctypes.byref(y)) or not (left <= x.value <= right and bottom <= y.value <= top):',
  '            continue',
  '        ch = chr(code)',
  '        real = meaning(tp, k, ch, kind, name, em)',
  '        found.append(("" if code == 0 else ch, real, "math" if real == "\\\\Pi" else kind, x.value, y.value, em, space))',
  '        space = False',
  '    return found',
  '# Letters set as symbols, as LaTeX: smaller ones above or below the line are scripts.',
  'def latex(run):',
  '    em, tex, state = max(g[5] for g in run), "", ""',
  '    base = next(g[4] for g in run if g[5] > 0.85 * em)',
  '    for g in run:',
  '        script = "" if g[5] > 0.85 * em else "^" if g[4] > base + 0.1 * em else "_"',
  '        if script != state:',
  '            tex += ("}" if state else "") + (script + "{" if script else "")',
  '            state = script',
  '        tex += (" " if re.search(r"\\\\[a-z]+$", tex, re.I) and g[1][0].isalpha() else " " if g[1] in ("\\\\approx", "\\\\times") else "") + g[1]',
  '    return (tex + ("}" if state else "")).strip()',
  '# Stretches of one kind of type, with the letters around them, and the words whose letters are not what they seem.',
  'def typeset(page, tp, number, plainest):',
  '    row = glyphs(page, tp)',
  '    text, place, runs, words, run = "", [], [], {}, []',
  '    for g in row:',
  '        place.append(len(text))',
  '        text += "".join(ch for ch in g[0] if ch.isalnum()) if g[2] != "math" else ""',
  '    place.append(len(text))',
  '    def end(stop):',
  '        nonlocal run',
  '        kind = row[run[0]][2] if run else ""',
  '        if run and kind and kind != plainest:',
  '            own = [row[i] for i in run]',
  '            # A bold letter by itself is a vector.',
  '            if kind == "strong" and len(own) == 1 and own[0][1] and own[0][1].isascii() and own[0][1].isalpha() and own[0][1] not in "AI":',
  '                kind, own = "math", [own[0][:1] + ("\\mathbf{" + own[0][1] + "}",) + own[0][2:]]',
  '            item = {"page": number, "kind": kind, "text": "".join((" " if g[6] and i else "") + g[0] for i, g in enumerate(own)), "before": text[max(0, place[run[0]] - 24):place[run[0]]], "after": text[place[stop]:place[stop] + 24]}',
  '            if kind != "math":',
  '                runs.append(item)',
  '            elif len(own) <= 12 and all(g[1] for g in own) and any(g[5] > 0.85 * max(o[5] for o in own) for g in own) and (len(own) == 1 or any(g[0] != g[1] for g in own)):',
  '                runs.append({**item, "tex": latex(own)})',
  '        run = []',
  '    for i, g in enumerate(row):',
  '        if run:',
  '            last = row[run[-1]]',
  '            down, across = last[4] - g[4], g[3] - last[3]',
  '            same = g[2] == last[2] and (abs(down) < 0.6 * g[5] and -0.2 * g[5] < across < 3 * last[5] or g[2] != "math" and 0.6 * g[5] <= down <= 1.9 * g[5])',
  '            if not same or g[2] == "math" and (g[1] is None or last[1] is None):',
  '                end(i)',
  '        run.append(i)',
  '    end(len(row))',
  '    word = []',
  '    cut = False',
  '    for g in row + [("", "", "", 0, 0, 1, True)]:',
  '        letter = g[2] != "math" and g[1] and g[1].isalpha()',
  '        # A word broken at the end of a line goes on in the next.',
  '        if word and g[0] == "-" and not g[6]:',
  '            cut = True',
  '            continue',
  '        split = cut',
  '        joined, cut = cut and g[6] and letter and g[4] < word[-1][4] - 0.5 * g[5] and g[1].islower(), False',
  '        if word and not joined and (g[6] or not letter or split):',
  '            seen, real = "".join(w[0] for w in word), "".join(w[1] for w in word)',
  '            if seen != real and (len(seen) > 2 or "\u21b5" in seen):',
  '                words[seen] = real',
  '            word = []',
  '        if letter:',
  '            word.append(g)',
  '            split = False',
  '    return runs, words',
  'marks, drawn, framed, kinds, sizes, fonts = [], [], [], collections.Counter(), collections.Counter(), collections.Counter()',
  'for number in pages:',
  '    page = doc[number]',
  '    if page.get_rotation():',
  '        continue',
  '    left, bottom, right, top = page.get_bbox()',
  '    w, h = right - left, top - bottom',
  '    if w <= 0 or h <= 0:',
  '        continue',
  '    tp = page.get_textpage()',
  '    lines = rows(page, tp)',
  '    def place(l, b, r, t):',
  '        return [round(v, 4) for v in ((l - left) / w, (top - t) / h, (r - left) / w, (top - b) / h)]',
  '    for line in lines:',
  '        for g in line:',
  '            sizes[round(g[3], 1)] += 1',
  '        fonts[font(tp, line[len(line) // 2][5])] += len(line)',
  '        for i, g in enumerate(line[:-1]):',
  '            ch, after, size = g[4], line[i + 1], line[i + 1][3]',
  '            if not (strong(ch) or ch in WEAK or ch == "o"):',
  '                continue',
  '            if i and g[0] - line[i - 1][1] < 1.1 * size:',
  '                continue',
  '            gap = after[0] - g[1]',
  '            if gap > 4.5 * size or (not strong(ch) and gap < 0.35 * size) or (ch == "\\u2212" and after[4].isdigit()):',
  '                continue',
  '            # Word sets its second-level bullet as a letter o of a typewriter font.',
  '            if ch == "o" and (gap < 0.6 * size or not re.search("cour|mono|consol", font(tp, g[5]), re.I) or font(tp, g[5]) == font(tp, after[5])):',
  '                continue',
  '            # LaTeX math fonts give a theta as a check mark.',
  '            if ch != "\\u2022" and re.search("cmmi|cmex|msbm|math-?(it|mi)", font(tp, g[5]), re.I):',
  '                continue',
  '            text = "".join(part[4] for part in run(line, i + 1))[:60]',
  '            marks.append({"page": number, "marker": "\\u25e6" if ch == "o" else ch, "box": place(g[0], g[2] - 0.2 * size, g[1], g[2] + 0.75 * size), "line": round(size / h, 4), "text": text})',
  '    small, frames = shapes(page, w, h) if lines else ([], [])',
  '    for l, b, r, t in frames:',
  '        inside = [[g for g in line if l <= g[0] and g[1] <= r and b <= g[2] <= t] for line in lines]',
  '        inside = [line for line in inside if line]',
  '        size = collections.Counter(round(g[3], 1) for line in inside for g in line).most_common(1)[0][0] if inside else 0',
  '        # The scripts of a formula are no lines of their own.',
  '        inside = [line for line in inside if max(g[3] for g in line) >= 0.85 * size]',
  '        if len(inside) > 1 and sum(map(len, inside)) >= 40:',
  '            framed.append({"page": number, "box": place(l, b, r, t), "lines": [{"text": "".join(g[4] for g in line), "indent": round((line[0][0] - l) / size, 2), "end": round((line[-1][1] - l) / (r - l), 3)} for line in inside]})',
  '    for l, b, r, t, look in small:',
  '        middle = (b + t) / 2',
  '        for line in lines:',
  '            after = next((i for i, g in enumerate(line) if g[0] >= r - 0.5), None)',
  '            if after is None:',
  '                continue',
  '            size, base = line[after][3], line[after][2]',
  '            if not (base - 0.1 * size <= middle <= base + 0.7 * size and max(r - l, t - b) <= 0.9 * size and 0.15 * size <= line[after][0] - r <= 3.5 * size):',
  '                continue',
  '            if after and l - line[after - 1][1] < 1.1 * size:',
  '                continue',
  '            text = "".join(part[4] for part in run(line, after))[:60]',
  '            box = place(l, base - 0.2 * size, r, base + 0.75 * size)',
  '            if not any(d["page"] == number and abs(d["box"][0] - box[0]) < 0.01 and abs(d["box"][1] - box[1]) < 0.005 for d in drawn):',
  '                drawn.append({"page": number, "marker": look, "box": box, "line": round(size / h, 4), "text": text, "drawn": True, "size": (r - l, t - b)})',
  '            break',
  '# One shape beside a line can be anything; a list has several alike.',
  'alike = lambda a, b: all(abs(m - n) <= 0.15 * max(m, n) for m, n in zip(a["size"], b["size"]))',
  'marks += [{k: v for k, v in d.items() if k != "size"} for d in drawn if sum(alike(d, other) for other in drawn) > 1]',
  'body = sizes.most_common(1)[0][0] if sizes else 0',
  'common = fonts.most_common(1)[0][0] if fonts else ""',
  'plain = lambda text: re.sub(r"[\\W\\d_]+", "", text).lower()',
  '# The lines at the very top and bottom of a page, where running heads stand: (text, height on the page, size, font, box, words).',
  'edges = {}',
  'def edge(number):',
  '    if number not in edges:',
  '        page = doc[number]',
  '        left, bottom, right, top = page.get_bbox()',
  '        w, h, tp, found = right - left, top - bottom, page.get_textpage(), []',
  '        for line in rows(page, tp, lambda y: y > top - 0.13 * h or y < bottom + 0.1 * h) if w > 0 and h > 0 else []:',
  '            size, base, words, last = sorted(g[3] for g in line)[len(line) // 2], line[0][2], "", None',
  '            for g in line:',
  '                words += (" " if last is not None and g[0] - last > 0.12 * size else "") + g[4]',
  '                last = g[1]',
  '            box = [round(v, 4) for v in ((line[0][0] - left) / w, (top - base - 0.75 * size) / h, (max(g[1] for g in line) - left) / w, (top - base + 0.2 * size) / h)]',
  '            found.append((plain(words), (top - base) / h, size, face(tp, line), box, words))',
  '        edges[number] = found',
  '    return edges[number]',
  '# A running head stands at the same place, in the same type, on many pages nearby, even where its words change.',
  'family = lambda name: re.split("[,-]", name.split("+")[-1])[0].lower()',
  'heads = []',
  'for number in pages:',
  '    near = [n for n in range(number - 6, number + 7) if n != number and 0 <= n < len(doc)]',
  '    for text, height, size, type, box, words in edge(number):',
  '        if len(text) < 3 or len(words) > 160 or not (size >= 1.08 * body or (len(near) >= 6 and size >= 0.95 * body and family(type) != family(common))):',
  '            continue',
  '        if any(text == other[0] for n in near for other in edge(n)):',
  '            continue',
  '        alongside = sum(any(abs(height - other[1]) < 0.006 and abs(size - other[2]) < 0.03 * size and type == other[3] for other in edge(n)) for n in near)',
  '        if alongside >= max(2, 0.25 * len(near)):',
  '            continue',
  '        heads.append({"page": number, "text": words, "box": box})',
  '# The kind of type most of the text is in is plain, whatever it looks like.',
  'for number in pages[::max(1, len(pages) // 12)]:',
  '    kinds.update(g[2] for g in glyphs(doc[number], doc[number].get_textpage()))',
  'plainest, runs, words = kinds.most_common(1)[0][0] if kinds else "", [], {}',
  'for number in pages:',
  '    if not doc[number].get_rotation():',
  '        own, changed = typeset(doc[number], doc[number].get_textpage(), number, plainest)',
  '        runs += own',
  '        if changed:',
  '            words[number] = sorted(changed.items())',
  'print(json.dumps({"marks": marks, "heads": heads, "frames": framed, "runs": runs, "words": words}))',
].join('\n');

const LISTED = new Set(['text', 'list', 'paragraph_title']);
/** Letters and digits only, with where each stands in `text`; the address of a link and markup are left out. */
function letters(text: string): { plain: string; at: number[] } {
  const hidden = text.replace(/\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*\)|<[^>]*>/g, match => ' '.repeat(match.length));
  let plain = '';
  const at: number[] = [];
  let index = 0;
  for (const character of hidden) {
    if (/[\p{L}\p{N}]/u.test(character)) { const lower = character.toLowerCase(); plain += lower; for (let i = 0; i < lower.length; i++) at.push(index); }
    index += character.length;
  }
  return { plain, at };
}

/** Where the item that begins with `opening` starts in `content`, at or after `from`; -1 if it cannot be told. */
function itemStart(content: string, opening: string, from: number): number {
  const { plain, at } = letters(content);
  const wanted = letters(opening).plain;
  const first = at.findIndex(position => position >= from);
  if (first < 0) return -1;
  // The PDF's own text and MinerU's can differ further on, as in a formula; a short opening has to stand alone.
  for (const length of [24, 14, 8]) {
    const key = wanted.slice(0, length);
    if (key.length < Math.min(length, 4)) continue;
    const found = plain.indexOf(key, first);
    if (found < 0) continue;
    if (length < 24 && wanted.length > length && plain.indexOf(key, found + 1) >= 0) return -1;
    let start = at[found]!;
    // Markup, brackets and quotes that open the item belong to it.
    while (start > from && /[*_`"'“‘«([{$<]/.test(content[start - 1]!)) start--;
    return start;
  }
  return -1;
}

/** Whether a mark stands at the start of a block's text or just left of it. */
const beside = (mark: PdfMark, box: MineruBBox) => {
  const middle = (mark.box[1] + mark.box[3]) / 2;
  return middle >= box[1] - 0.004 && middle <= box[3] + 0.004 && mark.box[0] >= box[0] - 0.08 && mark.box[0] <= box[0] + 0.3 * (box[2] - box[0]);
};

/** Whether a mark opens a block: a real bullet by where it stands, anything else only if the text after it is the block's. */
function opens(mark: PdfMark, content: string): boolean {
  const wanted = letters(mark.text).plain.slice(0, 10), same = wanted.length >= 3 && letters(content).plain.replace(/^o(?=.)/, match => mark.marker === '◦' ? '' : match).startsWith(wanted);
  if (same || mark.drawn || !isBullet(mark.marker) || mark.marker === '◦') return same;
  // A dot of a diagram can stand beside a paragraph too, but the words after it are others.
  const own = letters(content).plain;
  return wanted.length < 6 || own.length < 6 || content.trimStart().startsWith('$') || own.startsWith(wanted.slice(0, 4));
}

/** A block with its bullets put back: one block for each item, and one for prose before the first. */
function withMarks(block: MineruBlock, marks: PdfMark[]): MineruBlock[] {
  const content = block.content ?? '', box = block.bbox!;
  const parts: Array<{ start: number; mark?: PdfMark }> = [{ start: 0 }];
  for (const mark of marks) {
    if ((mark.box[1] + mark.box[3]) / 2 <= box[1] + mark.line * 1.1) {
      if (parts.length === 1 && !parts[0]!.mark && opens(mark, content)) parts[0]!.mark = mark;
      continue;
    }
    // Further down only a real bullet starts an item: a dash there can be part of a sentence.
    if (!isBullet(mark.marker)) continue;
    const start = itemStart(content, mark.text, parts.at(-1)!.start + 1);
    if (start > 0) parts.push({ start, mark });
  }
  if (parts.length === 1 && !parts[0]!.mark) return [block];
  return parts.flatMap(({ start, mark }, index) => {
    let text = content.slice(start, parts[index + 1]?.start).trim();
    // The bullet of the next item, when MinerU did read it.
    if (parts[index + 1]) text = text.replace(/\s+[^\p{L}\p{N}\s.,;:!?)\]}"'”’$*]$/u, '').trim();
    if (!text) return [];
    const top = index ? mark!.box[1] : box[1], bottom = parts[index + 1]?.mark!.box[1] ?? box[3];
    const own: MineruBBox = [Math.min(box[0], mark?.box[0] ?? 1), top, box[2], Math.max(bottom, top + 0.001)];
    if (!mark) return [{ ...block, content: text, bbox: own }];
    const marker = bulletGlyph(mark.marker);
    // MinerU may have read the bullet itself, or Word's hollow one as the letter it is set with.
    const read = bulletItem(text)?.text ?? (marker === '◦' ? text.replace(/^o\s+/, '') : text);
    // An indent is measured from the bullet: a block's own edge may leave it out.
    return [{ type: 'text', content: read, bbox: own, marker, indent: mark.box[0] }];
  });
}

const TYPED = new Set(['text', 'list', 'page_footnote', 'footnote']);
/** Marks emphasis and code, mends letters and tells which box a block stands in; `runs` loses those that were placed. */
function withType(block: MineruBlock, page: number, structure: PdfStructure, runs: PdfRun[]): MineruBlock {
  const words = structure.words?.[page] ?? [];
  const mend = (text: string | undefined) => text && repairWords(text, words);
  const index = block.bbox && FRAMED.has(block.type) ? (structure.frames ?? []).filter(frame => frame.page === page).findIndex(({ box }) => {
    const x = (block.bbox![0] + block.bbox![2]) / 2, y = (block.bbox![1] + block.bbox![3]) / 2;
    return x > box[0] && x < box[2] && y > box[1] && y < box[3];
  }) : -1;
  const frame = index < 0 ? undefined : structure.frames!.filter(item => item.page === page)[index];
  let content = block.content;
  // The names and addresses at the top of a paper are read by their form, which marks would hide.
  if (content && (TYPED.has(block.type) || TITLED.has(block.type))) content = markType(content, runs, TYPED.has(block.type) && content.length >= (page ? 40 : 200));
  if (content && frame && block.type === 'text') content = breakLines(content, frame.lines);
  return {
    ...block, ...(content === undefined ? {} : { content: block.type === 'code' ? content : mend(content) }), ...(content === block.content ? {} : { plain: block.content }), ...(frame ? { box: page * 100 + index + 1 } : {}),
    ...(block.captions ? { captions: block.captions.map(caption => ({ ...caption, content: caption.content && mend(markType(caption.content, runs, false)) })) } : {}),
  };
}
const TITLED = new Set(['paragraph_title', 'title', 'ref_text']);
const FRAMED = new Set(['text', 'list', 'paragraph_title', 'equation', 'interline_equation']);

/** Adds what the PDF shows to MinerU's pages. */
export function applyStructure(result: MineruResult, structure: PdfStructure): MineruResult {
  if (!structure.marks.length && !structure.heads.length && !structure.frames?.length && !structure.runs?.length && !Object.keys(structure.words ?? {}).length) return result;
  return { ...result, pages: result.pages.map(page => {
    const marks = structure.marks.filter(mark => mark.page === page.page_idx).sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
    const heads = structure.heads.filter(head => head.page === page.page_idx);
    const runs = (structure.runs ?? []).filter(run => run.page === page.page_idx);
    const taken = new Map<MineruBlock, PdfMark[]>();
    for (const mark of marks) {
      // Among columns and nested boxes, the block whose text starts closest to the bullet.
      const block = page.blocks.filter(item => LISTED.has(item.type) && item.bbox && item.content?.trim() && beside(mark, item.bbox))
        .sort((a, b) => Math.abs(a.bbox![0] - mark.box[0]) - Math.abs(b.bbox![0] - mark.box[0]))[0];
      if (block && (block.type !== 'paragraph_title' || isBullet(mark.marker))) taken.set(block, [...taken.get(block) ?? [], mark]);
    }
    return { ...page, blocks: page.blocks.flatMap(block => {
      const own = taken.get(block);
      if (own) return withMarks(block, own);
      if ((block.type === 'header' || block.type === 'page_header') && block.bbox) {
        const [x0, y0, x1, y1] = block.bbox;
        const same = heads.some(({ box, text }) => (box[1] + box[3]) / 2 >= y0 - 0.005 && (box[1] + box[3]) / 2 <= y1 + 0.005 && box[0] < x1 && box[2] > x0
          && letters(block.content ?? '').plain.slice(0, 12) === letters(text).plain.slice(0, 12));
        if (same) return [{ ...block, type: 'paragraph_title' }];
      }
      return [block];
    }).map(block => withType(block, page.page_idx, structure, runs)) };
  }) };
}
