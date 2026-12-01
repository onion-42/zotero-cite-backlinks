/* global CiteBacklinksDetector:writable */

// Figure links: captions ("Figure 1.", "Fig1 |", "F I G U R E 1") and mentions in the text
// ("Fig. 2b", "Supplementary Fig. 4a"). Pure logic shared by reading mode and the PDF view.
// A mention leads to its caption; a supplementary or extended-data figure without a caption in the
// document leads to the "Supplementary ..." section heading when there is one.

if (typeof CiteBacklinksDetector === "undefined" && typeof require !== "undefined") {
  CiteBacklinksDetector = require("./detector.js");
}

var CiteBacklinksFigures = {
  // Label at the start of a caption. After the number comes ".", ":", "|", the end, or a capitalised
  // word; "Figure 2c-f provide ..." and "Fig. 12), suggesting" are sentences, not captions.
  CAPTION_RE: /^(\s*(?:\d{1,4}\s+)?)(?:(Supplementary|SUPPLEMENTARY|Suppl\.|Extended Data|EXTENDED DATA)\s+)?(?:Figure|FIGURE|Fig\.?|FIG\.?|F I G U R E)\s*(S)?(\d{1,3})(?:\s*[.:|]|\s*$|(?=\s+\p{Lu}))/u,
  MENTION_RE: /(?<![\p{L}\d])(?:(Supplementary|SUPPLEMENTARY|Suppl\.|Extended Data|EXTENDED DATA)\s+)?(?:Figures?|FIGURES?|Figs?\.?|FIGS?\.?)\s?(S)?(\d{1,3})(?:[a-z](?:[-–,][a-z])*)?(?!\d)/gu,
  SECTION_RE: /^\s*(?:\d{1,4}\s+)?(?:(?:Supplementary|SUPPLEMENTARY|Supporting|SUPPORTING)\s+(?:Information|INFORMATION|Figures?|FIGURES?|Materials?|MATERIALS?|Methods|METHODS|Data|DATA|Text|TEXT)|Extended Data(?: Figures)?|EXTENDED DATA)\s*:?\s*$/u,

  kind(prefix, sMark) {
    if (/^ext/i.test(prefix || "")) {
      return "extended";
    }
    return prefix || sMark ? "supplementary" : "main";
  },

  key({ kind, number }) {
    return `${kind}:${number}`;
  },

  // { kind, number, start, end, isStrong } of the caption label, or null; [start, end) spans the
  // label. A label followed by ".", ":", "|" or nothing is strong; one followed only by a capitalised
  // word is weak, since a sentence can start that way ("Figure 2 T cells were ...").
  figureCaption(text) {
    let match = this.CAPTION_RE.exec(text);
    if (!match) {
      return null;
    }
    let end = match.index + match[0].length;
    return {
      kind: this.kind(match[2], match[3]),
      number: Number(match[4]),
      start: match[1].length,
      end,
      isStrong: /[.:|]$/.test(match[0].trimEnd()) || !text.slice(end).trim(),
    };
  },

  // The first caption per figure, unless a later strong one replaces a weak one.
  isBetterCaption(current, candidate) {
    return !current || (!current.isStrong && candidate.isStrong);
  },

  // Mentions at or after offset from: [{ kind, number, start, end }]. Panels ("2b,d") belong to the
  // mention; a range ("Figs. 3–5") leads to its first figure.
  figureMentions(text, from) {
    let mentions = [];
    for (let match of text.matchAll(this.MENTION_RE)) {
      if (match.index >= from) {
        mentions.push({
          kind: this.kind(match[1], match[2]),
          number: Number(match[3]),
          start: match.index,
          end: match.index + match[0].length,
        });
      }
    }
    return mentions;
  },

  isSupplementarySection(text) {
    return this.SECTION_RE.test(text);
  },

  // --- Reading mode: blocks [{ id, text }] in document order --------------------------------------

  // { captions: Map(key -> id), section: id | null, byId: Map(id -> { start, end }) }; byId holds
  // the clickable label of each caption and the whole section heading.
  readingFigures(blocks) {
    let chosen = new Map(); // key -> { id, caption }
    let section = null;
    let sectionLabel = null;
    for (let block of blocks) {
      let caption = this.figureCaption(block.text);
      if (caption && this.isBetterCaption(chosen.get(this.key(caption))?.caption, caption)) {
        chosen.set(this.key(caption), { id: block.id, caption });
      }
      if (section === null && this.isSupplementarySection(block.text)) {
        section = block.id;
        sectionLabel = { start: 0, end: block.text.length };
      }
    }
    let captions = new Map([...chosen].map(([key, { id }]) => [key, id]));
    let byId = new Map([...chosen.values()].map(({ id, caption }) => [id, { start: caption.start, end: caption.end }]));
    if (section !== null) {
      byId.set(section, sectionLabel);
    }
    return { captions, section, byId };
  },

  figureTarget(found, mention) {
    return found.captions.get(this.key(mention)) ?? (mention.kind === "main" ? null : found.section);
  },

  // --- PDF view: Zotero's structured chars --------------------------------------------------------

  // Line text with the char index of every text position (spaces map to the char before them).
  lineMap(chars, line) {
    let text = "";
    let index = [];
    for (let i = line.start; i <= line.end; i++) {
      for (let unit = 0; unit < chars[i].c.length; unit++) {
        index.push(i);
      }
      text += chars[i].c;
      if (chars[i].spaceAfter) {
        text += " ";
        index.push(i);
      }
    }
    return { text, index };
  },

  // A target line in the shape of a reference entry; its first line is the clickable area.
  lineReference(chars, line, number) {
    let lineChars = chars.slice(line.start, line.end + 1);
    let D = CiteBacklinksDetector;
    return {
      index: number,
      text: D.lineText(lineChars, 0, lineChars.length - 1),
      chars: lineChars,
      position: D.position(lineChars, part => [D.boundingRect(part)]),
    };
  },

  // Caption and section lines: { targets: Map(key -> reference), section, labels: Map(line -> end) }.
  findTargets(chars, content, maps) {
    let targets = new Map();
    let labels = new Map();
    let section = null;
    maps.forEach((map, i) => {
      let caption = this.figureCaption(map.text);
      if (caption) {
        labels.set(i, caption.end);
        if (this.isBetterCaption(targets.get(this.key(caption))?.caption, caption)) {
          targets.set(this.key(caption), { caption, reference: this.lineReference(chars, content[i], caption.number) });
        }
      }
      if (!section && content[i].start <= content[i].end && this.isSupplementarySection(map.text)) {
        section = this.lineReference(chars, content[i], 0);
      }
    });
    let references = new Map([...targets].map(([key, { reference }]) => [key, reference]));
    return { targets: references, section, labels };
  },

  // Citation and reference overlays in Zotero's format, like the fallback detector's.
  detectFigures(pages) {
    let D = CiteBacklinksDetector;
    let { chars } = D.flatten(pages);
    let lines = D.splitLines(chars);
    let content = D.contentLines(chars, lines, D.findLineNumberLines(chars, lines));
    let maps = content.map(line => (line.start <= line.end ? this.lineMap(chars, line) : { text: "", index: [] }));
    let { targets, section, labels } = this.findTargets(chars, content, maps);
    let citations = [];
    maps.forEach((map, i) => {
      for (let mention of this.figureMentions(map.text, labels.get(i) ?? 0)) {
        let reference = targets.get(this.key(mention)) ?? (mention.kind === "main" ? null : section);
        if (reference) {
          let word = chars.slice(map.index[mention.start], map.index[mention.end - 1] + 1);
          citations.push({
            type: "citation",
            word,
            offset: map.index[mention.start],
            position: D.position(word, part => D.lineRects(part)),
            sortIndex: D.sortIndex(word[0].pageIndex, word[0].offset),
            references: [reference],
          });
        }
      }
    });
    return { overlays: [...citations, ...this.referenceOverlays(citations)], citationCount: citations.length };
  },

  referenceOverlays(citations) {
    let D = CiteBacklinksDetector;
    let references = [...new Set(citations.map(citation => citation.references[0]))];
    return references.map(reference => ({
      type: "reference",
      position: reference.position,
      sortIndex: D.sortIndex(reference.chars[0].pageIndex, reference.chars[0].offset),
      references: [reference],
      citations: citations
        .filter(citation => citation.references[0] === reference)
        .map(({ word, offset, position }) => ({ word, offset, position })),
    }));
  },

  // Figure overlays added to a page's overlays. Zotero's internal links under a figure mention are
  // dropped (the figure link also leads back); a mention over one of Zotero's citations is dropped.
  addFigureOverlays(pageOverlays, figureOverlays) {
    let D = CiteBacklinksDetector;
    let intersects = (a, b) => a.position.rects.some(r => b.position.rects.some(s => D.rectsIntersect(r, s)));
    let ours = figureOverlays.filter(overlay => overlay.type !== "citation"
      || !pageOverlays.some(other => other.type === "citation" && intersects(other, overlay)));
    let mentions = ours.filter(overlay => overlay.type === "citation");
    let kept = pageOverlays.filter(overlay => overlay.type !== "internal-link"
      || !mentions.some(mention => intersects(mention, overlay)));
    return [...kept, ...ours];
  },
};

if (typeof module !== "undefined") {
  module.exports = CiteBacklinksFigures;
}
