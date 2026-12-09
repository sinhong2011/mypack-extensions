// node --test extensions/x-thread-view/x-thread-view.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseDetail, renderText, statusIdOf, photoIndexFromHref, mediaIndexFromHref, mediaStemOf, isFileVideoUrl, isExtendLabel, mediaUrlOf, snapHeights, snapPoints, nearestSnap, shouldDismiss, rubberBand, dragOffset, stackPose, poseTransform, normalizePlacement, normalizeSnapPref, resolveDefaultSnap, DISMISS_MIN_PX, DISMISS_RATIO } = require('./x-thread-view.user.js');

let clock = Date.UTC(2026, 0, 1);
function tweet(id, handle, text, extra) {
  clock += 60000;
  return Object.assign({
    __typename: 'Tweet',
    rest_id: id,
    core: { user_results: { result: { core: { name: handle.toUpperCase(), screen_name: handle }, avatar: { image_url: 'https://pbs.twimg.com/a.jpg' }, is_blue_verified: handle === 'op' } } },
    legacy: Object.assign({ full_text: text, created_at: new Date(clock).toUTCString(), reply_count: 0, favorite_count: 3, retweet_count: 1, quote_count: 1,
      entities: { urls: [] } }, extra || {})
  });
}
const item = (t) => ({ itemType: 'TimelineTweet', tweet_results: { result: t } });
const reply = (id, handle, text, to, toHandle, extra) =>
  tweet(id, handle, text, Object.assign({ in_reply_to_status_id_str: to, in_reply_to_screen_name: toHandle }, extra || {}));

function detail() {
  const t1 = tweet('1', 'op', 'the root', { reply_count: 2 });
  const t2 = reply('2', 'alice', '@op first reply', '1', 'op', { display_text_range: [4, 15], reply_count: 1 });
  const t3 = reply('3', 'op', '@alice answer to alice', '2', 'alice', { display_text_range: [7, 22] });
  const t5 = reply('5', 'carol', 'carol <b>here</b> https://t.co/abc #香港', '1', 'op', {
    entities: { urls: [{ url: 'https://t.co/abc', expanded_url: 'https://example.com/x', display_url: 'example.com/x' }] }
  });
  return { data: { threaded_conversation_with_injections_v2: { instructions: [
    { type: 'TimelineAddEntries', entries: [
      { entryId: 'tweet-0', content: { itemContent: item(tweet('0', 'up', 'an ancestor')) } },
      { entryId: 'tweet-1', content: { itemContent: item(t1) } },
      { entryId: 'conversationthread-2', content: { items: [t2, t3].map((t) => ({ item: { itemContent: item(t) } })) } },
      { entryId: 'conversationthread-5', content: { items: [{ item: { itemContent: item(t5) } }] } },
      { entryId: 'conversationthread-6', content: { items: [{ item: { itemContent: item({ __typename: 'TweetTombstone' }) } }] } },
      { entryId: 'cursor-bottom-9', content: { itemContent: { value: 'CURSOR' } } }
    ] },
    { type: 'TimelineAddToModule', moduleItems: [{ item: { itemContent: item(reply('4', 'bob', 'more of carol', '5', 'carol')) } }] }
  ] } } };
}

test('parseDetail groups replies into threads, as X shows them', () => {
  const d = parseDetail(detail(), '1');
  assert.strictEqual(d.focal.id, '1');
  assert.deepStrictEqual(d.ancestors.map((t) => t.id), ['0']);
  assert.deepStrictEqual(d.threads.map((th) => th.map((t) => t.id)), [['2', '3'], ['5', '4']]);
  assert.strictEqual(d.cursor, 'CURSOR');
  const t3 = d.threads[0][1];
  assert.strictEqual(t3.replyTo, '2');
  assert.strictEqual(t3.replyToHandle, 'alice');
  assert.strictEqual(d.focal.verified, true);
  assert.strictEqual(d.focal.reposts, 2, 'reposts count quotes too, as X does');
});

test('a missing focal falls back to the last ancestor', () => {
  const d = parseDetail(detail(), 'gone');
  assert.strictEqual(d.focal.id, '1');
});

