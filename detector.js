// Fallback citation detector for numbered styles. Pure logic, no Zotero APIs: loaded by bootstrap.js
// in Zotero and by node in tests and tools/zotero-detector.mjs.
//
// Input: one array of Zotero structured chars per page ({ c, rect, inlineRect, fontSize, fontName,
// pageIndex, offset, spaceAfter, lineBreakAfter, paragraphBreakAfter }), PDF coordinates (y grows up).
// Output: citation and reference overlays in the shape Zotero's reader uses.
//
// Why it exists: Zotero misses the reference list of manuscripts with margin line numbers (bioRxiv)
// and of several journal layouts, and then matches no citation at all, superscripts included.
var CiteBacklinksDetector = {
  MAX_PAGES: 100,
  MIN_LINE_NUMBER_LINES: 20,
  MAX_LINE_NUMBER_DIGITS: 5,
  MIN_REFERENCES: 5,
  MIN_REFERENCES_WITHOUT_HEADING: 10,
  MAX_ENTRY_LINES: 12,
  MAX_RANGE_SIZE: 50,
  SUPERSCRIPT_LINE_RATIO: 1.5,
  FONT_SIZE_TOLERANCE: 1,
  MIN_GROUP_SHARE: 0.25,
  MIN_CITATIONS_TO_REPLACE: 5,
  FRONT_MATTER_PAGES: 2,
  // Reading mode: neighbouring reference entries are at most 4 blocks apart on test papers (page
  // breaks add header blocks); numbered sentences in prose are much further apart.
  MAX_ENTRY_GAP_BLOCKS: 6,
  HEADING_RE: /^(references( and notes)?|bibliography|literature cited|works cited|reference list)\s*:?$/i,
  FRONT_MATTER_END_RE: /^(abstract|summary|introduction|main)\b/i,
  // Hyphen, en dash and the Unicode hyphen, non-breaking hyphen and minus that PDFs also use.
  RANGE_CHARS: "-–‐‑−",
  RUN_CHARS: "0123456789,-–‐‑−",

  flatten(pages) {
    return { chars: pages.slice(0, this.MAX_PAGES).flat() };
  },

  // Lines as inclusive [start, end] index pairs into chars.
  splitLines(chars) {
    let lines = [];
    let start = 0;
    for (let i = 0; i < chars.length; i++) {
      let next = chars[i + 1];
      if (chars[i].lineBreakAfter || chars[i].paragraphBreakAfter || !next || next.pageIndex !== chars[i].pageIndex) {
        lines.push({ start, end: i });
        start = i + 1;
      }
    }
    return lines;
  },

  isDigit(char) {
    return !!char && char.c >= "0" && char.c <= "9";
  },

  // The first word of a line when it is a bare number: { value, end } or null.
  leadingNumber(chars, line) {
    let end = line.start;
    while (end < line.end && !chars[end].spaceAfter) {
      end++;
    }
    if (end - line.start + 1 > this.MAX_LINE_NUMBER_DIGITS) {
      return null;
    }
    for (let i = line.start; i <= end; i++) {
      if (!this.isDigit(chars[i])) {
        return null;
      }
    }
    return { value: Number(chars.slice(line.start, end + 1).map(c => c.c).join("")), end };
  },

  // Indexes of lines that start with a margin line number: a bare leading number that continues the
  // number of the line before or after it. Only trusted when the document has many of them.
  findLineNumberLines(chars, lines) {
    let numbers = lines.map(line => this.leadingNumber(chars, line)?.value ?? null);
    let flagged = new Set();
    numbers.forEach((value, i) => {
      if (value !== null && (numbers[i - 1] === value - 1 || numbers[i + 1] === value + 1)) {
        flagged.add(i);
      }
    });
    return flagged.size >= this.MIN_LINE_NUMBER_LINES ? flagged : new Set();
  },

  lineText(chars, start, end) {
    let text = "";
    for (let i = start; i <= end; i++) {
      text += chars[i].c + (chars[i].spaceAfter ? " " : "");
    }
    return text.trim();
  },

  // Lines without their margin line number: [{ start, end, text }]; start > end for an empty line.
  contentLines(chars, lines, lineNumberLines) {
    return lines.map((line, i) => {
      let start = lineNumberLines.has(i) ? this.leadingNumber(chars, line).end + 1 : line.start;
      return { start, end: line.end, text: start > line.end ? "" : this.lineText(chars, start, line.end) };
    });
  },

  entryNumber(text) {
    let match = text.match(/^\[(\d{1,3})\]/) || text.match(/^(\d{1,3})\.(?!\d)/) || text.match(/^(\d{1,3})\s+\p{Lu}/u);
    return match ? Number(match[1]) : null;
  },

  // Entry start lines numbered 1, 2, 3 ... after fromLine; a single missing number is tolerated.
  entryChain(content, fromLine) {
    let chain = [];
    let expected = 1;
    for (let i = fromLine; i < content.length; i++) {
      let number = this.entryNumber(content[i].text);
      let isNext = number === expected || (chain.length > 0 && number === expected + 1);
      if (number !== null && isNext) {
        chain.push({ index: number, line: i });
        expected = number + 1;
      }
    }
    return chain;
  },

  boundingRect(chars) {
    return [
      Math.min(...chars.map(c => c.rect[0])), Math.min(...chars.map(c => c.rect[1])),
      Math.max(...chars.map(c => c.rect[2])), Math.max(...chars.map(c => c.rect[3])),
    ];
  },

  // One rect per text line, like Zotero's own citation positions.
  lineRects(chars) {
    let rects = [];
    let current = null;
    chars.forEach((char, i) => {
      let r = char.inlineRect;
      current = current
        ? [Math.min(current[0], r[0]), Math.min(current[1], r[1]), Math.max(current[2], r[2]), Math.max(current[3], r[3])]
        : r.slice();
      if (char.lineBreakAfter || i === chars.length - 1) {
        rects.push(current);
        current = null;
      }
    });
    return rects;
  },

  position(chars, rectsOf) {
    let pageIndex = chars[0].pageIndex;
    let first = chars.filter(c => c.pageIndex === pageIndex);
    let rest = chars.filter(c => c.pageIndex !== pageIndex);
    let position = { pageIndex, rects: rectsOf(first) };
    if (rest.length) {
      position.nextPageRects = rectsOf(rest);
    }
    return position;
  },

  // Same format as Zotero's getSortIndex(pageIndex, offset, top) with top = 0.
  sortIndex(pageIndex, offset) {
    return [String(pageIndex).slice(0, 5).padStart(5, "0"), String(offset).slice(0, 6).padStart(6, "0"), "00000"].join("|");
  },

  // Chars of each entry: its lines up to the next entry, a paragraph break or MAX_ENTRY_LINES.
  buildReferences(chars, content, chain) {
    return chain.map((entry, k) => {
      let stopLine = k + 1 < chain.length ? chain[k + 1].line : content.length;
      let lastLine = Math.min(stopLine, entry.line + this.MAX_ENTRY_LINES) - 1;
      let entryChars = [];
      let ranges = [];
      for (let i = entry.line; i <= lastLine; i++) {
        let { start, end } = content[i];
        if (start <= end) {
          entryChars.push(...chars.slice(start, end + 1));
          ranges.push([start, end]);
          if (chars[end].paragraphBreakAfter) {
            break;
          }
        }
      }
      let text = this.lineText(entryChars, 0, entryChars.length - 1);
      let position = this.position(entryChars, part => [this.boundingRect(part)]);
      return { index: entry.index, text, chars: entryChars, position, ranges };
    });
  },

  // The longest numbered chain after a references heading. Without a heading every "1." line is
  // tried, and only a long chain is trusted (a numbered protocol or list must not pass).
  findReferences(chars, content) {
    let starts = [];
    content.forEach((line, i) => {
      if (this.HEADING_RE.test(line.text)) {
        starts.push(i + 1);
      }
    });
    let hasHeading = starts.length > 0;
    if (!hasHeading) {
      content.forEach((line, i) => {
        if (this.entryNumber(line.text) === 1) {
          starts.push(i);
        }
      });
    }
    let best = [];
    for (let start of starts) {
      let chain = this.entryChain(content, start);
      if (chain.length > best.length) {
        best = chain;
      }
    }
    let minimum = hasHeading ? this.MIN_REFERENCES : this.MIN_REFERENCES_WITHOUT_HEADING;
    return best.length >= minimum ? this.buildReferences(chars, content, best) : [];
  },

  isSuperscript(char) {
    let lineHeight = char.inlineRect[3] - char.inlineRect[1];
    let charHeight = char.rect[3] - char.rect[1];
    return lineHeight > charHeight * this.SUPERSCRIPT_LINE_RATIO
      && (char.inlineRect[1] + char.inlineRect[3]) / 2 < (char.rect[1] + char.rect[3]) / 2;
  },

  parseNumbers(text) {
    let numbers = new Set();
    let last = null;
    let isRange = false;
    for (let part of text.match(/\d+|\D+/g) || []) {
      if (!/^\d/.test(part)) {
        isRange = [...part].some(c => this.RANGE_CHARS.includes(c));
        continue;
      }
      let number = Number(part);
      if (isRange && last !== null) {
        if (number - last > this.MAX_RANGE_SIZE) {
          return [];
        }
        for (let n = last + 1; n < number; n++) {
          numbers.add(n);
        }
      }
      numbers.add(number);
      last = number;
      isRange = false;
    }
    return [...numbers].sort((a, b) => a - b);
  },

  // Raw runs: superscript digits, [n] and (n). Returns [{ type, from, to }] (inclusive char indexes).
  findRuns(chars, isExcluded) {
    let runs = [];
    let samePage = (a, b) => a.pageIndex === b.pageIndex;
    for (let i = 0; i < chars.length; i++) {
      let char = chars[i];
      if (isExcluded[i]) {
        continue;
      }
      if (this.isDigit(char) && this.isSuperscript(char)) {
        let to = i;
        while (chars[to + 1] && !chars[to].lineBreakAfter && samePage(chars[to + 1], char) && !isExcluded[to + 1]
          && this.RUN_CHARS.includes(chars[to + 1].c)
          && Math.abs(chars[to + 1].fontSize - char.fontSize) < this.FONT_SIZE_TOLERANCE) {
          to++;
        }
        let prev = chars[i - 1];
        let isExponent = prev && samePage(prev, char) && this.isDigit(prev) && !this.isSuperscript(prev);
        if (!isExponent) {
          runs.push({ type: "superscript", from: i, to });
        }
        i = to;
        continue;
      }
      let close = { "[": "]", "(": ")" }[char.c];
      if (close) {
        let to = i + 1;
        while (chars[to] && samePage(chars[to], char) && this.RUN_CHARS.includes(chars[to].c)) {
          to++;
        }
        if (chars[to]?.c === close && to > i + 1 && this.isDigit(chars[i + 1])) {
          runs.push({ type: char.c === "[" ? "brackets" : "parentheses", from: i, to });
          i = to;
        }
      }
    }
    return runs;
  },

  // A paper cites in one way: keep the citation type that reaches the most references, then, like
  // Zotero, the font groups of that type that cite a fair share of them (body text and legends).
  keepMainStyles(runs, chars) {
    let distinct = list => new Set(list.flatMap(run => run.references)).size;
    let types = [...new Set(runs.map(run => run.type))];
    let mainType = types.reduce((best, type) => {
      let count = distinct(runs.filter(run => run.type === type));
      return count > best.count ? { type, count } : best;
    }, { type: null, count: 0 }).type;
    let groups = new Map();
    for (let run of runs.filter(r => r.type === mainType)) {
      let digit = chars.slice(run.from, run.to + 1).find(c => this.isDigit(c));
      let key = `${Math.round(digit.fontSize * 10) / 10}-${digit.fontName}`;
      groups.set(key, [...(groups.get(key) || []), run]);
    }
    let best = Math.max(0, ...[...groups.values()].map(distinct));
    return [...groups.values()]
      .filter(group => distinct(group) >= best * this.MIN_GROUP_SHARE)
      .flat()
      .sort((a, b) => a.from - b.from);
  },

  // Superscripts before the abstract are author affiliations, not citations.
  frontMatterEnd(chars, content) {
    let line = content.find(l => l.start <= l.end && chars[l.start].pageIndex < this.FRONT_MATTER_PAGES
      && this.FRONT_MATTER_END_RE.test(l.text));
    return line ? line.start : 0;
  },

  isUpper(char) {
    return !!char && char.c !== char.c.toLowerCase();
  },

  // "Ann Lee^1,2, Bob^3 & ..." on the first page: a capitalised word before, a name or "&" after.
  isAuthorMarker(chars, run) {
    if (chars[run.from].pageIndex !== 0) {
      return false;
    }
    let wordStart = run.from - 1;
    while (wordStart > 0 && !chars[wordStart - 1].spaceAfter && /\p{L}/u.test(chars[wordStart - 1].c)) {
      wordStart--;
    }
    let nextIndex = run.to + 1;
    while (chars[nextIndex]?.c === ",") {
      nextIndex++;
    }
    let next = chars[nextIndex];
    return this.isUpper(chars[wordStart]) && (this.isUpper(next) || next?.c === "&");
  },

  // Affiliation lists, author markers and front matter use superscript digits too.
  isAffiliation(chars, run, isLineStart, frontMatterEnd) {
    return run.type === "superscript"
      && (run.from < frontMatterEnd || isLineStart[run.from] === 1 || this.isAuthorMarker(chars, run));
  },

  // Runs outside the reference list and margin line numbers that are not affiliation markers.
  citationRuns(chars, lines, content, references) {
    let isExcluded = new Uint8Array(chars.length);
    lines.forEach((line, i) => isExcluded.fill(1, line.start, content[i].start));
    for (let reference of references) {
      reference.ranges.forEach(([start, end]) => isExcluded.fill(1, start, end + 1));
    }
    let isLineStart = new Uint8Array(chars.length);
    content.forEach(line => {
      if (line.start <= line.end) {
        isLineStart[line.start] = 1;
      }
    });
    let frontMatterEnd = this.frontMatterEnd(chars, content);
    return this.findRuns(chars, isExcluded)
      .filter(run => !this.isAffiliation(chars, run, isLineStart, frontMatterEnd));
  },

  detectCitations(pages) {
    let { chars } = this.flatten(pages);
    let lines = this.splitLines(chars);
    let content = this.contentLines(chars, lines, this.findLineNumberLines(chars, lines));
    let references = this.findReferences(chars, content);
    if (!references.length) {
      return { overlays: [], referenceCount: 0, citationCount: 0 };
    }
    let byIndex = new Map(references.map(r => [r.index, r]));
    let runs = this.citationRuns(chars, lines, content, references)
      .map(run => {
        let numbers = this.parseNumbers(chars.slice(run.from, run.to + 1).map(c => c.c).join(""));
        // One unknown number (an ORCID, a year, a unit) means the run is not a citation at all.
        let isCitation = numbers.length && numbers.every(n => byIndex.has(n));
        return { ...run, references: isCitation ? numbers.map(n => byIndex.get(n)) : [] };
      })
      .filter(run => run.references.length);
    let publicReferences = new Map(references.map(({ ranges, ...rest }) => [rest.index, rest]));
    let citations = this.keepMainStyles(runs, chars).map(run => {
      let word = chars.slice(run.from, run.to + 1);
      return {
        type: "citation",
        word,
        offset: run.from,
        position: this.position(word, part => this.lineRects(part)),
        sortIndex: this.sortIndex(word[0].pageIndex, word[0].offset),
        references: run.references.map(r => publicReferences.get(r.index)),
      };
    });
    let referenceOverlays = [...publicReferences.values()]
      .map(reference => ({
        type: "reference",
        position: reference.position,
        sortIndex: this.sortIndex(reference.chars[0].pageIndex, reference.chars[0].offset),
        references: [reference],
        citations: citations
          .filter(citation => citation.references.includes(reference))
          .map(({ word, offset, position }) => ({ word, offset, position })),
      }))
      .filter(overlay => overlay.citations.length);
    return {
      overlays: [...citations, ...referenceOverlays],
      referenceCount: references.length,
      citationCount: citations.length,
    };
  },

  overlaysByPage(overlays) {
    let pages = {};
    for (let overlay of overlays) {
      (pages[overlay.position.pageIndex] ||= []).push(overlay);
    }
    return pages;
  },

  rectsIntersect(a, b) {
    return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  },

  // Zotero's overlays for one page with its citations and references swapped for ours. Internal
  // links under one of our citations are dropped, as Zotero does under its own.
  mergePageOverlays(zoteroOverlays, ourOverlays) {
    let ourRects = ourOverlays.filter(o => o.type === "citation").flatMap(o => o.position.rects);
    let kept = (zoteroOverlays || []).filter(overlay => {
      if (overlay.type === "citation" || overlay.type === "reference") {
        return false;
      }
      return overlay.type !== "internal-link"
        || !overlay.position.rects.some(rect => ourRects.some(ours => this.rectsIntersect(rect, ours)));
    });
    return [...kept, ...ourOverlays];
  },

  // --- Reading mode ---------------------------------------------------------------------------
  // Reading mode renders its own HTML from Zotero's structured text, where a missed reference list
  // leaves superscripts as plain <sup>. Input: the text blocks of that HTML in document order,
  // [{ id, text }], with margin line numbers already left out of text.

  // Entries of the longest 1, 2, 3 ... chain of "N. Capital" starts: { entries: Map(number -> id),
  // firstBlock } or null. Figure captions ("Figure 1. Clonal ...") also start chains; on a tie the
  // later chain wins, because the reference list comes after the captions.
  readingEntries(blocks) {
    let candidates = [];
    blocks.forEach((block, position) => {
      for (let match of block.text.matchAll(/(?:^|\s)(\d{1,3})\.\s+\p{Lu}/gu)) {
        candidates.push({ number: Number(match[1]), position });
      }
    });
    let best = [];
    candidates.forEach((candidate, i) => {
      let chain = candidate.number === 1 ? this.followChain(candidates, i) : [];
      if (chain.length && chain.length >= best.length) {
        best = chain;
      }
    });
    if (best.length < this.MIN_REFERENCES) {
      return null;
    }
    // A number the chain skipped still exists; its entry sits in or right after the previous one.
    let entries = new Map();
    let ids = new Map(best.map(({ number, position }) => [number, blocks[position].id]));
    for (let number = 1; number <= best.at(-1).number; number++) {
      entries.set(number, ids.get(number) ?? entries.get(number - 1));
    }
    return { entries, firstBlock: best[0].position };
  },

  // Greedy chain from candidates[from]; a single missing number is tolerated, as in entryChain.
  followChain(candidates, from) {
    let chain = [candidates[from]];
    let expected = candidates[from].number + 1;
    for (let i = from + 1; i < candidates.length; i++) {
      let { number, position } = candidates[i];
      if (position - chain.at(-1).position > this.MAX_ENTRY_GAP_BLOCKS) {
        break;
      }
      if (number === expected || number === expected + 1) {
        chain.push(candidates[i]);
        expected = number + 1;
      }
    }
    return chain;
  },

  // Index of the first block of the main text (Abstract, Introduction ...), or 0 when none is found.
  readingFrontMatterEnd(blocks) {
    let index = blocks.findIndex(block => this.FRONT_MATTER_END_RE.test(block.text.trim()));
    return Math.max(index, 0);
  },

  // Reference numbers a superscript cites, or null unless it is only numbers that all exist.
  readingCitation(text, entries) {
    if (!/\d/.test(text) || [...text].some(c => !this.RUN_CHARS.includes(c) && c.trim())) {
      return null;
    }
    let numbers = this.parseNumbers(text);
    return numbers.length && numbers.every(n => entries.has(n)) ? numbers : null;
  },

  // Entry number at a character offset of a block's text. Zotero may put several entries into one
  // block, so the click position decides; numbers are the entries this block holds.
  readingEntryAt(text, offset, numbers) {
    let found = numbers[0];
    for (let match of text.matchAll(/(?:^|\s)(\d{1,3})\.\s+\p{Lu}/gu)) {
      let number = Number(match[1]);
      let start = match.index + match[0].indexOf(match[1]);
      if (start > offset) {
        break;
      }
      if (numbers.includes(number)) {
        found = number;
      }
    }
    return found;
  },

  // A superscript right after "10" or a multiplication sign is an exponent (1×10⁶), and a citation
  // never starts with a minus (10⁻⁵). Other digits are left alone: "Seurat v5⁷⁰" is a citation.
  isReadingExponent(text, previous) {
    return /(10|[×·])$/.test(previous) || this.RANGE_CHARS.includes(text.trim()[0]);
  },

  // Author and affiliation markers: a superscript that starts its block (affiliation lines), or one
  // after a capitalised name that is followed by the next author ("Smith¹, Jones²", "Smith¹ & ...").
  isReadingAuthorMarker(previous, next) {
    if (!previous.trim()) {
      return true;
    }
    return /\p{Lu}[\p{L}'’-]*$/u.test(previous) && /^\s*([,;]\s*\p{Lu}|&|and\s|$)/u.test(next);
  },

  shouldReplace(ourCitations, zoteroCitations) {
    return ourCitations >= this.MIN_CITATIONS_TO_REPLACE && ourCitations > 2 * zoteroCitations;
  },
};

if (typeof module !== "undefined") {
  module.exports = CiteBacklinksDetector;
}
