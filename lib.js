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
};

if (typeof module !== "undefined") {
  module.exports = CiteBacklinksLib;
}