test('statusIdOf reads post links', () => {
  assert.strictEqual(statusIdOf('/alice/status/123'), '123');
  assert.strictEqual(statusIdOf('https://x.com/i/web/status/456?s=20'), '456');
  assert.strictEqual(statusIdOf('/alice/status/789/photo/1'), '789');
  assert.strictEqual(statusIdOf('/home'), '');
});

test('renderText escapes, trims the reply prefix and expands links', () => {
  const d = parseDetail(detail(), '1');
  assert.strictEqual(renderText(d.threads[0][0]), 'first reply');
  const html = renderText(d.threads[1][0]);
  assert.ok(html.includes('&lt;b&gt;here&lt;/b&gt;'), html);
  assert.ok(html.includes('<a href="https://example.com/x" target="_blank" rel="noopener">example.com/x</a>'), html);
  assert.ok(html.includes('<a href="/hashtag/%E9%A6%99%E6%B8%AF">#香港</a>'), html);
});

test('renderText links mentions and keeps emails and newlines', () => {
  const d = parseDetail({ data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'TimelineAddEntries',
    entries: [{ entryId: 'tweet-7', content: { itemContent: item(tweet('7', 'a', 'hi @bob, mail me@x.com\nbye')) } }] }] } } }, '7');
  const html = renderText(d.focal);
  assert.ok(html.includes('hi <a href="/bob">@bob</a>,'), html);
  assert.ok(html.includes('me@x.com'), html);
  assert.ok(html.includes('<br>bye'), html);
});

// X's 2026 shape: details/counts/*_entities beside a near-empty legacy,
// entry_id and content (not entryId and itemContent), __typename (not type).
test('parseDetail reads X 2026 answers', () => {
  const t = (id, handle, text, extra) => Object.assign({
    __typename: 'Tweet', rest_id: id,
    core: { user_results: { result: { core: { name: handle.toUpperCase(), screen_name: handle }, avatar: { image_url: 'https://pbs.twimg.com/a.jpg' }, verification: { is_blue_verified: handle === 'op' } } } },
    counts: { reply_count: 2, favorite_count: 5, retweet_count: 1, quote_count: 2 },
    details: { full_text: text, created_at_ms: 1795514501000, display_text_range: [0, text.length] },
    legacy: { conversation_id_str: '1', lang: 'en' },
    media_entities2: [], url_entities: [], views: { count: '42' }
  }, extra || {});
  const it = (tw) => ({ __typename: 'TimelineTweet', tweet_results: { rest_id: tw.rest_id, result: tw } });
  const j = { data: { threaded_conversation_with_injections_v2: { instructions: [
    { __typename: 'TimelineClearCache' },
    { __typename: 'TimelineAddEntries', entries: [
      { entry_id: 'tweet-1', content: { __typename: 'TimelineTimelineItem', content: it(t('1', 'op', 'root https://t.co/m', {
        details: { full_text: 'root https://t.co/m', created_at_ms: 1795514501000, display_text_range: [0, 4] },
        media_entities2: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/p.jpg', original_info: { width: 10, height: 20 } }]
      })) } },
      { entry_id: 'conversationthread-2', content: { __typename: 'TimelineTimelineModule', items: [
        { entry_id: 'conversationthread-2-tweet-2', item: { content: it(t('2', 'alice', '@op hi', { details: { full_text: '@op hi', created_at_ms: 1795514502000, display_text_range: [4, 6] },
          reply_to_results: { rest_id: '1' }, reply_to_user_results: { result: { core: { screen_name: 'op' } } },
          url_entities: [{ url: 'https://t.co/x', expanded_url: 'https://e.com', display_url: 'e.com' }] })) } },
        { entry_id: 'conversationthread-2-tweet-3', item: { content: it(t('3', 'op', 'yes')) } }
      ] } },
      { entry_id: 'cursor-bottom-9', content: { __typename: 'TimelineTimelineCursor', cursor_type: 'Bottom', value: 'NEXT' } }
    ] },
    { __typename: 'TimelineTerminateTimeline', direction: 'Top' }
  ] } } };
  const d = parseDetail(j, '1');
  assert.strictEqual(d.focal.id, '1');
  assert.strictEqual(d.focal.verified, true);
  assert.strictEqual(d.focal.reposts, 3);
  assert.strictEqual(d.focal.replies, 2);
  assert.strictEqual(d.focal.views, 42);
  assert.strictEqual(d.focal.created.getTime(), 1795514501000);
  assert.strictEqual(d.focal.media.length, 1);
  assert.strictEqual(renderText(d.focal), 'root');
  assert.deepStrictEqual(d.threads.map((th) => th.map((x) => x.id)), [['2', '3']]);
  const r = d.threads[0][0];
  assert.strictEqual(r.replyTo, '1');
  assert.strictEqual(r.replyToHandle, 'op');
  assert.strictEqual(r.urls[0].url, 'https://e.com');
  assert.strictEqual(renderText(r), 'hi');
  assert.strictEqual(d.cursor, 'NEXT');
});

