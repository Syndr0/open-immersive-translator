# MinerU parser for papers and lecture notes

[MinerU](https://github.com/opendatalab/MinerU) reads PDFs with layout and formula models and returns LaTeX for **both display and inline math**, plus tables, figures with captions, footnotes and references. It is the recommended parser for math-heavy documents.

Measured on a Mac mini (M4, 16 GB), models loaded:

| Document | Pages | First pages shown | Whole document |
| --- | --- | --- | --- |
| Lecture notes with ~30 equations | 10 | 5.6 s | 67 s |
| arXiv paper, light on math | 15 | 1.8 s | 10 s |
| The same file uploaded again | any | under 0.1 s | under 0.1 s |

Time grows with the amount of math, not the page count. The first document after starting the API waits about 15–30 s more while the models load.

## Install

Python 3.11–3.14. From the repository root:

```sh
python3.12 -m venv .venv-mineru
.venv-mineru/bin/pip install "mineru>=4.2,<5"
.venv-mineru/bin/mineru-kit models download --tier standard
```

That is about 1.6 GB of packages and 2 GB of models (in `~/.mineru`). On Apple Silicon it uses the GPU (MPS); `mineru-kit hardware detect` shows the recommended tier.

Then set in `.env` and restart the API:

```dotenv
PARSER=mineru
```

## How it runs

The API starts MinerU's own local service (`mineru-kit api-server`, bound to 127.0.0.1) when it starts, keeps its models loaded, and stops it on shutdown. If that service crashes, the next import starts it again.

A PDF is read in parts: the first 2 pages, then 4 pages at a time. The upload returns as soon as the first part is read, and the reader shows the remaining pages as they arrive ("2 of 10 pages read"). Translate can be pressed as soon as the first pages show: the pages already read are translated first, and the rest as they arrive. Formula repair opens once every page is in. Reading in parts costs about 2% extra time on math-heavy notes and 1–2 s on light papers. If MinerU fails partway, the pages already read are kept and the rest come from the PDF text layer, with a note.

The file's SHA-256 is checked before parsing. Uploading a file that was already read completely with the same parser and tier reuses that result, including formulas an agent has repaired since, so nothing is parsed twice.

Formula recognition itself (MinerU's formula model, its batching and image crops) happens inside MinerU and is set by its tier: `basic` is about twice as fast as `standard` on formula-heavy notes but misreads more formulas, so `standard` stays the default. Settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `MINERU_COMMAND` | `.venv-mineru/bin/mineru-kit` | The MinerU command |
| `MINERU_TIER` | `standard` | `flash`, `basic`, `standard` or `advanced` |
| `MINERU_PORT` | `8793` | Port for the service the API starts |
| `MINERU_URL` | | Use an already running MinerU service on this computer instead (loopback only) |
| `MINERU_FIRST_PAGES` | `2` | Pages in the first part, shown first |
| `MINERU_CHUNK_PAGES` | `4` | Pages in each later part |

If MinerU is missing or fails on a file, the import falls back to Docling (when `DOCLING_PYTHON` is set), then to the built-in parser, and the document carries a note saying so. Each display formula keeps a cropped image next to its LaTeX, so an AI agent can check or repair it with the `get_formulas` / `save_formulas` MCP tools.

## Licence

MinerU uses the MinerU Open Source License: Apache 2.0 plus two conditions. A commercial licence is needed above 100 million monthly active users or USD 20 million monthly revenue, and an online service built on it must say it uses MinerU. It is installed separately and is not part of this repository.
