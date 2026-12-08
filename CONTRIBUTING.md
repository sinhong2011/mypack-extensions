# Adding or changing an extension

An extension is one folder: `extensions/<name>/` with

- `<name>.user.js`: the userscript (the folder name in lowercase-words-with-dashes),
- `README.md`: what it does, what it asks for and why,
- optionally `<name>.test.js`: tests run with `node --test`.

Check it before opening a pull request:

```sh
node tools/check.mjs --base origin/main
node --test extensions/*/*.test.js
```

## What the check asks of a script

- `@name` (40 characters at most, not taken), `@namespace`, `@description` (200 at most), `@version` as `1.2.3`.
  A changed script raises its `@version`, so apps see the update.
- `@match` (or `@include`) patterns for the sites it runs on. A script may use
  `@match *://*/*` (all sites) when the feature is meant for every page, as
  化簡為繁 does. MyPack's Hub catalog rejects a published `sites` value of `*`
  (it must be a host name, 1 to 20 of them), so `tools/build-index.mjs` writes
  the display label `all-sites` in the Hub list. The script itself still runs
  everywhere because of its `@match`.

- `@grant none`, or each GM function it uses, from those MyPack provides. `GM_xmlhttpRequest` needs a `@connect` for each
  host it talks to (`@connect *` is refused).
- `@require` and `@resource` over `https://`, pinned to a version or commit (or given a `#sha256=` hash).
- No `eval` or `new Function`: it runs only the code in the file. LF line endings.

## What a reviewer looks at

The check cannot tell what a script does. Before merging, a maintainer reads the change for:

- **Data leaving the page.** Requests to other hosts, beacons, analytics, anything sent with the user's sign-in. It
  should do only what its README says.
- **Reach.** Sites, grants and `@connect` no wider than the feature needs.
- **Readable code.** No minified or obfuscated code; third-party code only through pinned `@require`s worth trusting.
- **The page's own data.** Credentials, cookies and tokens stay where they are; a script may use the page's own requests
  as the page does, as X Thread View does, but never send them elsewhere.

When it is merged, the Hub list on the `hub` branch updates by itself (see the README).

## Options (settings UI in MyPack)

An extension can declare Chrome-like options. MyPack shows them in **Extensions → details → Options**
as native controls (toggle, select, text). Values are shared across apps and feed `GM_getValue` for those keys.

Declare the schema either:

1. A sibling `options.json` and `@resource mypack-options options.json` (preferred for this repo), or
2. Inline JSON: `// @mypack-options {"schemaVersion":1,"options":[…]}`.

Schema version **1** fields per option: `key`, `type` (`boolean` | `string` | `number` | `select`), `label`,
optional `description`, `default`, and for `select` a `choices` array of `{value,label}`.

Scripts that read options must `@grant GM_getValue` (and `GM_setValue` if they write them).
Users reopen apps after changing options in MyPack.

See `extensions/x-thread-view/options.json` for an example (`placement`, `defaultSnap`, `glassBlur`).