test('renderText shows X\'s entities as characters, escaped once', () => {
  const d = parseDetail({ data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'TimelineAddEntries',
    entries: [{ entryId: 'tweet-8', content: { itemContent: item(tweet('8', 'a', 'chips &amp; cars &lt;3')) } }] }] } } }, '8');
  assert.strictEqual(renderText(d.focal), 'chips &amp; cars &lt;3');
});

test('snapHeights is half, 75%, and nearly full (minus 6rem)', () => {
  assert.deepStrictEqual(snapHeights(800, 16), [400, 600, 704]);
  assert.deepStrictEqual(snapHeights(100, 16), [96, 120]);
});

test('nearestSnap picks the closest height', () => {
  assert.strictEqual(nearestSnap(390, [400, 704]), 400);
  assert.strictEqual(nearestSnap(600, [400, 704]), 704);
  assert.strictEqual(nearestSnap(580, [400, 704]), 704);
});

test('shouldDismiss needs a clear downward pull', () => {
  assert.strictEqual(shouldDismiss(0, 400), false);
  assert.strictEqual(shouldDismiss(-20, 400), false);
  assert.strictEqual(shouldDismiss(50, 400), false);
  assert.strictEqual(shouldDismiss(DISMISS_MIN_PX, 200), true);
  assert.ok(shouldDismiss(Math.ceil(400 * DISMISS_RATIO), 400));
});

test('rubberBand and dragOffset feel springy past the top edge', () => {
  assert.strictEqual(rubberBand(0), 0);
  assert.ok(rubberBand(100, 240) < 100);
  assert.ok(rubberBand(100, 240) > 50);
  assert.strictEqual(dragOffset(40), 40);
  assert.ok(dragOffset(-80) < 0);
  assert.ok(Math.abs(dragOffset(-80)) < 80);
});

test('stackPose steps a drawer behind back: 5% smaller, lifted so its top peeks 22px', () => {
  const front = stackPose(0, 800, 800, 0);
  assert.deepStrictEqual(front, { depth: 0, scale: 1, lift: 0, content: 1 });
  const back = stackPose(1, 800, 800, 0);
  assert.strictEqual(back.scale, 0.95);
  // scale about the bottom drops the top by 40px; lift 40 + 22 peek
  assert.ok(Math.abs(back.lift - 62) < 0.001);
  assert.strictEqual(back.content, 0);
  assert.strictEqual(stackPose(2, 800, 800, 0).scale, 0.9);
  assert.strictEqual(stackPose(9, 800, 800, 0).scale, 0.84);
});

test('stackPose brings the stack forward with a swipe, and lifts a shorter drawer above the front one', () => {
  const half = stackPose(1, 800, 800, 0.5);
  assert.strictEqual(half.depth, 0.5);
  assert.strictEqual(half.scale, 0.975);
  assert.strictEqual(half.content, 0.5);
  assert.strictEqual(stackPose(1, 800, 800, 1).scale, 1);
  // back drawer is half height (400), front is full (800): lift covers the 400px gap + peek
  const shorter = stackPose(1, 400, 800, 0);
  assert.ok(Math.abs(shorter.lift - (20 + 22 + 400)) < 0.001);
});

