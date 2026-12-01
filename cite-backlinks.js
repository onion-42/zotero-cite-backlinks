/* global Zotero, CiteBacklinks:writable, CiteBacklinksLib, CiteBacklinksDetector, CiteBacklinksFigures */

const CLICK_TOLERANCE_PX = 4;
const REFERENCE_HIT_PADDING_PT = 2;
const POPUP_ID = "cite-backlinks-popup";
const POPUP_OFFSET_PX = 12;
const POPUP_WIDTH_PX = 260;
const POPUP_MAX_HEIGHT_PX = 240;
const POPUP_MARGIN_PX = 8;
const FALLBACK_POLL_MS = 250;
const FALLBACK_WAIT_MS = 30000;
const SHOW_TEXT = 4; // NodeFilter.SHOW_TEXT
const SNIPPET_CHARS = 40;
const FLASH_MS = 1500;
const ORIGIN_MARK = "↩ came from here · ";
const FIGURE_LABEL_CLASS = "cb-fig-label";
const FIGURE_STYLE_ID = "cite-backlinks-style";
// A link may take in this many characters beyond the mention itself (whole small spans, a bold
// word start); more means the mention sits in a long span run, and it stays plain text.
const MAX_WRAP_EXTRA_CHARS = 8;

// The reader runs in a content-privileged frame. Its objects can be read from here, but its
// functions cannot call ours, so data is copied into plain objects before any callback-based
// array method touches it.
function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

async function waitFor(condition, timeoutMs) {
  let start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      return false;
    }
    await Zotero.Promise.delay(FALLBACK_POLL_MS);
  }
  return true;
}

function countCitations(pages) {
  let count = 0;
  for (let key of Object.keys(pages)) {
    count += (pages[key].overlays ?? []).filter(overlay => overlay.type === "citation").length;
  }
  return count;
}

function charsToText(chars) {
  let text = "";
  for (let i = 0; i < chars.length; i++) {
    text += chars[i].c + (chars[i].spaceAfter ? " " : "");
  }
  return text.trim();
}

// Text of a reading-mode block without margin line numbers, which Zotero renders as <code>.
function readingText(element) {
  let text = "";
  let walker = element.ownerDocument.createTreeWalker(element, SHOW_TEXT);
  while (walker.nextNode()) {
    // A text node at the top of a cloned fragment has no parent element.
    if (!walker.currentNode.parentElement?.closest("code")) {
      text += walker.currentNode.nodeValue;
    }
  }
  return text;
}

// Block text before and after a superscript, margin line numbers left out.
function textAround(block, sup) {
  let before = "";
  let after = "";
  let isAfter = false;
  let walker = block.ownerDocument.createTreeWalker(block, SHOW_TEXT);
  while (walker.nextNode()) {
    let node = walker.currentNode;
    if (sup.contains(node)) {
      isAfter = true;
    }
    else if (!node.parentElement.closest("code")) {
      isAfter ? (after += node.nodeValue) : (before += node.nodeValue);
    }
  }
  return { before, after };
}

// Offset of a caret in readingText(block). A range handles carets between elements and inside
// margin line numbers alike.
function textOffset(block, node, offset) {
  let range = block.ownerDocument.createRange();
  range.setStart(block, 0);
  range.setEnd(node, offset);
  return readingText(range.cloneContents()).length;
}

// Range over characters [start, end) of readingText(block), or null when the text is shorter.
function rangeAt(block, start, end) {
  let range = block.ownerDocument.createRange();
  let count = 0;
  let isStarted = false;
  let walker = block.ownerDocument.createTreeWalker(block, SHOW_TEXT);
  while (walker.nextNode()) {
    let node = walker.currentNode;
    if (node.parentElement.closest("code")) {
      continue;
    }
    let length = node.nodeValue.length;
    if (!isStarted && start < count + length) {
      range.setStart(node, start - count);
      isStarted = true;
    }
    if (isStarted && end <= count + length) {
      range.setEnd(node, end - count);
      return range;
    }
    count += length;
  }
  return null;
}

