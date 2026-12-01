// Paste into Zotero: Tools -> Developer -> Run JavaScript, tick "Run as async function", Run.
// Open the paper tab first (reading mode on, if that is the view to check).
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
let reader = Zotero.Reader._readers.find(r => r.tabID === Zotero_Tabs.selectedID);
let internal = reader?._internalReader;
let sdtDoc = internal?._primarySDTView?._iframeDocument;
let pdf = internal?._primaryView;
let overlays = pdf?._processedPageOverlays ? Object.values(pdf._processedPageOverlays).flat() : [];
let errors = (await Zotero.getErrors(true))
  .filter(e => /cite-backlinks|CiteBacklinks|figures\.js|detector\.js|lib\.js/i.test(e));
return JSON.stringify({
  version: (await AddonManager.getAddonByID("cite-backlinks@onion42"))?.version ?? "not installed",
  readingMode: !!sdtDoc,
  sdtLinks: sdtDoc?.querySelectorAll("a.sdt-ref").length ?? null,
  figureLabels: sdtDoc?.querySelectorAll(".cb-fig-label").length ?? null,
  pdfCitations: overlays.filter(o => o.type === "citation").length,
  errors: errors.slice(-8),
}, null, 1);
