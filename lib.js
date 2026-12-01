// Pure logic, no Zotero APIs: loaded by bootstrap.js in Zotero and by node in tests.
// Positions use PDF coordinates: { pageIndex, rects: [[x1, y1, x2, y2], ...] }.
var CiteBacklinksLib = {
  isPointInRects([x, y], rects, padding = 0) {
    return rects.some(([x1, y1, x2, y2]) => x >= x1 - padding && x <= x2 + padding
      && y >= y1 - padding && y <= y2 + padding);
  },

  findOverlayAt(overlays, pointPosition, type, padding = 0) {
    let point = pointPosition.rects[0];
    return overlays.find(overlay => overlay.type === type
      && overlay.position.pageIndex === pointPosition.pageIndex
      && this.isPointInRects(point, overlay.position.rects, padding));
  },

  isSamePosition(a, b) {
    return !!a && !!b && a.pageIndex === b.pageIndex
      && JSON.stringify(a.rects) === JSON.stringify(b.rects);
  },

  // citations: [{ text, offset, position }]; offset is the character offset in the whole
  // document, so sorting by it gives reading order even in multi-column layouts.
  buildRows(citations, cameFrom, pageLabels) {
    let rows = citations
      .map(citation => ({
        position: citation.position,
        text: citation.text,
        offset: citation.offset,
        pageLabel: pageLabels[citation.position.pageIndex] || String(citation.position.pageIndex + 1),
        isOrigin: this.isSamePosition(citation.position, cameFrom),
      }))
      .sort((a, b) => a.offset - b.offset);
    return [...rows.filter(row => row.isOrigin), ...rows.filter(row => !row.isOrigin)];
  },

  // Row label for reading mode, which has no page numbers: the last words before a citation and
  // its number, e.g. "…somatic mutations in tumours [12]".
  contextSnippet(before, citationText, maxChars) {
    let words = before.replace(/\s+/g, " ").trim();
    if (words.length > maxChars) {
      let tail = words.slice(-maxChars);
      let space = tail.indexOf(" ");
      words = "…" + (space >= 0 ? tail.slice(space + 1) : tail);
    }
    let number = citationText.trim();
    let label = /^[[(\p{L}]/u.test(number) ? number : `[${number}]`;
    return words ? `${words} ${label}` : label;
  },

  // citations: [{ before, text }] in document order; originIndex is -1 when the reader did not
  // arrive from one of them.
  readingRows(citations, originIndex, maxChars) {
    let rows = citations.map((citation, index) => ({
      index,
      label: this.contextSnippet(citation.before, citation.text, maxChars),
      isOrigin: index === originIndex,
    }));
    return [...rows.filter(row => row.isOrigin), ...rows.filter(row => !row.isOrigin)];
  },
};

if (typeof module !== "undefined") {
  module.exports = CiteBacklinksLib;
}