// Zotero merges a paragraph split across pages or columns into one element and keeps each later
// part in a nested span[data-ref-path]. A block is therefore an element with a ref path that is not
// such a part span; its id is the target of links.
const BLOCK_SELECTOR = "[data-ref-path]:not(span)";

// Innermost text blocks of a reading view in document order.
function readingBlocks(doc) {
  return [...doc.querySelectorAll(BLOCK_SELECTOR)].filter(el => !el.querySelector(BLOCK_SELECTOR));
}

CiteBacklinks = {
  readers: new Map(), // ReaderInstance -> { view, cameFrom, detach, isAttaching }

  init(pluginID) {
    // Zotero has no "reader opened" event; the toolbar renders once per reader and on updates.
    this.onToolbar = event => this.attach(event.reader);
    Zotero.Reader.registerEventListener("renderToolbar", this.onToolbar, pluginID);
    for (let reader of Zotero.Reader._readers) {
      this.attach(reader);
    }
  },

  destroy() {
    Zotero.Reader.unregisterEventListener("renderToolbar", this.onToolbar);
    for (let reader of this.readers.keys()) {
      this.detach(reader);
    }
  },

  detach(reader) {
    let state = this.readers.get(reader);
    this.readers.delete(reader);
    // Separately, so one failure cannot leave the other listener behind. A window that is already
    // gone took its listeners with it.
    for (let unlisten of [state?.detach, state?.readingDetach, ...(state?.readingUnlisten.values() ?? [])]) {
      try {
        unlisten?.();
      }
      catch (e) {
        Zotero.debug(`Cite Backlinks: listener already gone: ${e}`);
      }
    }
  },

  async attach(reader) {
    for (let known of this.readers.keys()) {
      if (!Zotero.Reader._readers.includes(known)) {
        this.detach(known);
      }
    }
    let state = this.readers.get(reader);
    if (!state) {
      state = {
        view: null, cameFrom: null, detach: null, isAttaching: false, isPending: false,
        linkedViews: new WeakSet(), readingDetach: null, readingUnlisten: new Map(), readingCameFrom: null, // reading view -> unlisten
        readingEntries: new WeakMap(), // reading view -> Map(entry number -> block id), when we linked
        readingFigures: new WeakMap(), // reading view -> CiteBacklinksFigures.readingFigures result
      };
      this.readers.set(reader, state);
    }
    if (state.isAttaching) {
      // The view may be recreated while an attach is in flight; check again afterwards.
      state.isPending = true;
      return;
    }
    state.isAttaching = true;
    // True once the plugin was shut down or this reader was detached during an await.
    let isStale = () => this.readers.get(reader) !== state;
    try {
      await reader._initPromise;
      if (!isStale()) {
        this.watchReading(reader, state);
      }
      let view = reader._internalReader?._primaryView;
      // Only the classic PDF view computes citation/reference overlays.
      if (isStale() || !view?._processedPageOverlays || view === state.view) {
        return;
      }
      await view.initializedPromise;
      if (isStale()) {
        return;
      }
      try {
        state.detach?.();
      }
      catch (e) {
        // Previous view was destroyed on reload.
      }
      state.view = view;
      state.cameFrom = null;
      state.detach = this.listen(reader, view, state);
      this.applyFallback(reader, view, () => isStale() || state.view !== view)
        .catch(e => Zotero.logError(e));
    }
    catch (e) {
      Zotero.logError(e);
    }
    finally {
      state.isAttaching = false;
    }
    if (state.isPending && !isStale()) {
      state.isPending = false;
      await this.attach(reader);
    }
  },

  // Zotero misses many reference lists (manuscripts with margin line numbers, several journal
  // layouts) and then links no citation at all. When the fallback detector finds clearly more,
  // its citations and references replace Zotero's in the reader. Figure mentions are added in any
  // case. Zotero's own click on a citation and the "Cited in" list then work for both.
  async applyFallback(reader, view, isStale) {
    // The view is reached through waived wrappers, so pdf.js globals of its frame are visible;
    // arguments passed into the frame must be cloned into it.
    let pdfWindow = Components.utils.unwaiveXrays(view._iframeWindow);
    let pdfDocument = view._iframeWindow.PDFViewerApplication.pdfDocument;
    // Asking the worker again gives Zotero's own result without racing the reader for it.
    let processed = toPlain(await pdfDocument.getProcessedData());
    let pageCount = Math.min(pdfDocument.numPages, CiteBacklinksDetector.MAX_PAGES);
    let pageData = [];
    for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
      if (isStale()) {
        return;
      }
      let request = Components.utils.cloneInto({ pageIndex }, pdfWindow);
      pageData.push(toPlain(await pdfDocument.getPageData(request)));
    }
    let pageChars = pageData.map(page => page.chars);
    let result = CiteBacklinksDetector.detectCitations(pageChars);
    let figures = CiteBacklinksFigures.detectFigures(pageChars);
    let zoteroCitations = countCitations(processed.pages);
    let isReplacing = CiteBacklinksDetector.shouldReplace(result.citationCount, zoteroCitations);
    if (isStale() || (!isReplacing && !figures.citationCount)) {
      return;
    }
    // The reader stores its own copy when its request returns; ours has to land after it.
    // The reader fills every page in one synchronous loop, so one key means all of them.
    let hasArrived = () => isStale() || Object.keys(view._processedPageOverlays).length > 0;
    if (Object.keys(processed.pages).length && !await waitFor(hasArrived, FALLBACK_WAIT_MS)) {
      Zotero.debug("Cite Backlinks: the reader's own citation data did not arrive; fallback skipped");
      return;
    }
    if (isStale()) {
      return;
    }
    let ours = isReplacing ? CiteBacklinksDetector.overlaysByPage(result.overlays) : {};
    this.injectOverlays(reader, view, this.mergePages(processed, pageData, ours, figures.overlays));
    if (isReplacing) {
      Zotero.debug(`Cite Backlinks: fallback detector linked ${result.citationCount} citations `
        + `to ${result.referenceCount} references (Zotero: ${zoteroCitations})`);
    }
    Zotero.debug(`Cite Backlinks: linked ${figures.citationCount} figure mentions`);
  },

  // Overlays per page: Zotero's, with citations swapped for ours when ours replace them, plus figures.
  mergePages(processed, pageData, ours, figureOverlays) {
    let figures = CiteBacklinksDetector.overlaysByPage(figureOverlays);
    let keys = new Set([...Object.keys(processed.pages), ...Object.keys(ours), ...Object.keys(figures)]);
    let merged = {};
    for (let key of keys) {
      let base = processed.pages[key]?.overlays ?? pageData[key]?.overlays ?? [];
      let page = Object.keys(ours).length ? CiteBacklinksDetector.mergePageOverlays(base, ours[key] || []) : base;
      merged[key] = CiteBacklinksFigures.addFigureOverlays(page, figures[key] || []);
    }
    return merged;
  },

  // Reading mode is a separate view with its own HTML; every new one loads a new frame, and that
  // load is caught on the reader document.
  watchReading(reader, state) {
    if (state.readingDetach) {
      return;
    }
    let readerDoc = reader._iframeWindow.document;
    let onLoad = () => this.linkReadingViews(reader, state);
    readerDoc.addEventListener("load", onLoad, true);
    state.readingDetach = () => readerDoc.removeEventListener("load", onLoad, true);
    this.linkReadingViews(reader, state);
  },

  linkReadingViews(reader, state) {
    let internal = reader._internalReader;
    for (let view of [internal?._primarySDTView, internal?._secondarySDTView]) {
      if (view && !state.linkedViews.has(view)) {
        state.linkedViews.add(view);
        this.linkWhenReady(reader, view, state).catch(e => Zotero.logError(e));
      }
    }
  },

  async linkWhenReady(reader, view, state) {
    await view.initializedPromise;
    if (this.readers.get(reader) !== state) {
      return;
    }
    this.forgetClosedViews(state);
    state.readingUnlisten.set(view, this.listenReading(reader, view, state));
    state.readingCameFrom = null;
    let entries = this.linkReadingView(view);
    if (entries) {
      state.readingEntries.set(view, entries);
    }
    // After the superscripts: their count is compared with Zotero's own links.
    state.readingFigures.set(view, this.linkReadingFigures(view));
  },

  // Reading mode is rebuilt on every switch; closed views must not stay referenced.
  forgetClosedViews(state) {
    for (let [view, unlisten] of [...state.readingUnlisten]) {
      if (Components.utils.isDeadWrapper(view._iframeWindow) || !view._iframeWindow?.document) {
        state.readingUnlisten.delete(view);
        try {
          unlisten();
        }
        catch (e) {
          Zotero.debug(`Cite Backlinks: listener already gone: ${e}`);
        }
      }
    }
  },

  // Reading mode gets the same "Cited in" list as the PDF view, for Zotero's own links and ours.
  listenReading(reader, view, state) {
    let win = Components.utils.unwaiveXrays(view._iframeWindow);
    return this.listenFrame(reader, win, event => this.handleReadingClick(reader, view, state, event));
  },

  handleReadingClick(reader, view, state, event) {
    let doc = Components.utils.unwaiveXrays(view._iframeDocument);
    let link = event.target.closest?.("a");
    if (link) {
      // Zotero itself scrolls to the entry; remember where the reader left the text.
      // Other links (DOI, URL) keep Zotero's own behaviour.
      if (link.classList.contains("sdt-ref")) {
        state.readingCameFrom = link;
      }
      return;
    }
    if (!doc.defaultView.getSelection().isCollapsed) {
      return;
    }
    let entries = state.readingEntries.get(view);
    let links = this.linksToFigure(doc, event, state.readingFigures.get(view))
      ?? (entries ? this.linksToEntry(doc, event, entries) : this.linksToBlock(doc, event.target));
    if (!links.length) {
      return;
    }
    let citations = links.map(a => ({
      before: textAround(a.closest(BLOCK_SELECTOR) ?? doc.body, a).before,
      text: readingText(a),
    }));
    let rows = CiteBacklinksLib.readingRows(citations, links.indexOf(state.readingCameFrom), SNIPPET_CHARS);
    this.showPopup(reader, view, event, rows.map(row => ({
      label: row.label,
      isOrigin: row.isOrigin,
      pick: () => this.goToReadingCitation(reader, view, links[row.index]),
    })));
  },

  // Links to a caption or the supplementary heading, when the click is on its label; else null.
  linksToFigure(doc, event, found) {
    // The caption may be a part span inside a merged paragraph, or the block itself.
    let block = [event.target.closest("[data-ref-path]"), event.target.closest(BLOCK_SELECTOR)]
      .find(el => found?.byId.has(el?.id));
    if (!block) {
      return null;
    }
    let label = found.byId.get(block.id);
    let caret = doc.caretPositionFromPoint(event.clientX, event.clientY);
    let offset = caret ? textOffset(block, caret.offsetNode, caret.offset) : -1;
    if (offset < label.start || offset > label.end) {
      return null;
    }
    return [...doc.querySelectorAll("a.sdt-ref")].filter(a => a.getAttribute("href") === "#" + block.id);
  },

  // Our links: every link citing the entry under the click. A link to "3,4" points to entry 3's
  // block, yet it also cites entry 4, which may sit in another block.
  linksToEntry(doc, event, entries) {
    let block = event.target.closest(BLOCK_SELECTOR);
    let numbers = [...entries].filter(([, id]) => id === block?.id).map(([number]) => number);
    if (!numbers.length) {
      return [];
    }
    let caret = doc.caretPositionFromPoint(event.clientX, event.clientY);
    let offset = caret ? textOffset(block, caret.offsetNode, caret.offset) : 0;
    let number = CiteBacklinksDetector.readingEntryAt(readingText(block), offset, numbers);
    return [...doc.querySelectorAll("a.sdt-ref")]
      .filter(a => CiteBacklinksDetector.parseNumbers(readingText(a)).includes(number));
  },

  // Zotero's own links: every link to the nearest element around the click that a link points to.
  linksToBlock(doc, target) {
    let links = [...doc.querySelectorAll("a.sdt-ref")];
    let targets = new Set(links.map(a => a.getAttribute("href")));
    for (let el = target; el; el = el.parentElement) {
      if (el.id && targets.has("#" + el.id)) {
        return links.filter(a => a.getAttribute("href") === "#" + el.id);
      }
    }
    return [];
  },

  // The view's own navigate() records a history point, so the built-in Back returns to the
  // reference list. Its location object must be created in the reader's frame.
  goToReadingCitation(reader, view, link) {
    let win = link.ownerDocument.defaultView;
    let top = Math.max(0, win.scrollY + link.getBoundingClientRect().top - win.innerHeight / 2);
    view.navigate(Components.utils.cloneInto({ scrollCoords: [win.scrollX, top] }, reader._iframeWindow));
    this.flash(link).catch(e => Zotero.logError(e));
  },

  // An outline only: the link's text is not touched.
  async flash(link) {
    link.style.outline = "2px solid Highlight";
    await Zotero.Promise.delay(FLASH_MS);
    if (!Components.utils.isDeadWrapper(link)) {
      link.style.outline = "";
    }
  },

  // When Zotero missed the reference list, reading mode shows superscripts as plain <sup>. Each one
  // that cites known entries is wrapped in the same kind of link Zotero renders itself
  // (<a class="sdt-ref" href="#sdt-...">), so a click scrolls to the entry. Wrapping moves the <sup>
  // without touching its text, so annotation positions and search are unaffected.
  // Returns the entries it linked to, or null when it left the view as it was.
  linkReadingView(view) {
    let doc = Components.utils.unwaiveXrays(view._iframeDocument);
    let blocks = readingBlocks(doc);
    let texts = blocks.map(el => ({ id: el.id, text: readingText(el) }));
    let found = CiteBacklinksDetector.readingEntries(texts);
    if (!found) {
      return null;
    }
    let links = [];
    for (let k = CiteBacklinksDetector.readingFrontMatterEnd(texts); k < found.firstBlock; k++) {
      for (let sup of blocks[k].querySelectorAll("sup")) {
        let numbers = this.citedNumbers(blocks[k], sup, found.entries);
        if (numbers) {
          links.push({ sup, id: found.entries.get(numbers[0]) });
        }
      }
    }
    let existing = doc.querySelectorAll("a.sdt-ref").length;
    if (!CiteBacklinksDetector.shouldReplace(links.length, existing)) {
      return null;
    }
    for (let { sup, id } of links) {
      let link = doc.createElement("a");
      link.className = "sdt-ref";
      link.setAttribute("href", "#" + id);
      sup.before(link);
      link.append(sup);
    }
    Zotero.debug(`Cite Backlinks: reading mode linked ${links.length} superscripts to `
      + `${found.entries.size} references (Zotero: ${existing})`);
    return found.entries;
  },

  // "Fig. 2b" becomes a link to the caption of Figure 2, like Zotero's own links; the caption label
  // is coloured as a link and opens the "Cited in" list. Text nodes are split, their text is not
  // changed, the way bold word starts of easy-read work.
  linkReadingFigures(view) {
    let doc = Components.utils.unwaiveXrays(view._iframeDocument);
    let blocks = readingBlocks(doc);
    let texts = blocks.map(el => ({ id: el.id, text: readingText(el) }));
    // A caption can also be a later part of a merged paragraph, so part spans are searched too.
    let blockSet = new Set(blocks);
    let units = [...doc.querySelectorAll("[data-ref-path]")].filter(el => blockSet.has(el) || el.localName === "span");
    let found = CiteBacklinksFigures.readingFigures(units.map(el => ({ id: el.id, text: readingText(el) })));
    // Labels first: a mention inside a label is the caption itself and is not linked.
    for (let id of found.captions.values()) {
      let { start, end } = found.byId.get(id);
      let label = doc.createElement("span");
      label.className = FIGURE_LABEL_CLASS;
      this.wrapText(doc.getElementById(id), start, end, label, true);
    }
    let count = 0;
    blocks.forEach((block, k) => {
      let from = CiteBacklinksFigures.figureCaption(texts[k].text)?.end ?? 0;
      for (let mention of CiteBacklinksFigures.figureMentions(texts[k].text, from)) {
        let id = CiteBacklinksFigures.figureTarget(found, mention);
        if (id && id !== block.id && this.wrapText(block, mention.start, mention.end, this.figureLink(doc, id))) {
          count++;
        }
      }
    });
    this.addFigureStyle(doc);
    Zotero.debug(`Cite Backlinks: reading mode linked ${count} figure mentions to ${found.captions.size} captions`);
    return found;
  },

  figureLink(doc, id) {
    let link = doc.createElement("a");
    link.className = "sdt-ref";
    link.setAttribute("href", "#" + id);
    return link;
  },

  // Wraps characters [start, end) of readingText(block) in element, outside other links. The range
  // is widened to whole children of its spans (a bold word start, a <sup>) and, across sibling
  // spans, to whole spans, so no element is cut in two and annotation offsets stay as they are.
  // With isClipped, a range running into the next span is cut at the end of its first span.
  wrapText(block, start, end, element, isClipped = false) {
    let range = rangeAt(block, start, end);
    let first = range?.startContainer.parentElement.closest("[data-text-index]");
    let last = range?.endContainer.parentElement.closest("[data-text-index]");
    if (!first || !last || (first !== last && !isClipped && first.parentElement !== last.parentElement)) {
      return false;
    }
    if (first !== last && isClipped) {
      range.setEnd(first, first.childNodes.length);
      last = first;
    }
    this.widenRange(range, first, last);
    let ancestor = range.commonAncestorContainer;
    let isInLink = (ancestor.nodeType === 1 ? ancestor : ancestor.parentElement).closest(`a, .${FIGURE_LABEL_CLASS}`);
    let extra = readingText(range.cloneContents()).length - (end - start);
    if (isInLink || range.cloneContents().querySelector(`a, .${FIGURE_LABEL_CLASS}`)
      || (!isClipped && extra > MAX_WRAP_EXTRA_CHARS)) {
      return false;
    }
    element.append(range.extractContents());
    range.insertNode(element);
    return true;
  },

  // Moves both range ends out of partly covered elements: to whole spans when the range crosses
  // spans, else to whole children of the span.
  widenRange(range, first, last) {
    let outer = node => {
      let span = node.parentElement.closest("[data-text-index]");
      let child = node;
      while (child.parentNode !== span) {
        child = child.parentNode;
      }
      return child;
    };
    if (first !== last) {
      range.setStartBefore(first);
      range.setEndAfter(last);
      return;
    }
    // A container that is the span itself or a text node directly in it needs no widening.
    let isInside = node => node !== first && node.parentElement !== first;
    if (isInside(range.startContainer)) {
      range.setStartBefore(outer(range.startContainer));
    }
    if (isInside(range.endContainer)) {
      range.setEndAfter(outer(range.endContainer));
    }
  },

  addFigureStyle(doc) {
    if (doc.getElementById(FIGURE_STYLE_ID)) {
      return;
    }
    let style = doc.createElement("style");
    style.id = FIGURE_STYLE_ID;
    style.textContent = `.${FIGURE_LABEL_CLASS} { color: var(--link-color); cursor: pointer; }`;
    doc.head.append(style);
  },

  // Numbers a superscript cites, or null for links, exponents and author markers.
  citedNumbers(block, sup, entries) {
    let numbers = sup.closest("a") ? null : CiteBacklinksDetector.readingCitation(sup.textContent, entries);
    if (!numbers) {
      return null;
    }
    let { before, after } = textAround(block, sup);
    let isOther = CiteBacklinksDetector.isReadingExponent(sup.textContent, before)
      || CiteBacklinksDetector.isReadingAuthorMarker(before, after);
    return isOther ? null : numbers;
  },

  injectOverlays(reader, view, pages) {
    let raw = Components.utils.waiveXrays(view);
    let cloned = Components.utils.waiveXrays(Components.utils.cloneInto(pages, reader._iframeWindow));
    for (let key of Object.keys(pages)) {
      raw._processedPageOverlays[key] = cloned[key];
      if (raw._pdfPages[key]) {
        raw._pdfPages[key] = raw._mergeProcessedPageData(Number(key), raw._pdfPages[key]);
      }
    }
    raw._render();
  },

  // Listeners on a view's frame: a click without a drag goes to onClick; pressing anywhere,
  // Escape or a scroll closes the popup.
  listenFrame(reader, win, onClick) {
    let down = null;
    let onPointerDown = (event) => {
      down = [event.clientX, event.clientY];
      this.closePopup(reader);
    };
    let onPointerUp = (event) => {
      let isClick = down && event.button === 0
        && Math.abs(event.clientX - down[0]) <= CLICK_TOLERANCE_PX
        && Math.abs(event.clientY - down[1]) <= CLICK_TOLERANCE_PX;
      down = null;
      if (!isClick) {
        return;
      }
      try {
        onClick(event);
      }
      catch (e) {
        Zotero.logError(e);
      }
    };
    let onKeyDown = (event) => {
      if (event.key === "Escape") {
        this.closePopup(reader);
      }
    };
    let onScroll = () => this.closePopup(reader);
    let listeners = [["pointerdown", onPointerDown], ["pointerup", onPointerUp], ["keydown", onKeyDown], ["scroll", onScroll]];
    for (let [type, listener] of listeners) {
      win.addEventListener(type, listener, true);
    }
    return () => {
      for (let [type, listener] of listeners) {
        win.removeEventListener(type, listener, true);
      }
      this.closePopup(reader);
    };
  },

  listen(reader, view, state) {
    let pdfWindow = Components.utils.unwaiveXrays(view._iframeWindow);
    let readerWindow = reader._iframeWindow;
    let unlistenFrame = this.listenFrame(reader, pdfWindow, event => this.handleClick(reader, view, state, event));
    let onOuterPointerDown = (event) => {
      if (!event.target.closest?.("#" + POPUP_ID)) {
        this.closePopup(reader);
      }
    };
    let onKeyDown = (event) => {
      if (event.key === "Escape") {
        this.closePopup(reader);
      }
    };
    readerWindow.addEventListener("pointerdown", onOuterPointerDown, true);
    readerWindow.addEventListener("keydown", onKeyDown, true);

    return () => {
      unlistenFrame();
      readerWindow.removeEventListener("pointerdown", onOuterPointerDown, true);
      readerWindow.removeEventListener("keydown", onKeyDown, true);
    };
  },

  copyOverlays(view, pageIndex) {
    let raw = view._processedPageOverlays[pageIndex];
    if (!raw) {
      return [];
    }
    let overlays = [];
    for (let i = 0; i < raw.length; i++) {
      let { type, position } = raw[i];
      if (type !== "citation" && type !== "reference") {
        continue;
      }
      let citations = [];
      let rawCitations = raw[i].citations || [];
      for (let j = 0; j < rawCitations.length; j++) {
        citations.push({
          text: charsToText(rawCitations[j].word),
          offset: rawCitations[j].offset,
          position: toPlain(rawCitations[j].position),
        });
      }
      overlays.push({ type, position: toPlain(position), citations });
    }
    return overlays;
  },

  handleClick(reader, view, state, event) {
    let rawPosition = view.pointerEventToPosition(event);
    if (!rawPosition) {
      return;
    }
    let position = toPlain(rawPosition);
    let overlays = this.copyOverlays(view, position.pageIndex);

    let citation = CiteBacklinksLib.findOverlayAt(overlays, position, "citation");
    if (citation) {
      // Zotero itself jumps to the reference; remember where the reader left the text.
      state.cameFrom = citation.position;
      return;
    }
    // A DOI or URL inside the reference keeps Zotero's own behaviour.
    if (view._getSelectableOverlay(rawPosition)) {
      return;
    }
    let reference = CiteBacklinksLib.findOverlayAt(overlays, position, "reference", REFERENCE_HIT_PADDING_PT);
    if (!reference?.citations.length) {
      return;
    }
    let pageLabels = toPlain(view._pageLabels || []);
    let rows = CiteBacklinksLib.buildRows(reference.citations, state.cameFrom, pageLabels);
    this.showPopup(reader, view, event, rows.map(row => ({
      label: `p. ${row.pageLabel} · ${row.text}`,
      isOrigin: row.isOrigin,
      // navigate() scrolls, flashes the citation and records a history point, so the
      // built-in Back (Alt+Left) returns to the reference list.
      pick: () => reader.navigate({ position: row.position }).catch(e => Zotero.logError(e)),
    })));
  },

  // The popup lives in the outer reader document, not in the view's frame: clicks on it must not
  // reach Zotero's own pointer handlers, which would act on the page underneath.
  // rows: [{ label, isOrigin, pick }]
  showPopup(reader, view, event, rows) {
    let win = reader._iframeWindow;
    let doc = win.document;
    let frame = view._iframe.getBoundingClientRect();
    let left = Math.min(frame.left + event.clientX, win.innerWidth - POPUP_WIDTH_PX - POPUP_MARGIN_PX);
    let top = Math.min(frame.top + event.clientY + POPUP_OFFSET_PX, win.innerHeight - POPUP_MAX_HEIGHT_PX - POPUP_MARGIN_PX);

    let popup = doc.createElement("div");
    popup.id = POPUP_ID;
    popup.setAttribute("role", "menu");
    popup.style.cssText = `position:fixed; left:${Math.max(POPUP_MARGIN_PX, left)}px; top:${Math.max(POPUP_MARGIN_PX, top)}px;`
      + `width:${POPUP_WIDTH_PX}px; max-height:${POPUP_MAX_HEIGHT_PX}px; overflow:auto; box-sizing:border-box;`
      + "z-index:2147483647; padding:6px; border:1px solid GrayText; border-radius:6px;"
      + "background:Canvas; color:CanvasText; font:13px system-ui, sans-serif;"
      + "box-shadow:0 2px 10px rgba(0,0,0,.3);";

    let title = doc.createElement("div");
    title.textContent = rows.length === 1 ? "Cited in 1 place" : `Cited in ${rows.length} places`;
    title.style.cssText = "padding:2px 8px 6px; color:GrayText; font-size:11px;";
    popup.append(title);

    for (let row of rows) {
      let item = doc.createElement("div");
      item.setAttribute("role", "menuitem");
      item.textContent = (row.isOrigin ? ORIGIN_MARK : "") + row.label;
      item.style.cssText = "padding:4px 8px; border-radius:4px; cursor:pointer; white-space:nowrap;"
        + "overflow:hidden; text-overflow:ellipsis;" + (row.isOrigin ? "font-weight:600;" : "");
      item.addEventListener("mouseenter", () => {
        item.style.background = "Highlight";
        item.style.color = "HighlightText";
      });
      item.addEventListener("mouseleave", () => {
        item.style.background = "";
        item.style.color = "";
      });
      item.addEventListener("click", () => {
        this.closePopup(reader);
        try {
          row.pick();
        }
        catch (e) {
          Zotero.logError(e);
        }
      });
      popup.append(item);
    }
    doc.body.append(popup);
  },

  closePopup(reader) {
    reader._iframeWindow?.document.getElementById(POPUP_ID)?.remove();
  },
};
