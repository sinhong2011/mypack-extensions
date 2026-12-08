# 化簡為繁

Converts Simplified Chinese text on the page to Traditional Chinese with
[OpenCC](https://github.com/byvoid/opencc) via
[opencc-js](https://github.com/nk2028/opencc-js).

- Default target is **Hong Kong Traditional** (`s2hk` / OpenCC `cn → hk`).
- MyPack Options can switch to OpenCC `s2t`, Taiwan `s2tw`, or Taiwan with
  phrases `s2twp`. Reopen apps after changing Options.
- Walks text nodes on load and watches the page with a `MutationObserver` for
  content that appears later.
- Skips `<script>`, `<style>`, `<noscript>`, `<code>`, `<pre>`, `<kbd>`,
  `<samp>`, SVG/MathML, `<input>`, `<textarea>`, `<select>`, and
  `contenteditable` regions. Subtrees marked
  `data-mypack-jian-to-fan` are left alone (avoids loops / manual exclusions).

## Sites

Hub scripts must name their hosts (not every site). This extension matches common
Simplified-Chinese content sites: Baidu, Bilibili, Zhihu, Weibo, Douban, QQ,
163, Sina, Sohu, CSDN, Juejin, SSPAI, The Paper, 36Kr, IT Home, SMZDM,
Xiaohongshu, Douyin, and Chinese Wikipedia. To cover another host, fork the
script and add a `@match`.

## What it asks for

- `GM_getValue` for the Options key `target`.
- `@resource mypack-options options.json`.
- `@require` pinned OpenCC JS (`opencc-js@1.4.2` `cn2t` UMD from jsDelivr).
  Dictionaries stay in that script; nothing is sent off the page after load.

## Tests

```sh
node --test extensions/jian-to-fan/jian-to-fan.test.js
```
