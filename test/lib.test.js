const test = require("node:test");
const assert = require("node:assert/strict");
const lib = require("../lib.js");

const overlay = (type, pageIndex, rects, extra = {}) => ({ type, position: { pageIndex, rects }, ...extra });
const point = (pageIndex, x, y) => ({ pageIndex, rects: [[x, y, x, y]] });
const citation = (pageIndex, offset, text) => ({ text, offset, position: { pageIndex, rects: [[offset, 0, offset + 5, 10]] } });

test("isPointInRects is true inside the second rect and false outside all rects", () => {
  const rects = [[0, 0, 10, 10], [20, 20, 30, 30]];

  assert.equal(lib.isPointInRects([25, 25], rects), true);
  assert.equal(lib.isPointInRects([15, 15], rects), false);
});

test("isPointInRects accepts a point in the gap between lines when padding covers it", () => {
  const rects = [[0, 12, 100, 20], [0, 0, 100, 10]];

  assert.equal(lib.isPointInRects([50, 11], rects), false);
  assert.equal(lib.isPointInRects([50, 11], rects, 2), true);
});

test("findOverlayAt ignores overlays of another type and of another page", () => {
  const overlays = [
    overlay("citation", 0, [[0, 0, 10, 10]]),
    overlay("reference", 1, [[0, 0, 10, 10]]),
    overlay("reference", 0, [[0, 0, 10, 10]], { citations: [] }),
  ];

  const found = lib.findOverlayAt(overlays, point(0, 5, 5), "reference");

  assert.equal(found, overlays[2]);
  assert.equal(lib.findOverlayAt(overlays, point(2, 5, 5), "reference"), undefined);
});

test("findOverlayAt returns undefined when the point hits nothing", () => {
  const overlays = [overlay("reference", 0, [[0, 0, 10, 10]])];

  assert.equal(lib.findOverlayAt(overlays, point(0, 50, 50), "reference"), undefined);
});

test("isSamePosition is false when there is no remembered position yet", () => {
  const position = { pageIndex: 0, rects: [[0, 0, 10, 10]] };

  assert.equal(lib.isSamePosition(position, null), false);
  assert.equal(lib.isSamePosition(position, { pageIndex: 0, rects: [[0, 0, 10, 10]] }), true);
});

test("buildRows marks no row when the remembered citation belongs to another reference", () => {
  const citations = [citation(0, 40, "[7]"), citation(1, 300, "[7]")];

  const rows = lib.buildRows(citations, { pageIndex: 9, rects: [[1, 1, 2, 2]] }, []);

  assert.deepEqual(rows.map(r => r.isOrigin), [false, false]);
  assert.deepEqual(rows.map(r => r.offset), [40, 300]);
});

test("buildRows orders citations by reading order (document offset)", () => {
  const citations = [citation(3, 900, "[7]"), citation(0, 40, "[7]"), citation(1, 300, "[5-8]")];

  const rows = lib.buildRows(citations, null, ["i", "1", "2", "3"]);

  assert.deepEqual(rows.map(r => r.pageLabel), ["i", "1", "3"]);
  assert.deepEqual(rows.map(r => r.text), ["[7]", "[5-8]", "[7]"]);
  assert.equal(rows.some(r => r.isOrigin), false);
});

test("buildRows puts the citation the reader came from first", () => {
  const citations = [citation(0, 40, "[7]"), citation(1, 300, "[7]"), citation(3, 900, "[7]")];

  const rows = lib.buildRows(citations, citations[1].position, []);

  assert.deepEqual(rows.map(r => r.isOrigin), [true, false, false]);
  assert.deepEqual(rows.map(r => r.position.pageIndex), [1, 0, 3]);
});

test("buildRows falls back to the page number when the page has no label", () => {
  const rows = lib.buildRows([citation(4, 10, "[1]")], null, ["i", "ii"]);

  assert.equal(rows[0].pageLabel, "5");
});

test("buildRows does not mutate its input", () => {
  const citations = [citation(3, 900, "[7]"), citation(0, 40, "[7]")];
  const snapshot = JSON.stringify(citations);

  lib.buildRows(citations, citations[0].position, []);

  assert.equal(JSON.stringify(citations), snapshot);
});

test("contextSnippet keeps the last words before a superscript and brackets its number", () => {
  const before = "Clonal structure was previously inferred from somatic mutations in tumours";

  assert.equal(lib.contextSnippet(before, "12", 30), "…somatic mutations in tumours [12]");
});

test("contextSnippet keeps short text whole and does not double brackets", () => {
  assert.equal(lib.contextSnippet("  as shown  ", "[3–5]", 30), "as shown [3–5]");
  assert.equal(lib.contextSnippet("", "(7)", 30), "(7)");
});

test("readingRows puts the citation the reader came from first and keeps the rest in order", () => {
  const citations = [{ before: "first", text: "1" }, { before: "second", text: "1" }, { before: "third", text: "1" }];

  const rows = lib.readingRows(citations, 1, 30);

  assert.deepEqual(rows.map(row => [row.index, row.isOrigin]), [[1, true], [0, false], [2, false]]);
  assert.equal(rows[0].label, "second [1]");
});

test("readingRows without an origin keeps document order", () => {
  const rows = lib.readingRows([{ before: "a", text: "2" }, { before: "b", text: "2" }], -1, 30);

  assert.deepEqual(rows.map(row => row.index), [0, 1]);
  assert.equal(rows.some(row => row.isOrigin), false);
});

test("contextSnippet leaves a figure mention without brackets", () => {
  assert.equal(lib.contextSnippet("as shown in", "Fig. 2b", 30), "as shown in Fig. 2b");
});
