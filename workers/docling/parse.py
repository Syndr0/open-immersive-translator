"""Docling layout adapter for papers.

Usage: parse.py INPUT.pdf ASSET_DIR [agent|local]
Stdout is one JSON object: {"pageCount": n, "blocks": [...]}. Figures are
written to ASSET_DIR as figure-N.png and formula crops as formula-N.png.

Formula mode "agent" (default) skips Docling's formula model, which is slow on
a laptop CPU: each formula is kept as an image for an AI agent to read later.
"local" runs the model and keeps an image only where it fails.
"""
import contextlib
import json
import re
import sys

NUMBERING = re.compile(r"^(\d+(?:\.\d+)*|[A-Z](?:\.\d+)*)\.?\s+\S")
REFERENCES = re.compile(r"^(?:\d+\.?\s*)?(?:references|bibliography)$", re.I)
IMAGES_SCALE = 2.0


def convert(path, ocr, formulas):
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption

    options = PdfPipelineOptions()
    options.do_ocr = ocr
    options.do_table_structure = False
    options.do_formula_enrichment = formulas == "local"
    options.generate_picture_images = True
    options.generate_page_images = True  # Crops tables and unread formulas directly from the page image.
    options.images_scale = IMAGES_SCALE
    converter = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options)})
    return converter.convert(path).document


def table_markdown(item):
    rows = [[" ".join(cell.text.split()) for cell in row] for row in item.data.grid]
    rows = [row for row in rows if any(row)]
    if not rows:
        return ""
    width = max(len(row) for row in rows)
    line = lambda row: "| " + " | ".join((row[i] if i < len(row) else "").replace("|", "\\|") for i in range(width)) + " |"
    return "\n".join([line(rows[0]), "|" + " --- |" * width, *map(line, rows[1:])])


def heading_level(text, first):
    if first:
        return 1
    match = NUMBERING.match(text)
    return min(4, match.group(1).count(".") + 2) if match else 2


def blocks_from(document, asset_dir):
    from docling_core.types.doc import CodeItem, DocItemLabel, FormulaItem, GroupItem, GroupLabel, ListItem, PictureItem, SectionHeaderItem, TableItem, TextItem

    blocks, skipped, counts = [], set(), {"figure": 0, "formula": 0, "table": 0}
    in_references, seen_heading = False, False

    def save_image(item, kind="figure"):
        image = item.get_image(document)
        if image is None:
            return None, None
        counts[kind] += 1
        name = f"{kind}-{counts[kind]}.png"
        image.save(f"{asset_dir}/{name}", "PNG", optimize=True)
        width_pt = round(image.width / IMAGES_SCALE, 1) if getattr(image, "width", 0) > 0 else None
        return name, width_pt

    def page(item):
        return item.prov[0].page_no if getattr(item, "prov", None) else None

    def inline_text(group):
        parts = []
        for ref in group.children:
            child = ref.resolve(document)
            skipped.add(child.self_ref)
            if isinstance(child, FormulaItem):
                parts.append(f"${child.text.strip()}$" if child.text.strip() else (child.orig or ""))
            elif isinstance(child, TextItem):
                parts.append(child.text)
        return " ".join(part for part in parts if part).strip()

    for item, _level in document.iterate_items(with_groups=True):
        if item.self_ref in skipped:
            continue
        if isinstance(item, GroupItem):
            if item.label == GroupLabel.INLINE:
                text = inline_text(item)
                first_child = item.children[0].resolve(document) if item.children else None
                if text:
                    blocks.append({"type": "reference" if in_references else "paragraph", "text": text, "page": page(first_child) if first_child else None})
            continue
        if isinstance(item, PictureItem):
            name, width_pt = save_image(item)
            if name:
                block = {"type": "figure", "text": "", "asset": name, "page": page(item)}
                if width_pt:
                    block["widthPt"] = width_pt
                blocks.append(block)
            continue
        if isinstance(item, TableItem):
            name, width_pt = save_image(item, "table")
            if name:
                block = {"type": "table", "text": "", "asset": name, "page": page(item)}
                if width_pt:
                    block["widthPt"] = width_pt
                blocks.append(block)
            else:
                text = table_markdown(item)
                if text:
                    blocks.append({"type": "table", "text": text, "page": page(item)})
            continue
        if not isinstance(item, TextItem):
            continue
        text = " ".join(item.text.split()) if not isinstance(item, (CodeItem, FormulaItem)) else item.text.strip()
        label = item.label
        if label in (DocItemLabel.PAGE_HEADER, DocItemLabel.PAGE_FOOTER):
            continue
        if isinstance(item, FormulaItem):
            if text:
                blocks.append({"type": "formula", "text": text, "page": page(item)})
            else:
                # Unread formula: the crop is shown until an agent supplies LaTeX. The
                # text-layer reading is a hint for that agent, not a rendering.
                name, width_pt = save_image(item, "formula")
                if name:
                    block = {"type": "formula", "text": "", "asset": name, "hint": " ".join((item.orig or "").split())[:2000], "page": page(item)}
                    if width_pt:
                        block["widthPt"] = width_pt
                    blocks.append(block)
            continue
        if not text:
            continue
        if isinstance(item, CodeItem):
            blocks.append({"type": "code", "text": text, "page": page(item)})
        elif isinstance(item, SectionHeaderItem) or label == DocItemLabel.TITLE:
            in_references = bool(REFERENCES.match(text))
            blocks.append({"type": "heading", "text": text, "level": heading_level(text, not seen_heading or label == DocItemLabel.TITLE), "page": page(item)})
            seen_heading = True
        elif label == DocItemLabel.CAPTION:
            blocks.append({"type": "caption", "text": text, "page": page(item)})
        elif label == DocItemLabel.FOOTNOTE:
            blocks.append({"type": "footnote", "text": text, "page": page(item)})
        elif in_references:
            blocks.append({"type": "reference", "text": text, "page": page(item)})
        elif isinstance(item, ListItem):
            marker = (item.marker or "").strip()
            blocks.append({"type": "list", "text": text, "marker": marker if marker not in ("", "-", "·", "•") else "•", "page": page(item)})
        else:
            blocks.append({"type": "paragraph", "text": text, "page": page(item)})
    return blocks


def main():
    source, asset_dir = sys.argv[1], sys.argv[2]
    formulas = "local" if len(sys.argv) > 3 and sys.argv[3] == "local" else "agent"
    # Keep conversion progress and model logging away from the JSON protocol.
    with contextlib.redirect_stdout(sys.stderr):
        document = convert(source, ocr=False, formulas=formulas)
        # A scan has no text layer: recognize it instead of returning an empty paper.
        if sum(len(item.text) for item, _ in document.iterate_items() if hasattr(item, "text")) < 200:
            document = convert(source, ocr=True, formulas=formulas)
        blocks = blocks_from(document, asset_dir)
        page_count = len(document.pages)
    print(json.dumps({"pageCount": page_count, "blocks": blocks}, ensure_ascii=False))


if __name__ == "__main__":
    main()
