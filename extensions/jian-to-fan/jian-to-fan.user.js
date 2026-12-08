// ==UserScript==
// @name         化簡為繁
// @namespace    https://mypack.dev/userscripts
// @version      0.1.0
// @description  Convert Simplified Chinese on the page to Traditional (Hong Kong by default) with OpenCC. Skips inputs, code and scripts.
// @match        https://*.baidu.com/*
// @match        https://baidu.com/*
// @match        https://*.bilibili.com/*
// @match        https://bilibili.com/*
// @match        https://*.zhihu.com/*
// @match        https://zhihu.com/*
// @match        https://*.weibo.com/*
// @match        https://weibo.com/*
// @match        https://*.douban.com/*
// @match        https://douban.com/*
// @match        https://*.qq.com/*
// @match        https://qq.com/*
// @match        https://*.163.com/*
// @match        https://163.com/*
// @match        https://*.sina.com.cn/*
// @match        https://sina.com.cn/*
// @match        https://*.sohu.com/*
// @match        https://sohu.com/*
// @match        https://*.csdn.net/*
// @match        https://csdn.net/*
// @match        https://*.juejin.cn/*
// @match        https://juejin.cn/*
// @match        https://*.sspai.com/*
// @match        https://sspai.com/*
// @match        https://*.thepaper.cn/*
// @match        https://thepaper.cn/*
// @match        https://*.36kr.com/*
// @match        https://36kr.com/*
// @match        https://*.ithome.com/*
// @match        https://ithome.com/*
// @match        https://*.smzdm.com/*
// @match        https://smzdm.com/*
// @match        https://*.xiaohongshu.com/*
// @match        https://xiaohongshu.com/*
// @match        https://*.douyin.com/*
// @match        https://douyin.com/*
// @match        https://zh.wikipedia.org/*
// @match        https://zh.m.wikipedia.org/*
// @run-at       document-idle
// @grant        GM_getValue
// @resource     mypack-options options.json
// @require      https://cdn.jsdelivr.net/npm/opencc-js@1.4.2/dist/umd/cn2t.js
// ==/UserScript==

/*
 * 化簡為繁 — Simplified → Traditional Chinese on the page.
 *
 * Uses OpenCC (opencc-js, dictionaries from byvoid/OpenCC) in the page.
 * Default is s2hk (cn → hk) for Hong Kong Traditional; Options can switch
 * to OpenCC Taiwan (tw), Taiwan with phrases (twp), or OpenCC "t".
 *
 * Walks visible text nodes. Skips script/style/code/pre/kbd/samp, form
 * fields, contenteditable, and nodes under [data-mypack-jian-to-fan].
 * MutationObserver covers content that appears later. Conversion is
 * idempotent: already-Traditional text is left alone.
 *
 * Data: OpenCC runs in-page from a pinned @require. Nothing leaves the
 * page. No network calls beyond loading that script once.
 *
 * Works in MyPack apps and in Violentmonkey / Tampermonkey / ScriptCat.
 */
