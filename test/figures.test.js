const test = require("node:test");
const assert = require("node:assert/strict");
const figures = require("../figures.js");
const { makePage } = require("./pages.js");

const words = text => text.split(" ");
const pick = ({ kind, number }) => ({ kind, number });

test("figureCaption reads the common caption labels", () => {
  assert.deepEqual(pick(figures.figureCaption("Figure 1. Clonal embeddings with clone2vec")), { kind: "main", number: 1 });
  assert.deepEqual(pick(figures.figureCaption("F I G U R E 2 PSC pathogenesis through time")), { kind: "main", number: 2 });
  assert.deepEqual(pick(figures.figureCaption("Fig 3")), { kind: "main", number: 3 });
  assert.deepEqual(pick(figures.figureCaption("Extended Data Fig1 | Slice-wise composition")), { kind: "extended", number: 1 });
  assert.deepEqual(pick(figures.figureCaption("Supplementary Figure 4: Marker genes")), { kind: "supplementary", number: 4 });
  assert.deepEqual(pick(figures.figureCaption("Figure S4. Marker genes")), { kind: "supplementary", number: 4 });
});

test("figureCaption gives the label span and skips a leading line number", () => {
  const text = "401 Fig1 | UniST pipeline";

  const caption = figures.figureCaption(text);

  assert.equal(text.slice(caption.start, caption.end), "Fig1 |");
});

test("figureCaption rejects sentences that start with a figure mention", () => {
  assert.equal(figures.figureCaption("Fig. 12), suggesting that major programs"), null);
  assert.equal(figures.figureCaption("Figure 2c-f provide an example slice"), null);
  assert.equal(figures.figureCaption("Figure 1 shows the pipeline"), null);
});

test("figureMentions finds main, supplementary and extended mentions with panels", () => {
  const text = "as shown (Fig. 2b,d; Supplementary Fig. 4a) and Figs. 3–5, Fig. S4k-l, Extended Data Fig. 1.";

  const found = figures.figureMentions(text, 0);

  assert.deepEqual(found.map(m => [m.kind, m.number, text.slice(m.start, m.end)]), [
    ["main", 2, "Fig. 2b,d"],
    ["supplementary", 4, "Supplementary Fig. 4a"],
    ["main", 3, "Figs. 3"],
    ["supplementary", 4, "Fig. S4k-l"],
    ["extended", 1, "Extended Data Fig. 1"],
  ]);
});

test("figureMentions ignores words that only contain the letters and text before the start", () => {
  assert.deepEqual(figures.figureMentions("Configure 3 options", 0), []);
  assert.deepEqual(figures.figureMentions("Figure 1. Title, see Fig. 2", 9).map(m => m.number), [2]);
});

test("isSupplementarySection accepts headings only", () => {
  assert.equal(figures.isSupplementarySection("Supplementary Information"), true);
  assert.equal(figures.isSupplementarySection("1786 Supplementary Methods"), true);
  assert.equal(figures.isSupplementarySection("Extended Data"), true);
  assert.equal(figures.isSupplementarySection("Supplementary Fig. 4 shows the data"), false);
});

test("readingFigures takes the first caption per figure and figureTarget falls back to the section", () => {
  const blocks = [
    { id: "a", text: "Results: see Fig. 1" },
    { id: "b", text: "Figure 1. Title" },
    { id: "c", text: "Figure 1. Again" },
    { id: "d", text: "Supplementary Information" },
  ];

  const found = figures.readingFigures(blocks);

  assert.equal(figures.figureTarget(found, { kind: "main", number: 1 }), "b");
  assert.equal(figures.figureTarget(found, { kind: "supplementary", number: 3 }), "d");
  assert.equal(figures.figureTarget(found, { kind: "main", number: 2 }), null);
  assert.equal(found.byId.get("b").end, "Figure 1.".length);
});

test("figureTarget leaves supplementary mentions alone without a section", () => {
  const found = figures.readingFigures([{ id: "b", text: "Figure 1. Title" }]);

  assert.equal(figures.figureTarget(found, { kind: "supplementary", number: 1 }), null);
});

test("detectFigures links PDF mentions to the first line of their caption", () => {
  const body = makePage(0, [
    words("Clones were embedded (Fig. 1a) and grouped"),
    words("into archetypes (Fig. 2, Supplementary Fig. 3)."),
  ]);
  const captions = makePage(1, [
    words("Figure 1. Clonal embeddings"),
    words("a. Schematic of the method."),
    words("Figure 2. Archetypes"),
  ]);

  const result = figures.detectFigures([body, captions]);

  const citations = result.overlays.filter(o => o.type === "citation");
  const references = result.overlays.filter(o => o.type === "reference");
  assert.deepEqual(citations.map(o => o.word.map(c => c.c).join("")), ["Fig.1a", "Fig.2"]);
  assert.equal(references.length, 2);
  assert.equal(references[0].position.pageIndex, 1);
  assert.equal(references[0].citations.length, 1);
  assert.equal(references[0].references[0].text, "Figure 1. Clonal embeddings");
});

test("addFigureOverlays keeps Zotero's overlays and drops internal links under a figure mention", () => {
  const ours = { type: "citation", position: { pageIndex: 0, rects: [[10, 10, 40, 20]] } };
  const link = { type: "internal-link", position: { pageIndex: 0, rects: [[12, 12, 30, 18]] } };
  const citation = { type: "citation", position: { pageIndex: 0, rects: [[100, 10, 120, 20]] } };

  const merged = figures.addFigureOverlays([link, citation], [ours]);

  assert.deepEqual(merged, [citation, ours]);
});

test("a caption with punctuation after the number wins over an earlier body line", () => {
  const blocks = [
    { id: "body", text: "Figure 2 T cells were sorted before sequencing" },
    { id: "caption", text: "Figure 2. Archetypes of T cell clones" },
  ];

  const found = figures.readingFigures(blocks);

  assert.equal(figures.figureTarget(found, { kind: "main", number: 2 }), "caption");
  assert.equal(found.byId.has("body"), false);
});
