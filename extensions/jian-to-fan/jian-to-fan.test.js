// node --test extensions/jian-to-fan/jian-to-fan.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  normalizeTarget, openCcTo, TARGETS, isSkippedElement, acceptTextNode, SKIP_TAGS
} = require('./jian-to-fan.user.js');

test('normalizeTarget defaults to s2hk and rejects unknown', () => {
  assert.strictEqual(normalizeTarget('s2hk'), 's2hk');
  assert.strictEqual(normalizeTarget('S2TW'), 's2tw');
  assert.strictEqual(normalizeTarget('nope'), 's2hk');
  assert.strictEqual(normalizeTarget(''), 's2hk');
});

test('openCcTo maps option keys to OpenCC locale codes', () => {
  assert.strictEqual(openCcTo('s2hk'), 'hk');
  assert.strictEqual(openCcTo('s2t'), 't');
  assert.strictEqual(openCcTo('s2tw'), 'tw');
  assert.strictEqual(openCcTo('s2twp'), 'twp');
  assert.deepStrictEqual(Object.keys(TARGETS).sort(), ['s2hk', 's2t', 's2tw', 's2twp'].sort());
});

test('SKIP_TAGS covers code, pre, inputs and scripts', () => {
  for (const t of ['SCRIPT', 'STYLE', 'CODE', 'PRE', 'TEXTAREA', 'INPUT', 'KBD', 'SAMP']) {
    assert.ok(SKIP_TAGS[t], t);
  }
});

test('isSkippedElement respects tag, contenteditable and data attr', () => {
  function el(tag, props) {
    return Object.assign({
      nodeType: 1,
      tagName: tag,
      isContentEditable: false,
      closest: function () { return null; }
    }, props || {});
  }
  assert.strictEqual(isSkippedElement(el('P')), false);
  assert.strictEqual(isSkippedElement(el('CODE')), true);
  assert.strictEqual(isSkippedElement(el('PRE')), true);
  assert.strictEqual(isSkippedElement(el('TEXTAREA')), true);
  assert.strictEqual(isSkippedElement(el('DIV', { isContentEditable: true })), true);
  assert.strictEqual(isSkippedElement(el('DIV', {
    closest: function (sel) { return String(sel).includes('data-mypack-jian-to-fan') ? {} : null; }
  })), true);
});

test('acceptTextNode rejects text under skipped parents', () => {
  const code = { nodeType: 1, tagName: 'CODE', isContentEditable: false, closest: () => null };
  assert.strictEqual(acceptTextNode({ parentElement: code }), false);
  const p = {
    nodeType: 1, tagName: 'P', isContentEditable: false,
    closest: () => null
  };
  assert.strictEqual(acceptTextNode({ parentElement: p }), true);
  assert.strictEqual(acceptTextNode({ parentElement: null }), false);
});