(function () {
  'use strict';

  // ---- config (pure; exported for tests under node) ------------------------

  var TARGETS = { s2hk: 'hk', s2t: 't', s2tw: 'tw', s2twp: 'twp' };

  function normalizeTarget(raw) {
    var k = String(raw || 's2hk').toLowerCase();
    return TARGETS[k] ? k : 's2hk';
  }

  function openCcTo(target) {
    return TARGETS[normalizeTarget(target)];
  }

  /** Tags whose own text (and descendants) must not be converted. */
  var SKIP_TAGS = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, INPUT: 1, SELECT: 1,
    OPTION: 1, CODE: 1, PRE: 1, KBD: 1, SAMP: 1, SVG: 1, MATH: 1
  };

  function isSkippedElement(el) {
    if (!el || el.nodeType !== 1) return true;
    if (SKIP_TAGS[el.tagName]) return true;
    if (el.isContentEditable) return true;
    if (el.closest && (
      el.closest('[contenteditable=""], [contenteditable="true"], [data-mypack-jian-to-fan]')
    )) return true;
    return false;
  }

  function acceptTextNode(node) {
    var p = node.parentElement;
    if (!p || isSkippedElement(p)) return false;
    if (p.closest && p.closest('script,style,noscript,textarea,code,pre,kbd,samp,svg,math,[contenteditable="true"],[contenteditable=""],[data-mypack-jian-to-fan]')) {
      return false;
    }
    return true;
  }

  // ---- converter -----------------------------------------------------------

  function getOpenCC() {
    var O = (typeof globalThis !== 'undefined' && globalThis.OpenCC) ||
      (typeof window !== 'undefined' && window.OpenCC) ||
      (typeof self !== 'undefined' && self.OpenCC) || null;
    return O;
  }

  function makeConvert(target) {
    var O = getOpenCC();
    if (!O || typeof O.Converter !== 'function') {
      return function (s) { return s; };
    }
    var to = openCcTo(target);
    var conv = O.Converter({ from: 'cn', to: to });
    return function (s) {
      if (!s) return s;
      return conv(s);
    };
  }

  function readOptionTarget() {
    try {
      if (typeof GM_getValue === 'function') {
        return normalizeTarget(GM_getValue('target', 's2hk'));
      }
    } catch (e) { /* ignore */ }
    return 's2hk';
  }

  // ---- page walk -----------------------------------------------------------

  function convertRoot(root, convert) {
    if (!root || !convert) return 0;
    if (root.nodeType === 1 && isSkippedElement(root)) return 0;
    var n = 0;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        return acceptTextNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    var node;
    while ((node = walker.nextNode())) {
      var text = node.nodeValue;
      if (!text || !/[\u4e00-\u9fff]/.test(text)) continue;
      var next = convert(text);
      if (next !== text) {
        node.nodeValue = next;
        n++;
      }
    }
    return n;
  }

  function markConverted(el) {
    if (el && el.nodeType === 1) el.setAttribute('data-mypack-jian-to-fan', '1');
  }

  function startObserver(convert) {
    var scheduled = false;
    var pending = [];
    function flush() {
      scheduled = false;
      var roots = pending;
      pending = [];
      for (var i = 0; i < roots.length; i++) {
        try { convertRoot(roots[i], convert); } catch (e) { /* keep going */ }
      }
    }
    function queue(root) {
      if (!root) return;
      pending.push(root);
      if (!scheduled) {
        scheduled = true;
        (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(flush, 0);
      }
    }
    var mo = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (m.type === 'characterData' && m.target && m.target.parentNode) {
          queue(m.target.parentNode);
        } else if (m.type === 'childList') {
          for (var j = 0; j < m.addedNodes.length; j++) {
            var n = m.addedNodes[j];
            if (n.nodeType === 1 || n.nodeType === 3) queue(n.nodeType === 3 ? n.parentNode : n);
          }
        }
      }
    });
    var root = document.documentElement || document.body;
    if (root) {
      mo.observe(root, { childList: true, subtree: true, characterData: true });
    }
    return mo;
  }

  function boot() {
    var target = readOptionTarget();
    var convert = makeConvert(target);
    try {
      if (document.title) {
        var t2 = convert(document.title);
        if (t2 !== document.title) document.title = t2;
      }
    } catch (e) { /* ignore */ }
    convertRoot(document.body || document.documentElement, convert);
    startObserver(convert);
  }

  var api = {
    normalizeTarget: normalizeTarget,
    openCcTo: openCcTo,
    TARGETS: TARGETS,
    isSkippedElement: isSkippedElement,
    acceptTextNode: acceptTextNode,
    SKIP_TAGS: SKIP_TAGS,
    makeConvert: makeConvert,
    convertRoot: convertRoot,
    markConverted: markConverted
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    boot();
  }
})();