test('poseTransform writes translate then scale, and adds a drag offset', () => {
  assert.strictEqual(poseTransform(null, 0), 'translate3d(0,0px,0) scale(1)');
  assert.strictEqual(poseTransform(null, 120), 'translate3d(0,120px,0) scale(1)');
  assert.strictEqual(poseTransform(stackPose(1, 800, 800, 0), 0), 'translate3d(0,-62px,0) scale(0.95)');
});

test('normalizePlacement accepts bottom/left/right only', () => {
  assert.strictEqual(normalizePlacement('bottom'), 'bottom');
  assert.strictEqual(normalizePlacement('LEFT'), 'left');
  assert.strictEqual(normalizePlacement('right'), 'right');
  assert.strictEqual(normalizePlacement('nope'), 'right');
  assert.strictEqual(normalizePlacement(''), 'right');
});

test('poseTransform on x axis uses sign for left vs right outward', () => {
  assert.strictEqual(poseTransform(null, 40, 'x', 1), 'translate3d(40px,0,0) scale(1)');
  assert.strictEqual(poseTransform(null, 40, 'x', -1), 'translate3d(-40px,0,0) scale(1)');
  assert.strictEqual(poseTransform(null, 40, 'y'), 'translate3d(0,40px,0) scale(1)');
});

test('resolveDefaultSnap defaults to full, and keeps 75% as a choice', () => {
  const p = snapPoints(800, 16, 'y');
  assert.strictEqual(p.half, 400);
  assert.strictEqual(p.threeQuarters, 600);
  assert.strictEqual(p.full, 704);
  assert.strictEqual(normalizeSnapPref(''), 'full');
  assert.strictEqual(normalizeSnapPref('three-quarters'), 'three-quarters');
  assert.strictEqual(resolveDefaultSnap(undefined, p), 704);
  assert.strictEqual(resolveDefaultSnap('three-quarters', p), 600);
  assert.strictEqual(resolveDefaultSnap('half', p), 400);
});

test('side snap widths stay a floating panel with room on the opposite edge', () => {
  const side = snapPoints(1600, 16, 'x');
  assert.strictEqual(side.half, 400);
  assert.strictEqual(side.threeQuarters, 520);
  assert.strictEqual(side.full, 640);
  assert.ok(1600 - side.full > 16 * 2);
});

test('photoIndexFromHref is 1-based from /photo/N', () => {
  assert.equal(photoIndexFromHref('/user/status/1/photo/1'), 0);
  assert.equal(photoIndexFromHref('https://x.com/a/status/9/photo/3'), 2);
  assert.equal(photoIndexFromHref('/status/1'), 0);
});

test('mediaUrlOf strips pbs name= size', () => {
  assert.equal(mediaUrlOf('https://pbs.twimg.com/media/ABC?format=jpg&name=small'), 'https://pbs.twimg.com/media/ABC?format=jpg');
  assert.equal(mediaUrlOf('https://pbs.twimg.com/media/ABC.jpg'), 'https://pbs.twimg.com/media/ABC.jpg');
  assert.equal(mediaUrlOf(''), '');
});

test('mediaIndexFromHref reads /photo/N and /video/N, or -1', () => {
  assert.equal(mediaIndexFromHref('/user/status/1/photo/1'), 0);
  assert.equal(mediaIndexFromHref('/user/status/1/video/2'), 1);
  assert.equal(mediaIndexFromHref('https://x.com/a/status/9/video/2'), 1);
  assert.equal(mediaIndexFromHref('/status/1'), -1);
  assert.equal(photoIndexFromHref('/user/status/1/video/2'), 1);
});

test('mediaStemOf matches a video poster to the post media id', () => {
  assert.equal(mediaStemOf('https://pbs.twimg.com/amplify_video_thumb/123/img/abc.jpg?name=small'), '123');
  assert.equal(mediaStemOf('https://pbs.twimg.com/ext_tw_video_thumb/456/pu/img/x.jpg'), '456');
  assert.equal(mediaStemOf('https://pbs.twimg.com/media/XYZ?format=jpg'), 'XYZ');
  assert.equal(mediaStemOf('blob:https://x.com/1'), '');
});

