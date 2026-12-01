const test = require("node:test");
const assert = require("node:assert/strict");
const detector = require("../detector.js");

// Synthetic page chars in the shape of Zotero's structured chars (PDF coordinates, y grows upwards).
// A line is a list of words; a word written as "^1,2" is set as a superscript.
const BODY_SIZE = 10;
const SUP_SIZE = 6;
const LINE_STEP = 14;

function makePage(pageIndex, lines) {
  let chars = [];
  lines.forEach((words, lineIndex) => {
    let baseline = 700 - lineIndex * LINE_STEP;
    let x = 50;
    let lineChars = [];
    words.forEach((word, wordIndex) => {
      let isSup = word.startsWith("^");
      let text = isSup ? word.slice(1) : word;
      let size = isSup ? SUP_SIZE : BODY_SIZE;
      let bottom = isSup ? baseline + 4 : baseline - 2;
      for (let i = 0; i < text.length; i++) {
        let rect = [x, bottom, x + size * 0.5, bottom + size];
        lineChars.push({ c: text[i], rect, fontSize: size, fontName: isSup ? "Sup" : "Body", pageIndex });
        x += size * 0.5;
      }
      let isGluedToNext = words[wordIndex + 1]?.startsWith("^");
      if (!isGluedToNext && wordIndex < words.length - 1) {
        lineChars[lineChars.length - 1].spaceAfter = true;
        x += 3;
      }
    });
    if (!lineChars.length) {
      return;
    }
    let lineRect = [
      Math.min(...lineChars.map(c => c.rect[0])), Math.min(...lineChars.map(c => c.rect[1])),
      Math.max(...lineChars.map(c => c.rect[2])), Math.max(...lineChars.map(c => c.rect[3])),
    ];
    for (let char of lineChars) {
      char.inlineRect = [char.rect[0], lineRect[1], char.rect[2], lineRect[3]];
    }
    lineChars[lineChars.length - 1].lineBreakAfter = true;
    chars.push(...lineChars);
  });
  chars.forEach((char, i) => { char.offset = i; });
  return chars;
}

const words = text => text.split(" ");
const citationTexts = result => result.overlays
  .filter(o => o.type === "citation")
  .map(o => o.word.map(c => c.c).join(""));

function referencePage(pageIndex, count, { prefix = n => `${n}.`, lineNumberFrom = null } = {}) {
  let lines = [words("References")];
  for (let n = 1; n <= count; n++) {
    lines.push(words(`${prefix(n)} Author${n} A. Title of paper ${n}. Journal ${n}, 1-10 (2020).`));
    lines.push(words("Continued title line."));
  }
  if (lineNumberFrom !== null) {
    lines = lines.map((line, i) => [String(lineNumberFrom + i), ...line]);
  }
  return makePage(pageIndex, lines);
}

test("findLineNumberLines flags a long run of consecutive leading numbers", () => {
  let lines = [];
  for (let i = 0; i < 25; i++) {
    lines.push(words(`${100 + i} some body text here`));
  }
  let flat = detector.flatten([makePage(0, lines)]);

  let flagged = detector.findLineNumberLines(flat.chars, detector.splitLines(flat.chars));

  assert.equal(flagged.size, 25);
});

test("findLineNumberLines ignores a few numbered lines", () => {
  let lines = [words("1 first"), words("2 second"), words("3 third"), words("plain text")];
  let flat = detector.flatten([makePage(0, lines)]);

  let flagged = detector.findLineNumberLines(flat.chars, detector.splitLines(flat.chars));

  assert.equal(flagged.size, 0);
});

test("detectCitations matches superscript citations to a numbered reference list", () => {
  let body = makePage(0, [
    words("Abstract"),
    [...words("Cells compensate for losses"), "^1,2", ...words("and expand under stress"), "^3–5"],
  ]);

  let result = detector.detectCitations([body, referencePage(1, 6)]);

  assert.equal(result.referenceCount, 6);
  assert.deepEqual(citationTexts(result), ["1,2", "3–5"]);
  let second = result.overlays.find(o => o.type === "citation" && o.references.length === 3);
  assert.deepEqual(second.references.map(r => r.index), [3, 4, 5]);
});

