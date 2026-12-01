/* global Zotero, Services */

var CiteBacklinks;
var CiteBacklinksLib;
var CiteBacklinksDetector;
var CiteBacklinksFigures;

function install() {}

function uninstall() {}

function startup({ id, rootURI }) {
  Services.scriptloader.loadSubScript(rootURI + "lib.js");
  Services.scriptloader.loadSubScript(rootURI + "detector.js");
  Services.scriptloader.loadSubScript(rootURI + "figures.js");
  Services.scriptloader.loadSubScript(rootURI + "cite-backlinks.js");
  CiteBacklinks.init(id);
}

function shutdown() {
  CiteBacklinks?.destroy();
  CiteBacklinks = undefined;
  CiteBacklinksLib = undefined;
  CiteBacklinksDetector = undefined;
  CiteBacklinksFigures = undefined;
}