test('isFileVideoUrl rejects blob streams', () => {
  assert.equal(isFileVideoUrl('https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/a.mp4'), true);
  assert.equal(isFileVideoUrl('blob:https://x.com/abc'), false);
  assert.equal(isFileVideoUrl(''), false);
});

const { storedTranslation, langKey, translationOffered, parseGrokTranslation, renderTranslation, normTweet } = require('./x-thread-view.user.js');

test('langKey folds tags; Chinese keeps its script', () => {
  assert.equal(langKey('en-GB'), 'en');
  assert.equal(langKey('ja'), 'ja');
  assert.equal(langKey('zh-HK'), 'zh-hant');
  assert.equal(langKey('zh-TW'), 'zh-hant');
  assert.equal(langKey('zh-CN'), 'zh-hans');
  assert.equal(langKey('zh'), 'zh');
  assert.equal(langKey('und'), '');
});

test('translationOffered: stored translation, or a different post language', () => {
  assert.equal(translationOffered({ id: '1', text: 'hello', lang: 'en' }, 'zh-HK'), true);
  assert.equal(translationOffered({ id: '1', text: 'hello', lang: 'en' }, 'en-US'), false);
  assert.equal(translationOffered({ id: '1', text: '你好', lang: 'zh' }, 'zh-HK'), false);
  assert.equal(translationOffered({ id: '1', text: '你好', lang: 'zh-CN' }, 'zh-HK'), true);
  assert.equal(translationOffered({ id: '1', text: 'hello', lang: '' }, 'zh-HK'), false);
  assert.equal(translationOffered({ id: '1', text: 'hello', lang: 'en', tr: { text: '你好' } }, 'en'), true);
});

test('normTweet keeps lang and a stored Grok translation from TweetDetail', () => {
  const t = normTweet({
    __typename: 'Tweet', rest_id: '9',
    legacy: { full_text: 'hello', lang: 'en' },
    grok_translated_post_with_availability: { is_available: true, data: { translation: '你好', localized_source_language: '英文', source_language: 'en' } }
  });
  assert.equal(t.lang, 'en');
  assert.equal(t.tr.text, '你好');
  assert.equal(t.tr.sourceName, '英文');
  assert.equal(storedTranslation({ grok_translated_post_with_availability: { is_available: false, data: { translation: 'x' } } }), null);
});

test('parseGrokTranslation joins the streamed POST lines', () => {
  const raw = [
    JSON.stringify({ result: { content_type: 'POST', text: '你好，' } }),
    JSON.stringify({ result: { content_type: 'POLL', index: 0, text: 'ignored' } }),
    JSON.stringify({ result: { content_type: 'POST', text: '世界', entities: { urls: [] } } })
  ].join('\n');
  assert.equal(parseGrokTranslation(raw).text, '你好，世界');
  assert.equal(parseGrokTranslation('{"error":{"message":"nope"}}').error, 'nope');
});

test('renderTranslation escapes and links mentions, hashtags and urls', () => {
  const html = renderTranslation('see <b> @bob #香港 https://example.com/a', null);
  assert.ok(html.includes('&lt;b&gt;'), html);
  assert.ok(html.includes('<a href="/bob">@bob</a>'), html);
  assert.ok(html.includes('<a href="/hashtag/%E9%A6%99%E6%B8%AF">#香港</a>'), html);
  assert.ok(html.includes('<a href="https://example.com/a" target="_blank" rel="noopener">https://example.com/a</a>'), html);
});

test('isExtendLabel matches X extend / full screen controls, not play or pause', () => {
  for (const l of ['Full screen', 'Fullscreen', 'Enter full screen', 'Extend', 'Expand', '全螢幕', '全屏', '全畫面']) {
    assert.equal(isExtendLabel(l), true, l);
  }
  for (const l of ['Pause', 'Play', 'Mute', 'Video Settings', 'Picture-in-Picture', 'Exit full screen', '', null]) {
    assert.equal(isExtendLabel(l), false, String(l));
  }
});