test("detectCitations finds the reference list despite margin line numbers", () => {
  let bodyLines = [];
  for (let i = 0; i < 24; i++) {
    bodyLines.push(words(`${i + 1} filler text of the methods section`));
  }
  bodyLines.push([String(25), ...words("as described before"), "^2"]);
  let body = makePage(0, bodyLines);

  let result = detector.detectCitations([body, referencePage(1, 5, { lineNumberFrom: 26 })]);

  assert.equal(result.referenceCount, 5);
  assert.deepEqual(citationTexts(result), ["2"]);
  let reference = result.overlays.find(o => o.type === "reference");
  assert.equal(reference.references[0].text.startsWith("2. Author2"), true);
});

test("detectCitations reads bracket citations and a [n] reference list", () => {
  let body = makePage(0, [words("as shown in [2] and [1,3]")]);

  let result = detector.detectCitations([body, referencePage(1, 5, { prefix: n => `[${n}]` })]);

  assert.deepEqual(citationTexts(result), ["[2]", "[1,3]"]);
});

test("detectCitations drops parenthesised years and exponents", () => {
  let body = makePage(0, [
    [...words("cells (2) grew to 10"), "^6", ...words("per ml in (2014) and (1–3)")],
  ]);

  let result = detector.detectCitations([body, referencePage(1, 5)]);

  assert.deepEqual(citationTexts(result), ["(2)", "(1–3)"]);
});

test("detectCitations drops a run with any number outside the reference list (ORCID)", () => {
  let body = makePage(0, [
    words("Abstract"),
    [...words("Ann"), "^0000-0002-3364-1838", ...words("text"), "^2"],
  ]);

  let result = detector.detectCitations([body, referencePage(1, 5)]);

  assert.deepEqual(citationTexts(result), ["2"]);
});

test("detectCitations ignores affiliation superscripts above the abstract", () => {
  let body = makePage(0, [
    ["Ann", "^1", "Bob", "^2"],
    words("Abstract"),
    [...words("Text cites"), "^3"],
  ]);

  let result = detector.detectCitations([body, referencePage(1, 5)]);

  assert.deepEqual(citationTexts(result), ["3"]);
});

test("detectCitations keeps only the main citation type (no enumerations or equation numbers)", () => {
  let body = makePage(0, [
    words("as shown in [2] and [1,3] and [4]"),
    words("three steps: (1) load, (2) fit"),
  ]);

  let result = detector.detectCitations([body, referencePage(1, 5, { prefix: n => `[${n}]` })]);

  assert.deepEqual(citationTexts(result), ["[2]", "[1,3]", "[4]"]);
});

test("detectCitations skips a superscript that starts a line (affiliation list)", () => {
  let body = makePage(0, [
    words("Abstract"),
    [...words("Text cites"), "^3"],
    ["^2", ...words("University of Somewhere, City")],
  ]);

  let result = detector.detectCitations([body, referencePage(1, 5)]);

  assert.deepEqual(citationTexts(result), ["3"]);
});

test("detectCitations skips author markers on the first page without an abstract heading", () => {
  let body = makePage(0, [
    ["Ann", "^1,2", ",", "Bob", "^3", "&", "Cy", "^2"],
    [...words("Text cites"), "^4", ...words("here.")],
  ]);

  let result = detector.detectCitations([body, referencePage(1, 5)]);

  assert.deepEqual(citationTexts(result), ["4"]);
});

function unheadedPage(pageIndex, count) {
  let lines = [];
  for (let n = 1; n <= count; n++) {
    lines.push(words(`${n}. Author${n} A. Title of paper ${n}. Journal ${n}, 1-10 (2020).`));
  }
  return makePage(pageIndex, lines);
}

test("detectCitations does not take a short numbered list for a reference list without a heading", () => {
  let body = makePage(0, [[...words("Text cites"), "^1", ...words("and"), "^2"]]);

  let result = detector.detectCitations([body, unheadedPage(1, 6)]);

  assert.equal(result.referenceCount, 0);
});

