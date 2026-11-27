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

Version 0.1.0, early. Written against the reader source of Zotero 10.0.8.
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
showing it. The plugin reads that map and draws the list. It does not parse the PDF itself.

## Limits

- PDFs longer than 100 pages: Zotero does not compute the citation map, so nothing is shown.
- Scanned PDFs without a text layer: no data.
- Only references that Zotero matched to at least one in-text citation respond to a click.
  Matching mistakes (most often with author–year styles) are Zotero's and show up here unchanged.
- Classic PDF view only: no reader mode, no second pane of the split view, no EPUB or snapshots.
- The plugin uses internal, undocumented parts of the Zotero reader. A Zotero update can rename
  them; the list then stops appearing, and the reader itself keeps working.

## Build and test

No dependencies and no build tooling.

```bash
node --test test/     # unit tests for lib.js
./build.sh            # writes cite-backlinks.xpi
```

| File | Purpose |
|---|---|
| `manifest.json` | plugin metadata |
| `bootstrap.js` | startup / shutdown |
| `lib.js` | pure logic: hit-testing, ordering of the rows |
| `cite-backlinks.js` | hooks into the reader, draws the popup |

## License

MIT
