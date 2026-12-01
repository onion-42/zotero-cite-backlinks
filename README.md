# Cite Backlinks for Zotero

In Zotero's PDF reader a click on an in-text citation takes you to the reference list.
This plugin adds the way back: **click a reference entry and get a list of every place in the
text where it is cited.** Click a row to jump there.

```
Cited in 3 places
↩ came from here · p. 4 · [12]
p. 2 · [12]
p. 9 · [11–13]
```

- The citation you last clicked is listed first and marked `↩ came from here`.
- The jump flashes the citation and is recorded in the reader history, so the built-in
  **Back** (`Alt+←`, or `Ctrl+[` on Linux, `Cmd+[` on macOS) returns you to the reference list.
- The PDF is not modified, no annotations are created, nothing is sent over the network.

## Status

Version 0.5.1, early. Written against the reader source of Zotero 10.0.8.
The logic is unit-tested; testing inside Zotero on real papers is in progress, so expect rough edges.
Please open an issue with the paper's DOI if a reference does not respond.

## Install

1. Build `cite-backlinks.xpi` (see "Build and test" below). There is no packaged release yet.
2. In Zotero: `Tools → Plugins → ⚙ → Install Plugin From File…` and pick the file.
3. Reopen any PDF tab that was already open.

Requires Zotero 10.

## How it works

Zotero's reader already matches in-text citations to reference entries (that is what powers the
citation preview popup), and it keeps the reverse map — reference → citations — in memory without
showing it. The plugin reads that map and draws the list.

### Fallback detector (0.2.0)

Zotero often fails to find the reference list, and then links no citation at all, superscripts
included. The most common cause is a manuscript with **line numbers in the margin** (bioRxiv,
medRxiv, submitted versions): Zotero takes the line numbers for reference numbers. Several journal
layouts fail as well.

For numbered styles (`¹²`, `[12]`, `(12)`) the plugin then runs its own detector on the page text:

1. drops margin line numbers (a long run of lines that start with consecutive numbers);
2. finds the reference list under a `References` / `Bibliography` heading, entries numbered
   `1.`, `[1]` or `1 Author`;
3. finds citations: superscript numbers, `[n]` and `(n)`, keeping only the citation type that
   reaches the most references (so equation numbers and enumerations are left out).

When it links at least 5 citations and more than twice as many as Zotero, its result replaces
Zotero's in the open reader. Zotero's own click on a citation (jump + preview) then works too.
The detector never touches author–year styles and never edits the PDF.

On 7 test papers Zotero linked 0–4 citations in 6 of them; the fallback linked 26–96 in each.
A paper where Zotero already works (190 citations) is left alone.

### Reading mode (0.3.0)

Reading mode renders its own HTML from Zotero's structured text. When Zotero missed the reference
list there, superscript citations are plain text. The plugin then finds the numbered entries
(`1. Author`, `2. Author`, …) in that HTML and wraps each superscript that cites known entries in the
same kind of link Zotero renders itself, so a click scrolls to the entry. Only the elements around
the superscript change, never its text, so highlights, notes and search are unaffected.
The same rule applies: at least 5 links and more than twice as many as Zotero's own.

### "Cited in" in reading mode (0.4.0)

A click on a reference entry in reading mode opens the same list. Reading mode has no page numbers,
so each row shows the last words before the citation: `↩ came from here · …stress [3,4]`.
Zotero often puts several entries into one paragraph there; the click position decides which entry
is meant, and the list holds every superscript that cites its number. Picking a row scrolls to the
citation, outlines it for a moment and records a history point, so Back returns to the list.
For papers where Zotero linked the citations itself, the list holds every link to the clicked block.

### Figure links (0.5.0)

Mentions of figures become links to their caption, in the PDF view and in reading mode:
`Fig. 2b` → the caption of Figure 2, `Supplementary Fig. 4a` → Supplementary Figure 4,
`Extended Data Fig. 1` → Extended Data Figure 1. Panels lead to the figure; a range (`Figs. 3–5`)
leads to its first figure. A click on the caption label (`Figure 2.`) opens the same
"Cited in" list, with the mention you came from first.

- Caption labels found: `Figure 1.`, `Fig. 1 |`, `Fig1 |`, `Fig 1`, `F I G U R E 1`, `Figure S1.`,
  `Supplementary Figure 1:`, `Extended Data Fig. 1 |`, also after a margin line number.
- A supplementary or extended-data figure without its own caption in the document leads to the
  `Supplementary Information` / `Supplementary Methods` / `Extended Data` heading when there is one,
  and stays plain text otherwise (supplementary files are often separate PDFs).
- In the PDF view the first line of the caption is the clickable label; Zotero's own click and
  preview on a mention work as for references. In reading mode the label is coloured as a link.
- Reading mode: the mention is wrapped in a link without changing its text; bold word starts from
  Easy Read before or after do not matter.
- Reading mode shows only what Zotero renders there: a caption Zotero marks as page furniture
  (some preprint layouts) is absent, and mentions of it stay plain text.

On 8 test papers every caption was found and no other line was taken for one (3–106 linked
mentions per paper).

## Limits

- PDFs longer than 100 pages: Zotero does not compute the citation map, so nothing is shown.
- Scanned PDFs without a text layer: no data.
- Only references matched to at least one in-text citation respond to a click.
  Matching mistakes with author–year styles are Zotero's and show up here unchanged.
- Fallback detector: numbered styles only. Superscript author markers on the first page and
  affiliation lists are skipped by simple rules; an unusual layout can still let one through.
- Reading mode: `[n]` and `(n)` stay unlinked.
- When several entries share one block of reading mode, a click on a superscript scrolls to that
  block, not to the exact entry.
- The plugin uses internal, undocumented parts of the Zotero reader. A Zotero update can rename
  them; the list then stops appearing, and the reader itself keeps working.

## Build and test

No dependencies and no build tooling.

```bash
node --test test/     # unit tests for lib.js, detector.js and figures.js
./build.sh            # writes cite-backlinks.xpi

# Compare Zotero's own detector with the fallback on a real PDF (uses the local Zotero install,
# ZOTERO_DIR defaults to ~/.local/share/zotero; nothing from the PDF is written to the repo)
node tools/zotero-detector.mjs paper.pdf
```

| File | Purpose |
|---|---|
| `manifest.json` | plugin metadata |
| `bootstrap.js` | startup / shutdown |
| `lib.js` | pure logic: hit-testing, ordering of the rows |
| `detector.js` | pure logic: fallback detector for numbered citations |
| `figures.js` | pure logic: figure captions and mentions |
| `tools/zotero-detector.mjs` | dev tool: runs both detectors on a PDF |
| `tools/diagnose-run-javascript.js` | paste into Zotero's Run JavaScript: version, link counts, recent plugin errors |
| `cite-backlinks.js` | hooks into the reader, draws the popup |

## License

MIT