test("detectCitations accepts a long numbered list without a heading", () => {
  let body = makePage(0, [[...words("Text cites"), "^1", ...words("and"), "^2"]]);

  let result = detector.detectCitations([body, unheadedPage(1, 12)]);

  assert.equal(result.referenceCount, 12);
  assert.deepEqual(citationTexts(result), ["1", "2"]);
});

test("detectCitations tolerates one missing entry number", () => {
  let page = referencePage(1, 6);
  let withoutThird = page.filter(c => c.pageIndex === 1);
  let lines = detector.splitLines(withoutThird);
  let third = lines.find(l => withoutThird.slice(l.start, l.end + 1).map(c => c.c).join("").startsWith("3."));
  withoutThird = [...withoutThird.slice(0, third.start), ...withoutThird.slice(third.end + 3)];
  let body = makePage(0, [[...words("Text cites"), "^6"]]);

  let result = detector.detectCitations([body, withoutThird]);

  assert.deepEqual(citationTexts(result), ["6"]);
});

test("detectCitations drops a range longer than 50 references and reads a minus sign as a dash", () => {
  let body = makePage(0, [words("see [1–60] and [2−4]")]);

  let result = detector.detectCitations([body, referencePage(1, 60, { prefix: n => `[${n}]` })]);

  assert.deepEqual(citationTexts(result), ["[2−4]"]);
});

test("detectCitations reports nothing without a reference list", () => {
  let body = makePage(0, [[...words("Text cites"), "^3"]]);

  let result = detector.detectCitations([body]);

  assert.equal(result.referenceCount, 0);
  assert.equal(result.overlays.length, 0);
});

test("reference overlays list their citations in reading order", () => {
  let body = makePage(0, [
    words("Abstract"),
    [...words("first"), "^1", ...words("second"), "^2", ...words("again"), "^1"],
  ]);

  let result = detector.detectCitations([body, referencePage(1, 5)]);

  let first = result.overlays.find(o => o.type === "reference" && o.references[0].index === 1);
  assert.equal(first.citations.length, 2);
  assert.equal(first.citations[0].offset < first.citations[1].offset, true);
  assert.equal(first.position.pageIndex, 1);
});

test("mergePageOverlays keeps links, replaces citations, drops links under our citations", () => {
  let zotero = [
    { type: "external-link", position: { pageIndex: 0, rects: [[0, 0, 10, 10]] } },
    { type: "internal-link", position: { pageIndex: 0, rects: [[100, 100, 110, 110]] } },
    { type: "internal-link", position: { pageIndex: 0, rects: [[300, 300, 310, 310]] } },
    { type: "citation", position: { pageIndex: 0, rects: [[0, 0, 1, 1]] } },
  ];
  let ours = [{ type: "citation", position: { pageIndex: 0, rects: [[105, 105, 108, 108]] } }];

  let merged = detector.mergePageOverlays(zotero, ours);

  assert.deepEqual(merged.map(o => o.type), ["external-link", "internal-link", "citation"]);
  assert.deepEqual(merged[1].position.rects, [[300, 300, 310, 310]]);
});

test("shouldReplace needs at least 5 citations and twice Zotero's count", () => {
  assert.equal(detector.shouldReplace(4, 0), false);
  assert.equal(detector.shouldReplace(90, 0), true);
  assert.equal(detector.shouldReplace(140, 4), true);
  assert.equal(detector.shouldReplace(200, 190), false);
});

// --- Reading mode ---------------------------------------------------------------------------

const readingBlocks = (texts) => texts.map((text, i) => ({ id: `sdt-${i}`, text }));

test("reading mode: the reference chain after figure captions wins the tie", () => {
  let blocks = readingBlocks([
    "Title", "Abstract", "Figure 1. Clonal maps", "Figure 2. Lineages", "References 1. Smith, A. Cell",
    "2. Brown, B. Nature", "3. Green, C. Science", "4. White, D. Immunity", "5. Black, E. Blood",
  ]);
  let result = detector.readingEntries(blocks);
  assert.equal(result.entries.get(1), "sdt-4");
  assert.equal(result.entries.get(5), "sdt-8");
  assert.equal(result.firstBlock, 4);
});

