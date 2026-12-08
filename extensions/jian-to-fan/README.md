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

Default is **all sites**: the script uses `@match *://*/*`, so it runs on every
http(s) page. MyPack treats that pattern as every page, as other userscript
managers do.

The Hub list MyPack reads cannot store the site `*`. The app catalog drops a
hub entry whose `sites` contains `*`, `/`, `:` or a space, and it requires 1
to 20 host names. No sister extension in this repo is global. The published Hub
index writes the display label `all-sites` for this script. That label is only
what the Hub card shows. Where the script runs is still its own
`@match *://*/*`.

## What it asks for

- `GM_getValue` for the Options key `target`.
- `@resource mypack-options options.json`.
- `@require` pinned OpenCC JS (`opencc-js@1.4.2` `cn2t` UMD from jsDelivr).
  Dictionaries stay in that script; nothing is sent off the page after load.

## Tests

```sh
node --test extensions/jian-to-fan/jian-to-fan.test.js
```
