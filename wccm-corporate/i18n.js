/* West Coast Capital Mortgage — Lazy i18n loader.
   Default English loads only this ~1.6 KB bootstrap; full dictionaries
   (i18n-dict.js and optional i18n-investor-dict.js) are fetched only when a
   non-English language is saved or selected. */
(function () {
  "use strict";
  var LANGS = ["en", "es", "ru", "zh"], STORE = "wccmLang";
  var s = document.currentScript;
  if (!s) {
    var all = document.getElementsByTagName("script");
    for (var i = all.length - 1; i >= 0; i--) {
      if ((all[i].getAttribute("src") || "").indexOf("i18n.js") >= 0) { s = all[i]; break; }
    }
  }
  var selfSrc = s ? (s.getAttribute("src") || "i18n.js") : "i18n.js";
  var dictSrc = selfSrc.replace("i18n.js", "i18n-dict.js");
  var loading = false, loaded = false, queue = [];

  function readLang() {
    var l = null;
    try { l = localStorage.getItem(STORE); } catch (e) {}
    return LANGS.indexOf(l) >= 0 ? l : "en";
  }
  function writeLang(l) {
    try { localStorage.setItem(STORE, l); } catch (e) {}
  }
  function markButtons(lang) {
    Array.prototype.forEach.call(document.querySelectorAll(".lang-switch button"), function (b) {
      b.classList.toggle("active", b.getAttribute("data-lang") === lang);
    });
  }
  function injectScript(src, cb) {
    var el = document.createElement("script");
    el.src = src;
    el.onload = cb;
    el.onerror = cb;
    (document.head || document.body || document.documentElement).appendChild(el);
  }
  function loadDict(cb) {
    if (loaded) { cb(); return; }
    queue.push(cb);
    if (loading) return;
    loading = true;
    function loadMain() {
      injectScript(dictSrc, function () {
        loaded = true;
        loading = false;
        var cbs = queue.splice(0, queue.length);
        for (var j = 0; j < cbs.length; j++) cbs[j]();
      });
    }
    if (window.__wccmInvestorDictSrc && !window.WCCM_I18N_EXTRA) {
      injectScript(window.__wccmInvestorDictSrc, loadMain);
    } else {
      loadMain();
    }
  }
  function setLang(lang) {
    if (LANGS.indexOf(lang) < 0) lang = "en";
    writeLang(lang);
    window.__wccmPendingLang = lang;
    if (lang === "en" && !loaded) {
      window.I18N.lang = "en";
      document.documentElement.lang = "en";
      markButtons("en");
      return;
    }
    window.I18N.lang = lang;
    markButtons(lang);
    loadDict(function () {
      if (window.I18N && window.I18N.setLang && loaded) {
        window.I18N.setLang(window.__wccmPendingLang || lang);
      }
    });
  }
  var initial = readLang();
  window.I18N = {
    lang: initial,
    setLang: setLang,
    apply: function () {},
    t: function (str) { return str; }
  };
  function bindButtons() {
    Array.prototype.forEach.call(document.querySelectorAll(".lang-switch button"), function (b) {
      if (b.__wccmLangBound) return;
      b.__wccmLangBound = true;
      b.addEventListener("click", function () {
        window.I18N.setLang(b.getAttribute("data-lang"));
      });
    });
  }
  function init() {
    bindButtons();
    if (initial !== "en") {
      setLang(initial);
    } else {
      document.documentElement.lang = "en";
      markButtons("en");
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