test("reading mode: a number the chain skipped points to the previous entry", () => {
  let blocks = readingBlocks(["1. A, A. X", "2. B, B. X", "3. C, C. X", "missing four", "5. E, E. X", "6. F, F. X"]);
  let result = detector.readingEntries(blocks);
  assert.equal(result.entries.get(4), "sdt-2");
  assert.equal(result.entries.size, 6);
});

test("reading mode: too short a chain gives no entries", () => {
  assert.equal(detector.readingEntries(readingBlocks(["1. A, A. X", "2. B, B. X"])), null);
});

test("reading mode: superscripts cite only known numbers", () => {
  let entries = new Map([[1, "a"], [2, "a"], [3, "b"], [4, "b"]]);
  assert.deepEqual(detector.readingCitation("1,3–4", entries), [1, 3, 4]);
  assert.equal(detector.readingCitation("5", entries), null);
  assert.equal(detector.readingCitation("+", entries), null);
  assert.equal(detector.readingCitation("ǂ1,2", entries), null);
  assert.equal(detector.readingCitation("r", entries), null);
});

test("reading mode: front matter ends at the abstract", () => {
  let blocks = readingBlocks(["Title", "Smith1,2", "Affiliations", "1 Department", "Abstract", "Text"]);
  assert.equal(detector.readingFrontMatterEnd(blocks), 4);
  assert.equal(detector.readingFrontMatterEnd(readingBlocks(["Title", "Text"])), 0);
});

test("reading mode: a chain spread over prose loses to the reference list", () => {
  let filler = Array(8).fill("text");
  let prose = ["Intro", "see Figure 1. We map", ...filler, "in Figure 2. Next", ...filler, "Figure 3. Then", ...filler];
  let list = ["References", "1. de Vries, A. X", "2. B, B. X", "3. C, C. X", "4. D, D. X", "5. E, E. X",
    "6. F, F. X", "7. G, G. X"];
  let result = detector.readingEntries(readingBlocks(prose.concat(list)));
  // Better no links than citations pointing into the prose.
  assert.ok(!result || result.firstBlock >= prose.length);
});

test("reading mode: exponents are not citations", () => {
  assert.equal(detector.isReadingExponent("6", "1×10"), true);
  assert.equal(detector.isReadingExponent("−5", "P = 2×"), true);
  assert.equal(detector.isReadingExponent("3", "as shown before"), false);
  assert.equal(detector.isReadingExponent("70", "applying Seurat v5"), false);
});

test("reading mode: author markers are not citations", () => {
  assert.equal(detector.isReadingAuthorMarker("Igor Adameyko", ", Peter Kharchenko"), true);
  assert.equal(detector.isReadingAuthorMarker("Alek G Erickson", " & Ana Smith"), true);
  assert.equal(detector.isReadingAuthorMarker("", " Department of Physiology"), true);
  assert.equal(detector.isReadingAuthorMarker("the Human Cell Atlas", ", which covers"), false);
  assert.equal(detector.isReadingAuthorMarker("regulatory programs", ". In tumors"), false);
  assert.equal(detector.isReadingAuthorMarker("performed using the ParTIpy", " Python package"), false);
  assert.equal(detector.isReadingAuthorMarker("Peter Kharchenko", ""), true);
});

test("readingEntryAt picks the entry whose number starts before the click", () => {
  const text = "1. Smith A. Nature. 2. Jones B. Cell. 3. Lee C. Science.";

  assert.equal(detector.readingEntryAt(text, text.indexOf("Jones"), [1, 2, 3]), 2);
  assert.equal(detector.readingEntryAt(text, text.indexOf("2."), [1, 2, 3]), 2);
  assert.equal(detector.readingEntryAt(text, 0, [1, 2, 3]), 1);
  assert.equal(detector.readingEntryAt(text, text.length, [1, 2, 3]), 3);
});

test("readingEntryAt ignores numbered starts that are not entries of this block", () => {
  const text = "4. Smith A. as in Fig. 2. Results hold. 5. Jones B. Cell.";

  assert.equal(detector.readingEntryAt(text, text.indexOf("Results"), [4, 5]), 4);
});

test("readingEntryAt falls back to the block's first entry when no start is found", () => {
  assert.equal(detector.readingEntryAt("continued from the previous block", 3, [7]), 7);
});
