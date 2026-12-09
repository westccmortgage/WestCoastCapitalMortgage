/* Lazy-load stub for investor page translations (~285 KB deferred until non-English). */
(function () {
  "use strict";
  var s = document.currentScript;
  if (!s) {
    var all = document.getElementsByTagName("script");
    for (var i = all.length - 1; i >= 0; i--) {
      if ((all[i].getAttribute("src") || "").indexOf("i18n-investor.js") >= 0) { s = all[i]; break; }
    }
  }
  var src = s ? (s.getAttribute("src") || "i18n-investor.js") : "i18n-investor.js";
  window.__wccmInvestorDictSrc = src.replace("i18n-investor.js", "i18n-investor-dict.js");
})();
