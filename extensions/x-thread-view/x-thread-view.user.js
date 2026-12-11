// ==UserScript==
// @name         X Thread View
// @namespace    https://mypack.dev/userscripts
// @version      0.12.47
// @description  Open posts and nested replies in inset drawers (bottom/left/right), with snap, swipe dismiss, glass, in X's look.
// @match        https://x.com/*
// @match        https://twitter.com/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @resource     mypack-options options.json
// ==/UserScript==

/*
 * On a post's page, X opens a reply by leaving the page: the route changes
 * and you lose your place in the conversation. Here a reply opens in a
 * panel over the page instead, in X's own look, the way Hong Kong forums
 * open a post's replies:
 *
 *  - A post's 💬 N count shows its replies: they open in a bottom drawer, and the
 *    page, its route and scroll stay. (With no replies it does what X
 *    does.) Writing a reply moves to a ↩ in the post's header.
 *  - On a post's page a click on a reply opens it the same way.
 *  - In a drawer, each post's 💬 N opens its replies in a new drawer on top;
 *    the ones below stay, stepped back, so you see how deep you are, and
 *    closing the top one shows the one below as you left it.
 *  - "Go to reply" closes the panels and shows that reply where it is on
 *    the page, highlighted.
 *  - A "Replies" bar and an end mark say where the replies start and end.
 *  - Photos (timeline or in a drawer) open in the soft glass viewer over
 *    the page (rounded image, frosted controls). Esc closes the top layer;
 *    ⌘/Ctrl-click keeps X's own photo page.
 *
 * Data: X loads a post with the GraphQL call "TweetDetail". The script
 * keeps the page's own request (its headers, signature included) and asks
 * again with another post's id, with the page's sign-in. It never changes
 * the page's route. Nothing leaves X (x.com, api.x.com).
 *
 * Works in MyPack apps and in Violentmonkey / Tampermonkey / ScriptCat.
 */
(function () {
  'use strict';

  // ---- parsing (pure; exported for tests under node) -----------------------

  function unwrap(r) {
    if (!r) return null;
    if (r.__typename === 'TweetWithVisibilityResults' && r.tweet) r = r.tweet;
    if (!r.rest_id || !(r.legacy || r.details)) return null; // tombstone, unavailable
    return r;
  }

  function bestVideo(m) {
    var vs = (m.video_info && m.video_info.variants) || [];
    var best = null;
    vs.forEach(function (v) {
      if (v.content_type === 'video/mp4' && (!best || (v.bitrate || 0) > (best.bitrate || 0))) best = v;
    });
    if (best) return best.url;
    // X's 2026 shape lists playlists (HLS, which WebKit plays, or mp4).
    var pl = m.ext_playlists || [], hls = '';
    for (var i = 0; i < pl.length; i++) {
      var u = (pl[i] && (pl[i].url || pl[i].playlist_url)) || '';
      if (/\.mp4(\?|$)/.test(u)) return u;
      if (!hls && u) hls = u;
    }
    return hls;
  }

  function normTweet(raw, depth) {
    var r = unwrap(raw);
    if (!r) return null;
    // X has two shapes: "legacy" holds everything (until 2026), or
    // "details" (text, time), "counts" and *_entities beside it (2026).
    var L = r.legacy || {}, D = r.details || {}, C = r.counts || {};
    var u = (r.core && r.core.user_results && r.core.user_results.result) || {};
    var ul = u.legacy || {}, uc = u.core || {};
    var note = r.note_tweet && r.note_tweet.note_tweet_results && r.note_tweet.note_tweet_results.result;
    var ents = (note && note.entity_set) || L.entities || {};
    var urls = (note && note.entity_set && note.entity_set.urls) || r.url_entities || ents.urls || [];
    var rawMedia = (r.media_entities2 && r.media_entities2.length && r.media_entities2) ||
      (L.extended_entities && L.extended_entities.media) || (L.entities && L.entities.media) || [];
    var media = rawMedia.filter(function (m) { return m && m.media_url_https; }).map(function (m) {
      return { type: m.type, url: m.media_url_https, video: m.type === 'photo' ? '' : bestVideo(m), tco: m.url || '',
        w: (m.original_info && m.original_info.width) || 0, h: (m.original_info && m.original_info.height) || 0 };
    });
    function count(k) { return (C[k] != null ? C[k] : L[k]) || 0; }
    var created = D.created_at_ms ? new Date(+D.created_at_ms) : L.created_at ? new Date(L.created_at) : null;
    var rtu = r.reply_to_user_results && r.reply_to_user_results.result;
    var quoted = r.quoted_status_result || r.quoted_tweet_results || r.quoted_post_results;
    var t = {
      id: r.rest_id,
      name: uc.name || ul.name || '',
      handle: uc.screen_name || ul.screen_name || '',
      avatar: (u.avatar && u.avatar.image_url) || ul.profile_image_url_https || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.is_blue_verified)),
      text: note ? note.text : D.full_text || L.full_text || '',
      range: note ? null : D.display_text_range || L.display_text_range || null,
      urls: urls.map(function (x) { return { tco: x.url, url: x.expanded_url, shown: x.display_url }; }),
      created: created,
      replies: count('reply_count'),
      likes: count('favorite_count'),
      reposts: count('retweet_count') + count('quote_count'),
      views: r.views && r.views.count ? +r.views.count : 0,
      media: media,
      replyTo: L.in_reply_to_status_id_str || (r.reply_to_results && r.reply_to_results.rest_id) || '',
      replyToHandle: L.in_reply_to_screen_name || (rtu && rtu.core && rtu.core.screen_name) || (rtu && rtu.legacy && rtu.legacy.screen_name) || '',
      quoted: null,
      lang: L.lang || D.lang || '',
      tr: storedTranslation(r)
    };
    if ((depth || 0) < 1 && quoted && quoted.result) t.quoted = normTweet(quoted.result, 1);
    return t;
  }

  function itemTweet(itemContent) {
    if (!itemContent || (itemContent.itemType || itemContent.__typename) !== 'TimelineTweet') return null;
    return normTweet(itemContent.tweet_results && itemContent.tweet_results.result);
  }

  // parseDetail reads a TweetDetail answer: { focal, ancestors[],
  // threads[][], cursor }. Each thread is a reply and the posts that
  // continue it, as X groups them (drawn joined by a line).
  function parseDetail(json, focalId) {
    var out = { focal: null, ancestors: [], threads: [], cursor: '' };
    var conv = json && json.data && (json.data.threaded_conversation_with_injections_v2 || json.data.threaded_conversation_with_injections);
    var ins = (conv && conv.instructions) || [];
    var seenFocal = false;
    // An item's content is "itemContent" (until 2026) or "content".
    function inner(x) { return x && (x.itemContent || x.content); }
    function cursorOf(c) { return (c && (c.value || (inner(c) && inner(c).value))) || ''; }
    ins.forEach(function (i) {
      var type = i.type || i.__typename;
      if (type === 'TimelineAddToModule') {
        var last = out.threads[out.threads.length - 1];
        (i.moduleItems || i.module_items || []).forEach(function (it) {
          var tw = itemTweet(inner(it.item));
          if (tw && last) last.push(tw);
        });
        return;
      }
      if (type !== 'TimelineAddEntries') return;
      (i.entries || []).forEach(function (e) {
        var id = e.entryId || e.entry_id || '', c = e.content || {};
        if (id.indexOf('tweet-') === 0) {
          var tw = itemTweet(inner(c));
          if (!tw) return;
          if (tw.id === focalId) { out.focal = tw; seenFocal = true; }
          else if (!seenFocal) out.ancestors.push(tw);
          else out.threads.push([tw]);
        } else if (id.indexOf('conversationthread-') === 0) {
          var th = [];
          (c.items || []).forEach(function (it) {
            var tw = itemTweet(inner(it.item));
            if (tw) th.push(tw);
          });
          if (th.length) out.threads.push(th);
        } else if (id.indexOf('cursor-bottom-') === 0) {
          out.cursor = cursorOf(c);
        }
      });
    });
    if (!out.focal && out.ancestors.length) out.focal = out.ancestors.pop();
    return out;
  }

  function unent(s) {
    return String(s).replace(/&(amp|lt|gt|quot|#39);/g, function (m, n) {
      return { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[n];
    });
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // renderText returns safe HTML: the display range only (no leading
  // @mentions of a reply, no trailing media link), t.co links expanded,
  // @mentions, #hashtags and links clickable.
  function renderText(t) {
    var cps = Array.from(t.text || '');
    if (t.range && t.range.length === 2) cps = cps.slice(t.range[0], t.range[1]);
    // X sends &, < and > as entities: shown as themselves, escaped once below.
    var text = unent(cps.join(''));
    t.media.forEach(function (m) { if (m.tco) text = text.split(m.tco).join(''); });
    var links = {};
    t.urls.forEach(function (u) { if (u.tco) links[u.tco] = u; });
    var html = '';
    var re = /(https:\/\/t\.co\/\w+)|(^|[^\w])@(\w{1,15})|(^|[^\w&])#([\p{L}\p{N}_]+)/gu;
    var last = 0, m;
    while ((m = re.exec(text))) {
      html += esc(text.slice(last, m.index));
      if (m[1]) {
        var u = links[m[1]];
        html += u ? '<a href="' + esc(u.url) + '" target="_blank" rel="noopener">' + esc(u.shown || u.url) + '</a>' : esc(m[1]);
      } else if (m[3]) {
        html += esc(m[2]) + '<a href="/' + esc(m[3]) + '">@' + esc(m[3]) + '</a>';
      } else {
        html += esc(m[4]) + '<a href="/hashtag/' + encodeURIComponent(m[5]) + '">#' + esc(m[5]) + '</a>';
      }
      last = re.lastIndex;
    }
    html += esc(text.slice(last));
    return html.trim().replace(/\n/g, '<br>');
  }

  // statusIdOf reads the post id of an X status address ("" if none).
  function statusIdOf(href) {
    var m = /\/status\/(\d+)/.exec(String(href || ''));
    return m ? m[1] : '';
  }
  // photoIndexFromHref: X's /status/<id>/photo/N and /video/N links are
  // 1-based positions among all media of the post (photos and videos).
  function photoIndexFromHref(href) {
    var m = /\/(?:photo|video)\/(\d+)(?:[/?#]|$)/.exec(String(href || ''));
    return m ? Math.max(0, parseInt(m[1], 10) - 1) : 0;
  }
  // mediaIndexFromHref is the same position, or -1 when the link has none.
  function mediaIndexFromHref(href) {
    var m = /\/(?:photo|video)\/(\d+)(?:[/?#]|$)/.exec(String(href || ''));
    return m ? Math.max(0, parseInt(m[1], 10) - 1) : -1;
  }
  // mediaStemOf is the media id in a pbs.twimg.com photo or video-thumb URL,
  // to match an on-page thumbnail to the post's media list.
  function mediaStemOf(url) {
    var m = /pbs\.twimg\.com\/(?:media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\/([^/?#]+)/.exec(String(url || ''));
    return m ? m[1] : '';
  }
  // isFileVideoUrl: X streams timeline video through MSE, so the <video> src
  // is a blob: URL that another <video> cannot play. Only an http(s) file
  // (mp4, or HLS which WebKit plays) is usable in the viewer.
  function isFileVideoUrl(url) {
    return /^https?:\/\//i.test(String(url || ''));
  }

  // isExtendLabel: the label of X's expand / full screen button on its video
  // player ("extend"). Only that control opens the viewer for a video.
  function isExtendLabel(label) {
    var s = String(label || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!s) return false;
    if (/\bexit\b/.test(s)) return false;
    if (/(^|[^a-z])(extend|expand|fullscreen|full screen|full-screen)([^a-z]|$)/.test(s)) return true;
    return /全螢幕|全屏|全畫面|全画面|拡大|전체 ?화면/.test(s);
  }

  // mediaUrlOf strips a pbs name= size so openViewer can ask for large.
  function mediaUrlOf(url) {
    var u = String(url || '');
    if (!u) return '';
    return u.replace(/([?&])name=[^&]*/g, '$1').replace(/[?&]$/, '').replace(/\?&/, '?');
  }



  // Drawer math (pure; snap / dismiss / rubber-band).
  // Bottom drawer snaps: half, about 75%, and nearly full (viewport minus 6rem).
  // Side drawer snaps are widths, capped so the floating card keeps a gap on
  // the opposite edge (never a full-bleed side sheet).
  var DRAWER_FULL_INSET_REM = 6;
  var DISMISS_MIN_PX = 96;
  var DISMISS_RATIO = 0.28;
  var SIDE_HALF_MAX = 400;
  var SIDE_THREE_MAX = 520;
  var SIDE_FULL_MAX = 640;

  function uniqueSorted(list) {
    var sorted = list.slice().sort(function (a, b) { return a - b; });
    var out = [];
    for (var i = 0; i < sorted.length; i++) {
      if (!out.length || out[out.length - 1] !== sorted[i]) out.push(sorted[i]);
    }
    return out;
  }

  function clampSnap(value, full) {
    value = Math.max(96, value);
    if (value > full) value = full;
    return value;
  }

  function snapPoints(viewport, remPx, axis) {
    remPx = remPx || 16;
    var full = Math.max(120, Math.round(viewport - DRAWER_FULL_INSET_REM * remPx));
    var half = Math.round(viewport * 0.5);
    var three = Math.round(viewport * 0.75);
    if (axis === 'x') {
      half = Math.min(half, SIDE_HALF_MAX);
      three = Math.min(three, SIDE_THREE_MAX);
      full = Math.min(full, SIDE_FULL_MAX);
    }
    half = clampSnap(half, full);
    three = clampSnap(three, full);
    if (three < half) three = half;
    return {
      half: half,
      threeQuarters: three,
      full: full,
      list: uniqueSorted([half, three, full])
    };
  }

  function snapHeights(vh, remPx, axis) {
    return snapPoints(vh, remPx, axis).list;
  }

  function normalizeSnapPref(prefer) {
    var p = String(prefer == null ? '' : prefer).toLowerCase().replace(/_/g, '-');
    if (p === 'half') return 'half';
    if (p === 'three-quarters' || p === 'threequarters' || p === '75' || p === '0.75') return 'three-quarters';
    if (p === 'full' || p === 'nearly-full') return 'full';
    return 'full';
  }

  function resolveDefaultSnap(prefer, points) {
    var p = normalizeSnapPref(prefer);
    if (p === 'half') return points.half;
    if (p === 'three-quarters') return points.threeQuarters;
    return points.full;
  }

  function nearestSnap(height, snaps) {
    if (!snaps || !snaps.length) return height;
    var best = snaps[0], d = Math.abs(height - best);
    for (var i = 1; i < snaps.length; i++) {
      var di = Math.abs(height - snaps[i]);
      if (di < d) { d = di; best = snaps[i]; }
    }
    return best;
  }

  // shouldDismiss: a downward drag past a floor closes that level.
  function shouldDismiss(dy, height) {
    if (!(dy > 0) || !(height > 0)) return false;
    return dy >= Math.max(DISMISS_MIN_PX, height * DISMISS_RATIO);
  }

  // rubberBand: travel past an edge shrinks, so the sheet feels springy.
  function rubberBand(overshoot, dim) {
    if (!(overshoot > 0)) return 0;
    dim = dim || 240;
    return overshoot * dim / (dim + overshoot);
  }

  // dragOffset maps a raw finger delta to a sheet translateY: free
  // downward, rubber-banded upward (past the expanded edge).
  function dragOffset(dy) {
    if (dy >= 0) return dy;
    return -rubberBand(-dy, 180);
  }

  // Nested stack (pure), as shadcn's nested drawers: each drawer in front
  // scales the ones behind down by 5% about their bottom edge and lifts
  // them by 1rem, so a strip of each rounded top shows above the front one.
  // progress (0..1) is how far the front drawer has been swiped down: the
  // stack behind comes forward with it.
  var STACK_STEP = 0.05;
  var STACK_PEEK = 22;
  var STACK_MIN_SCALE = 0.84;

  function stackPose(depth, height, frontHeight, progress) {
    var d = Math.max(0, (depth || 0) - Math.max(0, Math.min(1, progress || 0)));
    if (d <= 0.001) return { depth: 0, scale: 1, lift: 0, content: 1 };
    var scale = Math.max(STACK_MIN_SCALE, 1 - d * STACK_STEP);
    var h = height || 0;
    var front = frontHeight == null ? h : frontHeight;
    var shorter = Math.max(0, front - h);
    var lift = (1 - scale) * h + d * STACK_PEEK + shorter * Math.min(1, d);
    return { depth: d, scale: scale, lift: lift, content: Math.max(0, 1 - d) };
  }

  // axis: 'y' (bottom) or 'x' with sign +1 (right) or -1 (left).
  function poseTransform(pose, drag, axis, sign) {
    var off = Math.round((-(pose ? pose.lift : 0) + (drag || 0)) * 10) / 10;
    var sc = Math.round((pose ? pose.scale : 1) * 10000) / 10000;
    if (axis === 'x') {
      var s = sign == null ? 1 : sign;
      return 'translate3d(' + (off * s) + 'px,0,0) scale(' + sc + ')';
    }
    return 'translate3d(0,' + off + 'px,0) scale(' + sc + ')';
  }

  function normalizePlacement(v) {
    v = String(v || 'right').toLowerCase();
    if (v === 'left' || v === 'right' || v === 'bottom') return v;
    return 'right';
  }

  function readOpt(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        var v = GM_getValue(key, fallback);
        return v == null ? fallback : v;
      }
    } catch (e) {}
    return fallback;
  }

  function readBoolOpt(key, fallback) {
    var v = readOpt(key, fallback);
    if (v === false || v === 'false' || v === 0 || v === '0') return false;
    if (v === true || v === 'true' || v === 1 || v === '1') return true;
    return !!fallback;
  }

  // ---- X's post translation ---------------------------------------------------

  // storedTranslation: X (2026) can send its Grok translation of a post
  // inside TweetDetail, as grok_translated_post_with_availability:
  // { is_available, data: { translation, source_language,
  // localized_source_language, entities } }. Null when there is none.
  function storedTranslation(r) {
    var g = r && r.grok_translated_post_with_availability;
    var d = g && g.is_available !== false && g.data;
    if (!d || typeof d.translation !== 'string' || !d.translation.trim()) return null;
    return { text: d.translation, source: d.source_language || '', sourceName: d.localized_source_language || '', entities: d.entities || null };
  }

  // langKey folds a language tag to the language X compares: "en-GB" is
  // "en"; Chinese keeps its script ("zh-HK"/"zh-TW" are zh-Hant, "zh-CN" is
  // zh-Hans); "und", "zxx" and "qme" (media only) are no language.
  function langKey(code) {
    var l = String(code || '').toLowerCase().replace(/_/g, '-');
    if (!l || /^(und|zxx|qme|qam|art|mis)$/.test(l)) return '';
    if (/^zh\b/.test(l)) {
      if (/-(hant|tw|hk|mo)\b/.test(l)) return 'zh-hant';
      if (/-(hans|cn|sg|my)\b/.test(l)) return 'zh-hans';
      return 'zh';
    }
    if (l === 'in') return 'id';
    if (l === 'iw') return 'he';
    return l.split('-')[0];
  }

  // translationOffered: show X's "Show translation" when X already sent a
  // translation, or when the post's language differs from the page's.
  // A bare "zh" does not say Simplified or Traditional, so it counts as
  // the same language as either.
  function translationOffered(t, uiLang) {
    if (!t || !t.id) return false;
    if (t.tr) return true;
    var post = langKey(t.lang), ui = langKey(uiLang);
    if (!post || !ui) return false;
    if (post === ui) return false;
    if ((post === 'zh' && ui.indexOf('zh') === 0) || (ui === 'zh' && post.indexOf('zh') === 0)) return false;
    return !!(t.text || '').trim();
  }

  // parseGrokTranslation reads the answer of X's Grok translation call
  // (POST /2/grok/translation.json): lines of JSON, each { result: {
  // content_type: "POST", text, entities } } or { error }. The text parts
  // join in order.
  function parseGrokTranslation(raw) {
    var text = '', entities = null, error = '';
    String(raw || '').split('\n').forEach(function (line) {
      line = line.trim();
      if (!line) return;
      var o;
      try { o = JSON.parse(line); } catch (e) { return; }
      if (!o || typeof o !== 'object') return;
      if (o.error) { error = (o.error && o.error.message) || 'error'; return; }
      var res = o.result && typeof o.result === 'object' ? o.result : o;
      if (res.content_type && res.content_type !== 'POST') return;
      if (typeof res.text === 'string') text += res.text;
      else if (typeof res.translated_text === 'string') text += res.translated_text;
      if (res.entities && typeof res.entities === 'object') entities = mergeTrEntities(entities, res.entities);
      if (typeof res.localized_source_language === 'string' && res.localized_source_language) entities = entities || {};
    });
    return { text: text.trim(), entities: entities, error: text.trim() ? '' : error };
  }
  function mergeTrEntities(a, b) {
    if (!a) return b;
    var out = {};
    ['hashtags', 'symbols', 'urls', 'user_mentions'].forEach(function (k) {
      out[k] = [].concat(a[k] || [], b[k] || []);
    });
    return out;
  }

  // renderTranslation: the translated text as safe HTML, its links,
  // @mentions and #hashtags clickable where X gives their places
  // (code-point indices), else by the same patterns as renderText.
  function renderTranslation(text, entities) {
    text = unent(String(text || ''));
    var cps = Array.from(text);
    var spans = [];
    function add(list, make) {
      (list || []).forEach(function (x) {
        var ix = x && x.indices;
        if (!ix || ix.length !== 2 || !(ix[1] > ix[0]) || ix[0] < 0 || ix[1] > cps.length) return;
        var html = make(cps.slice(ix[0], ix[1]).join(''), x);
        if (html) spans.push({ a: ix[0], b: ix[1], html: html });
      });
    }
    if (entities) {
      add(entities.urls, function (shown, x) {
        var href = x.expanded_url || x.url || '';
        if (!/^https?:\/\//i.test(href)) return '';
        return '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(x.display_url || shown) + '</a>';
      });
      add(entities.user_mentions, function (shown, x) {
        var h = x.screen_name || shown.replace(/^@/, '');
        return '<a href="/' + esc(h) + '">' + esc(shown) + '</a>';
      });
      add(entities.hashtags, function (shown) {
        return '<a href="/hashtag/' + encodeURIComponent(shown.replace(/^#/, '')) + '">' + esc(shown) + '</a>';
      });
    }
    spans.sort(function (p, q) { return p.a - q.a; });
    var html = '', at = 0;
    spans.forEach(function (sp) {
      if (sp.a < at) return;
      html += plainLinks(cps.slice(at, sp.a).join(''));
      html += sp.html;
      at = sp.b;
    });
    html += plainLinks(cps.slice(at).join(''));
    return html.trim().replace(/\n/g, '<br>');
  }
  function plainLinks(text) {
    var html = '';
    var re = /(https?:\/\/[^\s<>"']+)|(^|[^\w])@(\w{1,15})|(^|[^\w&])#([\p{L}\p{N}_]+)/gu;
    var last = 0, m;
    while ((m = re.exec(text))) {
      html += esc(text.slice(last, m.index));
      if (m[1]) html += '<a href="' + esc(m[1]) + '" target="_blank" rel="noopener">' + esc(m[1]) + '</a>';
      else if (m[3]) html += esc(m[2]) + '<a href="/' + esc(m[3]) + '">@' + esc(m[3]) + '</a>';
      else html += esc(m[4]) + '<a href="/hashtag/' + encodeURIComponent(m[5]) + '">#' + esc(m[5]) + '</a>';
      last = re.lastIndex;
    }
    html += esc(text.slice(last));
    return html;
  }

  if (typeof document === 'undefined') {
    if (typeof module === 'object' && module.exports) {
      module.exports = {
        parseDetail: parseDetail, renderText: renderText, normTweet: normTweet, statusIdOf: statusIdOf, photoIndexFromHref: photoIndexFromHref, mediaUrlOf: mediaUrlOf,
        mediaIndexFromHref: mediaIndexFromHref, mediaStemOf: mediaStemOf, isFileVideoUrl: isFileVideoUrl,
        isExtendLabel: isExtendLabel,
        snapHeights: snapHeights, snapPoints: snapPoints, nearestSnap: nearestSnap, shouldDismiss: shouldDismiss,
        rubberBand: rubberBand, dragOffset: dragOffset,
        stackPose: stackPose, poseTransform: poseTransform, normalizePlacement: normalizePlacement,
        normalizeSnapPref: normalizeSnapPref, resolveDefaultSnap: resolveDefaultSnap,
        DRAWER_FULL_INSET_REM: DRAWER_FULL_INSET_REM, DISMISS_MIN_PX: DISMISS_MIN_PX, DISMISS_RATIO: DISMISS_RATIO
        , storedTranslation: storedTranslation, langKey: langKey, translationOffered: translationOffered,
        parseGrokTranslation: parseGrokTranslation, renderTranslation: renderTranslation
      };
    }
    return;
  }

  // ---- words (X's own wording, in the page's language) -----------------------

  var zh = /^zh/i.test(document.documentElement.lang || navigator.language || '');
  var W_ = zh ? {
    post: '貼文', close: '關閉', open: '開啟貼文', showReplies: function (n) { return '顯示 ' + n + ' 則回覆'; },
    replies: function (n) { return n + ' 則回覆'; }, more: '顯示更多回覆', none: '還沒有回覆', end: '已顯示所有回覆',
    replyingTo: '回覆給', failed: '無法載入這篇貼文。', openInstead: '改為開啟貼文', views: '次查看',
    goTo: '前往回覆', repliesHead: '回覆', photo: '相片', reply: '回覆', showRepliesOf: function (n) { return n + ' 則回覆，按此查看'; },
    showParent: '顯示上文', hideParent: '收起上文',
    showAd: '顯示廣告', hideAd: '收起廣告',
    closeAll: '關閉全部',
    showTranslation: '顯示翻譯', showOriginal: '顯示原文', translating: '正在翻譯',
    translatedFrom: function (l) { return '翻譯自' + l; }, translated: '已翻譯', translationFailed: '無法取得翻譯',
    play: '播放', pause: '暫停', seek: '播放進度', mute: '靜音', unmute: '取消靜音', volume: '音量',
    zoomIn: '放大', zoomOut: '縮小', zoomReset: '重設縮放',
  } : {
    post: 'Post', close: 'Close', open: 'Open post', showReplies: function (n) { return 'Show ' + n + (n === 1 ? ' reply' : ' replies'); },
    replies: function (n) { return n + (n === 1 ? ' reply' : ' replies'); }, more: 'Show more replies', none: 'No replies yet', end: 'That’s all the replies',
    replyingTo: 'Replying to', failed: 'This post could not be loaded.', openInstead: 'Open the post instead', views: 'Views',
    goTo: 'Go to reply', repliesHead: 'Replies', photo: 'Photo', reply: 'Reply', showRepliesOf: function (n) { return n + (n === 1 ? ' reply' : ' replies') + ': show'; },
    showParent: 'Show earlier post', hideParent: 'Hide earlier post',
    showAd: 'Show ad', hideAd: 'Hide ad',
    closeAll: 'Close all',
    showTranslation: 'Show translation', showOriginal: 'Show original', translating: 'Translating',
    translatedFrom: function (l) { return 'Translated from ' + l; }, translated: 'Translated', translationFailed: 'Unable to fetch translation',
    play: 'Play', pause: 'Pause', seek: 'Seek', mute: 'Mute', unmute: 'Unmute', volume: 'Volume',
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomReset: 'Reset zoom',
  };

  // ---- capture X's own TweetDetail calls ------------------------------------

  var Win = window;
  var origFetch = Win.fetch;
  var tpl = null;   // { url, headers } of the page's last TweetDetail request
  var cache = {};   // focalId -> parsed first page
  var waiters = {}; // key -> [fn]
  var DETAIL = /\/graphql\/[^/?]+\/TweetDetail(?:\?|$)/;
  var TPL_KEY = 'xtv-tpl';
  try { tpl = JSON.parse(localStorage.getItem(TPL_KEY) || 'null'); } catch (e) {}

  function focalOf(url) {
    try {
      var v = JSON.parse(new URL(url, location.href).searchParams.get('variables') || '{}');
      return { id: v.focalTweetId || '', cursor: v.cursor || '' };
    } catch (e) { return { id: '', cursor: '' }; }
  }
  function remember(url, headers) {
    var h = {};
    Object.keys(headers || {}).forEach(function (k) {
      var lk = k.toLowerCase();
      // The transaction id signs the method and path, which are the same
      // for every TweetDetail call: the page's own works for ours.
      // The CSRF token is read from its cookie for each call instead.
      if (lk === 'x-csrf-token') return;
      if (lk === 'authorization' || lk.indexOf('x-') === 0 || lk === 'content-type') h[lk] = headers[k];
    });
    tpl = { url: new URL(url, location.href).href, headers: h };
    noTid = false; // a fresh transaction id: worth trying again
    // Kept for the next launch, so posts open over the page from the start.
    try { localStorage.setItem(TPL_KEY, JSON.stringify(tpl)); } catch (e) {}
    flush('*tpl*', true);
  }
  function flush(key, val) {
    (waiters[key] || []).forEach(function (fn) { fn(val); });
    delete waiters[key];
  }
  function captured(url, json) {
    var f = focalOf(url);
    if (!f.id || f.cursor) return;
    try {
      cache[f.id] = parseDetail(json, f.id);
      flush(f.id, cache[f.id]);
    } catch (e) { console.warn('[x-thread-view] parse failed', e); }
  }
  function headersToObj(h) {
    var o = {};
    if (!h) return o;
    if (typeof h.forEach === 'function' && !Array.isArray(h)) h.forEach(function (v, k) { o[k] = v; });
    else if (Array.isArray(h)) h.forEach(function (p) { o[p[0]] = p[1]; });
    else Object.keys(h).forEach(function (k) { o[k] = h[k]; });
    return o;
  }
  if (origFetch) {
    Win.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || String(input);
      var p = origFetch.apply(this, arguments);
      if (DETAIL.test(url)) {
        remember(url, Object.assign(headersToObj(input && input.headers), headersToObj(init && init.headers)));
        p.then(function (r) { if (r.ok) r.clone().json().then(function (j) { captured(url, j); }, function () {}); }, function () {});
      }
      return p;
    };
  }
  var XO = Win.XMLHttpRequest && Win.XMLHttpRequest.prototype;
  if (XO) {
    var xOpen = XO.open, xSetH = XO.setRequestHeader, xSend = XO.send;
    XO.open = function (method, url) {
      this.__xtv = DETAIL.test(String(url)) ? { url: String(url), headers: {} } : null;
      return xOpen.apply(this, arguments);
    };
    XO.setRequestHeader = function (k, v) {
      if (this.__xtv) this.__xtv.headers[k] = v;
      return xSetH.apply(this, arguments);
    };
    XO.send = function () {
      var st = this.__xtv;
      if (st) {
        remember(st.url, st.headers);
        this.addEventListener('load', function () {
          if (this.status !== 200) return;
          try { captured(st.url, this.responseType === 'json' ? this.response : JSON.parse(this.responseText)); } catch (e) {}
        });
      }
      return xSend.apply(this, arguments);
    };
  }

  function cookie(name) {
    var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }
  function wait(key, ms) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error('timeout')); }, ms);
      (waiters[key] = waiters[key] || []).push(function (v) { clearTimeout(t); resolve(v); });
    });
  }

  // fetchDetail asks TweetDetail for focalId (and a page cursor), with the
  // page's own request: without its transaction id first if X refuses it.
  var noTid = false;
  function fetchDetail(focalId, cursor) {
    var ready = tpl ? Promise.resolve() : wait('*tpl*', 8000);
    return ready.then(function () {
      var u = new URL(tpl.url);
      var v = {};
      try { v = JSON.parse(u.searchParams.get('variables') || '{}'); } catch (e) {}
      v.focalTweetId = focalId;
      delete v.cursor;
      if (cursor) { v.cursor = cursor; v.referrer = 'tweet'; }
      u.searchParams.set('variables', JSON.stringify(v));
      var h = Object.assign({}, tpl.headers);
      var csrf = cookie('ct0');
      if (csrf) h['x-csrf-token'] = csrf;
      var ask = function (headers) {
        return origFetch.call(Win, u.href, { headers: headers, credentials: 'include' }).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        });
      };
      var h2 = Object.assign({}, h);
      delete h2['x-client-transaction-id'];
      // Once X has refused the page's transaction id, don't spend a
      // round trip on it again.
      if (noTid) return ask(h2);
      return ask(h).catch(function (e) {
        if (!h['x-client-transaction-id']) throw e;
        return ask(h2).then(function (j) { noTid = true; return j; });
      });
    }).then(function (j) {
      if (j && j.errors && !j.data) throw new Error((j.errors[0] && j.errors[0].message) || 'error');
      return parseDetail(j, focalId);
    });
  }

  // load gives a post's first page: from the cache, from the request
  // already on its way (a hover started it), or from a new request.
  var inflight = {};
  function load(focalId) {
    if (cache[focalId]) return Promise.resolve(cache[focalId]);
    if (inflight[focalId]) return inflight[focalId];
    var p = fetchDetail(focalId).then(function (d) {
      cache[focalId] = d;
      delete inflight[focalId];
      return d;
    }, function (e) {
      delete inflight[focalId];
      throw e;
    });
    inflight[focalId] = p;
    return p;
  }

  // prefetch starts loading a post the pointer rests on, so its panel
  // usually has its replies by the time it opens. A few at a time.
  var hoverTimer = 0, hoverId = '';
  function prefetch(id) {
    if (!id || !tpl || cache[id] || inflight[id] || Object.keys(inflight).length >= 3) return;
    load(id).catch(function () {});
  }
  document.addEventListener('pointerover', function (e) {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    var t = e.target, id = '';
    var mine = t.closest && t.closest('[data-xtv-id]');
    if (mine) id = mine.getAttribute('data-xtv-id');
    else {
      var art = postOf(t);
      if (art && !(layer && layer.root.contains(art))) id = articleStatus(art);
      if (id && id === pageStatus()) id = '';
    }
    if (id === hoverId) return;
    hoverId = id;
    clearTimeout(hoverTimer);
    if (id) hoverTimer = setTimeout(function () { prefetch(id); }, 120);
  }, true);
  // A press is a surer sign than a hover: start at once.
  document.addEventListener('pointerdown', function (e) {
    var t = e.target, mine = t.closest && t.closest('[data-xtv-id]');
    var art = !mine && postOf(t);
    prefetch(mine ? mine.getAttribute('data-xtv-id') : art && !(layer && layer.root.contains(art)) ? articleStatus(art) : '');
  }, true);

  // ---- X's look ------------------------------------------------------------------

  // theme reads the page's background: X's light, dim or dark ("lights out").
  function theme() {
    var bg = '', nodes = [document.body, document.documentElement, document.querySelector('main')];
    for (var i = 0; i < nodes.length && !bg; i++) {
      var c = nodes[i] && getComputedStyle(nodes[i]).backgroundColor;
      if (c && !/^transparent$|rgba\([^)]*,\s*0\)$/.test(c)) bg = c;
    }
    var m = bg.match(/\d+/g) || [255, 255, 255];
    var r = +m[0], g = +m[1], b = +m[2];
    if (r < 10 && g < 10 && b < 10) return 'dark';
    if (r + g + b < 200) return 'dim';
    return 'light';
  }

  var CSS = '\
.xtv-layer{--xtv-scrim-k:0;position:fixed;inset:0;z-index:2147483000;overflow:visible;background:transparent}\
.xtv-layer::before{content:"";position:absolute;inset:0;z-index:0;pointer-events:none;background:rgba(6,8,12,.16);-webkit-backdrop-filter:blur(22px) saturate(1.35);backdrop-filter:blur(22px) saturate(1.35);opacity:var(--xtv-scrim-k);transition:opacity .45s cubic-bezier(.32,.72,0,1)}\
.xtv-layer.open{--xtv-scrim-k:1}\
.xtv-layer>.xtv-dlg{z-index:1}\
.xtv-dlg{--bg:#fff;--fg:#0f1419;--sub:#536471;--line:#eff3f4;--thread:#cfd9de;--hover:rgba(0,0,0,.03);--accent:#1d9bf0;--chip:rgba(29,155,240,.1);--chiphover:rgba(29,155,240,.2);--btnhover:rgba(15,20,25,.1);--skel:rgba(15,20,25,.06);--xtv-h:calc(100dvh - 6rem);--xtv-w:min(420px,calc(100vw - 2 * var(--xtv-inset)));--xtv-inset:16px;\
--edge:rgba(15,20,25,.05);--gloss:rgba(255,255,255,.9);--grip:rgba(15,20,25,.16);--lift:0 2px 6px rgba(15,20,25,.06),0 12px 32px rgba(15,20,25,.10),0 32px 80px rgba(15,20,25,.14);\
position:absolute;left:var(--xtv-inset);right:var(--xtv-inset);bottom:var(--xtv-inset);top:auto;height:var(--xtv-h);max-height:calc(100dvh - 6rem - var(--xtv-inset));\
background:var(--bg);color:var(--fg);display:flex;flex-direction:column;overflow:visible;\
border-radius:36px;corner-shape:squircle;border:1px solid var(--edge);\
transform-origin:50% 100%;\
font:15px/20px TwitterChirp,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;\
box-shadow:var(--lift)}\
.xtv-dlg.side{height:auto;max-height:none;top:var(--xtv-inset);bottom:var(--xtv-inset);width:var(--xtv-w);max-width:calc(100vw - 2 * var(--xtv-inset))}\
.xtv-dlg.side-left{left:var(--xtv-inset);right:auto;transform-origin:0 50%}\
.xtv-dlg.side-right{right:var(--xtv-inset);left:auto;transform-origin:100% 50%}\
.xtv-grab{position:relative;z-index:3;flex:none;display:flex;justify-content:center;align-items:center;height:22px;padding:4px 0 0;cursor:grab;touch-action:none;-webkit-user-select:none;user-select:none;transition:opacity .3s cubic-bezier(.32,.72,0,1)}\
.xtv-grab:active{cursor:grabbing}\
.xtv-handle{width:96px;height:5px;border-radius:999px;background:var(--grip);transition:background .2s,width .25s cubic-bezier(.32,.72,0,1),height .25s cubic-bezier(.32,.72,0,1)}\
.xtv-dlg.side .xtv-grab{position:absolute;top:0;bottom:0;width:22px;height:auto;padding:0;z-index:4}\
.xtv-dlg.side-left .xtv-grab{right:0;left:auto}\
.xtv-dlg.side-right .xtv-grab{left:0;right:auto}\
.xtv-dlg.side .xtv-handle{width:5px;height:96px}\
.xtv-dlg.side[data-swiping] .xtv-handle{height:112px;width:5px}\
.xtv-grab:hover .xtv-handle{background:var(--sub)}\
.xtv-dlg[data-swiping] .xtv-handle{width:112px;background:var(--sub)}\
.xtv-dlg.side[data-swiping] .xtv-handle{width:5px;height:112px}\
.xtv-dlg[data-swiping]{transition:none}\
.xtv-dlg.dim{--fg:#f7f9f9;--sub:#8b98a5;--line:#38444d;--thread:#38444d;--hover:rgba(255,255,255,.03);--btnhover:rgba(239,243,244,.1);--skel:rgba(255,255,255,.07);\
--bg:#1e2732;--edge:rgba(255,255,255,.06);--gloss:rgba(255,255,255,.12);--grip:rgba(255,255,255,.22);--lift:0 2px 8px rgba(0,0,0,.30),0 16px 40px rgba(0,0,0,.38),0 40px 96px rgba(0,0,0,.34)}\
.xtv-dlg.dark{--fg:#e7e9ea;--sub:#71767b;--line:#2f3336;--thread:#333639;--hover:rgba(255,255,255,.03);--btnhover:rgba(239,243,244,.1);--skel:rgba(255,255,255,.07);\
--bg:#16181c;--edge:rgba(255,255,255,.07);--gloss:rgba(255,255,255,.14);--grip:rgba(255,255,255,.22);--lift:0 2px 8px rgba(0,0,0,.40),0 16px 44px rgba(0,0,0,.50),0 40px 110px rgba(0,0,0,.45)}\
.xtv-dlg.glass{background:transparent;--xtv-glass-bg:rgba(255,255,255,.68)}\
.xtv-dlg.glass.dim{--xtv-glass-bg:rgba(30,39,50,.70)}\
.xtv-dlg.glass.dark{--xtv-glass-bg:rgba(22,24,28,.72)}\
.xtv-dlg.glass::before{content:"";position:absolute;inset:0;z-index:0;border-radius:inherit;pointer-events:none;background:var(--xtv-glass-bg);-webkit-backdrop-filter:blur(40px) saturate(1.5);backdrop-filter:blur(40px) saturate(1.5)}\
.xtv-dlg.glass>.xtv-body{position:relative;z-index:1}\
.xtv-dlg.under{pointer-events:none}\
.xtv-dlg.under>.xtv-grab{opacity:0}\
.xtv-body{position:relative;flex:1;min-height:0;display:flex;flex-direction:column;border-radius:inherit;transition:opacity .3s cubic-bezier(.32,.72,0,1);overflow:hidden}\
.xtv-dlg.side-left .xtv-body{padding-right:8px}\
.xtv-dlg.side-right .xtv-body{padding-left:8px}\
.xtv-dlg.under>.xtv-body{opacity:0}\
.xtv-col{max-width:600px;margin:0 auto;min-height:100%}\
.xtv-dlg a{color:var(--accent);text-decoration:none}.xtv-dlg a:hover{text-decoration:underline}\
.xtv-top{display:flex;align-items:center;gap:20px;height:53px;padding:0 16px;flex:none;z-index:2;background:transparent;touch-action:none}\
.xtv-ttl{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center}\
.xtv-ttl h2{margin:0;font-size:20px;line-height:24px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\
.xtv-crumb{color:var(--sub);font-size:13px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\
.xtv-ib{appearance:none;border:0;background:transparent;color:var(--fg);width:34px;height:34px;border-radius:50%;display:grid;place-items:center;cursor:pointer;flex:none;transition:background .2s}\
.xtv-close-all[hidden]{display:none}\
.xtv-ib:hover{background:var(--btnhover)}\
.xtv-ib svg{width:20px;height:20px}\
.xtv-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-bottom:env(safe-area-inset-bottom,0px)}\
.xtv-ib svg,.xtv-act svg,.xtv-rp svg,.xtv-hrp svg,.xtv-badge svg,.xtv-light .lb svg{fill:currentColor}\
.xtv-ib svg[fill=none],.xtv-act svg[fill=none],.xtv-rp svg[fill=none],.xtv-hrp svg[fill=none],.xtv-light .lb svg[fill=none]{fill:none}\
.xtv-ib svg path[fill="none"],.xtv-act svg path[fill="none"]{fill:none}\
.xtv-skel{display:flex;gap:12px;padding:12px 16px}\
.xtv-skel i{display:block;border-radius:999px;background:linear-gradient(90deg,var(--skel) 25%,rgba(128,128,128,.14) 50%,var(--skel) 75%);background-size:300% 100%;animation:xtv-shim 1.2s ease-in-out infinite}\
.xtv-skel .a{width:40px;height:40px;flex:none}\
.xtv-skel .l{display:flex;flex-direction:column;gap:8px;flex:1;padding-top:4px}\
@keyframes xtv-shim{0%{background-position:100% 0}100%{background-position:0 0}}\
.xtv-row{display:flex;gap:12px;padding:12px 12px 0;margin:0 8px;border-radius:18px;cursor:pointer;transition:background .2s}\
.xtv-fold-btn{appearance:none;border:0;background:transparent;color:var(--accent);font:inherit;font-size:14px;padding:10px 16px 2px;cursor:pointer;text-align:left}\
.xtv-fold.folded>.xtv-row{display:none}\
.xtv-row:hover{background:var(--hover)}\
.xtv-rail{display:flex;flex-direction:column;align-items:center;flex:none;width:40px}\
.xtv-rail .up{width:2px;height:8px;margin:-12px 0 4px;background:var(--thread)}\
.xtv-rail .up.none{background:transparent}\
.xtv-rail .down{width:2px;flex:1;min-height:12px;margin-top:4px;background:var(--thread)}\
.xtv-av{width:40px;height:40px;border-radius:50%;object-fit:cover;background:var(--line);flex:none;display:block}\
.xtv-main{flex:1;min-width:0;padding-bottom:12px}\
.xtv-who{display:flex;gap:4px;align-items:baseline;min-width:0;white-space:nowrap}\
.xtv-who b{font-weight:700;overflow:hidden;text-overflow:ellipsis;color:var(--fg)}\
.xtv-who .sub{color:var(--sub);overflow:hidden;text-overflow:ellipsis}\
.xtv-badge{width:18px;height:18px;align-self:center;color:var(--accent);flex:none}\
.xtv-badge svg{display:block;width:18px;height:18px}\
.xtv-nr{display:inline-flex;gap:2px;align-items:center;min-width:0;max-width:100%}\
.xtv-text{margin-top:2px;white-space:normal;overflow-wrap:anywhere}\
.xtv-tr{display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px;margin-top:6px;font-size:14px;line-height:20px;color:var(--sub)}\
.xtv-tr-src{display:inline-flex;align-items:center;gap:4px}\
.xtv-tr-src svg{width:16px;height:16px;display:block}\
.xtv-tr-btn{appearance:none;border:0;background:transparent;padding:0;color:var(--accent);font:inherit;cursor:pointer}\
.xtv-tr-btn:hover{text-decoration:underline}\
.xtv-tr-btn[disabled]{color:var(--sub);cursor:default;text-decoration:none}\
.xtv-media{display:grid;gap:2px;margin-top:12px;border-radius:16px;overflow:hidden;border:1px solid var(--line)}\
.xtv-media.n2,.xtv-media.n3,.xtv-media.n4{grid-template-columns:1fr 1fr}\
.xtv-media img,.xtv-media video{width:100%;max-height:510px;object-fit:cover;display:block;background:var(--line)}\
.xtv-media img{cursor:zoom-in}\
.xtv-media.n2 img,.xtv-media.n3 img,.xtv-media.n4 img{aspect-ratio:1;height:100%}\
.xtv-quote{margin-top:12px;border:1px solid var(--line);border-radius:16px;padding:12px;transition:background .2s}\
.xtv-quote:hover{background:var(--hover)}\
.xtv-quote .xtv-av{width:20px;height:20px}\
.xtv-acts{display:flex;justify-content:space-between;max-width:425px;margin-top:12px;color:var(--sub);font-size:13px}\
.xtv-act{display:flex;align-items:center;gap:4px;min-width:0}\
.xtv-act svg{width:18.75px;height:18.75px}\
.xtv-act.open{appearance:none;border:0;background:none;font:inherit;font-size:13px;color:var(--sub);cursor:pointer;padding:0;margin:-8px 0 -8px -8px;height:34px;padding:0 8px;border-radius:999px;transition:color .2s,background .2s}\
.xtv-act.open:hover{color:var(--accent);background:var(--chip)}\
.xtv-rp{appearance:none;border:0;background:none;color:var(--sub);width:30px;height:30px;margin:-6px -6px -6px 2px;border-radius:50%;display:inline-grid;place-items:center;cursor:pointer;flex:none;align-self:center;transition:color .2s,background .2s}\
.xtv-rp:hover{color:var(--accent);background:var(--chip)}\
.xtv-rp svg{width:17px;height:17px}\
.xtv-hrp{appearance:none;border:0;background:none;color:rgb(113,118,123);width:30px;height:30px;margin:-5px 0 -5px 6px;border-radius:50%;display:inline-grid;place-items:center;cursor:pointer;vertical-align:middle;transition:color .2s,background .2s}\
.xtv-hrp:hover{color:#1d9bf0;background:rgba(29,155,240,.1)}\
.xtv-hrp svg{width:17px;height:17px}\
.xtv-foot{display:flex;align-items:center;gap:12px;margin-top:10px;min-height:28px}\
.xtv-chip{appearance:none;border:0;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border-radius:999px;background:var(--chip);color:var(--accent);font:inherit;font-size:13px;font-weight:700;cursor:pointer;transition:background .2s}\
.xtv-chip:hover{background:var(--chiphover)}\
.xtv-chip svg{width:16px;height:16px}\
.xtv-goto{appearance:none;border:0;background:none;color:var(--sub);font:inherit;font-size:13px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;padding:0}\
.xtv-goto:hover{color:var(--accent)}\
.xtv-goto svg{width:15px;height:15px}\
.xtv-focal{padding:12px 16px 0}\
.xtv-focal .xtv-head{display:flex;gap:12px;align-items:center;margin-bottom:12px}\
.xtv-focal .xtv-text{font-size:17px;line-height:24px}\
.xtv-focal .xtv-when{color:var(--sub);margin:16px 0 0;font-size:15px}\
.xtv-focal .xtv-when b{color:var(--fg);font-weight:700}\
.xtv-focal .xtv-acts{margin:12px 0 0;max-width:none;padding:0 4px;height:48px;align-items:center}\
.xtv-focal .xtv-foot{margin:0 0 12px}\
.xtv-reply-to{color:var(--sub);margin:4px 0 0}\
.xtv-div{display:flex;align-items:center;justify-content:space-between;padding:20px 16px 6px;font-weight:700;font-size:17px}\
.xtv-div .n{color:var(--sub);font-weight:400;font-size:15px}\
.xtv-more{display:block;width:auto;appearance:none;border:0;background:none;color:var(--accent);font:inherit;padding:16px;margin:0 8px;border-radius:18px;text-align:left;cursor:pointer;transition:background .2s}\
.xtv-more:hover{background:var(--hover)}\
.xtv-end{display:flex;align-items:center;gap:12px;color:var(--sub);font-size:13px;padding:20px 16px 28px}\
.xtv-msg{color:var(--sub);text-align:center;padding:40px 16px}\
.xtv-msg a{display:inline-block;margin-top:12px}\
.xtv-spin{width:26px;height:26px;margin:40px auto;border-radius:50%;border:3px solid rgba(29,155,240,.2);border-top-color:var(--accent,#1d9bf0);animation:xtv-rot .75s linear infinite}\
@keyframes xtv-rot{to{transform:rotate(360deg)}}\
@keyframes xtv-flash{0%,30%{background:rgba(29,155,240,.18)}100%{background:transparent}}\
.xtv-flash{animation:xtv-flash 1.6s ease-out}\
.xtv-light{position:fixed;inset:0;z-index:2147483010;background:transparent;display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:12px;padding:56px 56px 56px;touch-action:none;overscroll-behavior:none;transition:padding .42s cubic-bezier(.32,.72,0,1),gap .42s cubic-bezier(.32,.72,0,1)}\
.xtv-light::before{content:"";position:absolute;inset:0;z-index:0;pointer-events:none;background:rgba(6,8,12,.42);-webkit-backdrop-filter:blur(28px) saturate(1.35);backdrop-filter:blur(28px) saturate(1.35);opacity:0;transition:opacity 350ms linear(0, 0.042 5%, 0.141 10%, 0.267 15%, 0.399 20%, 0.526 25%, 0.639 30%, 0.735 35%, 0.813 40%, 0.875 45%, 0.922 50%, 0.957 55%, 0.981 60%, 0.997 65%, 1.007 70%, 1.012 75%, 1.015 80%, 1.015 85%, 1.014 90%, 1.012 95%, 1)}\
.xtv-light.xtv-shade-on::before{opacity:1}\
.xtv-light.xtv-closing::before{opacity:0;transition-duration:233ms;transition-timing-function:linear(0, 0.041 5%, 0.133 10%, 0.246 15%, 0.363 20%, 0.472 25%, 0.570 30%, 0.654 35%, 0.725 40%, 0.784 45%, 0.832 50%, 0.871 55%, 0.902 60%, 0.927 65%, 0.946 70%, 0.962 75%, 0.974 80%, 0.983 85%, 0.990 90%, 0.996 95%, 1)}\
@media (prefers-reduced-motion:reduce){.xtv-light::before{transition:none}.xtv-light{transition:none}.xtv-light .lb,.xtv-light .tl,.xtv-light .go,.xtv-light .rail,.xtv-light .vbar,.xtv-light .zoom{transition:none}}\
.xtv-ad-toggle{display:none;appearance:none;border:0;background:transparent;color:rgb(113,118,123);font:inherit;font-size:15px;line-height:20px;padding:12px 16px;cursor:pointer;text-align:left;width:100%}\
article.xtv-ad>.xtv-ad-toggle{display:block}\
article.xtv-ad-folded>:not(.xtv-ad-toggle){display:none!important}\
@keyframes xtv-fade{from{opacity:0}to{opacity:1}}\
.xtv-light .stage{position:relative;z-index:1;flex:1 1 0;min-width:0;min-height:0;width:100%;height:auto;display:grid;grid-template-rows:minmax(0,1fr);grid-template-columns:minmax(0,1fr);place-items:center;overflow:hidden;border-radius:24px;touch-action:none;cursor:zoom-in}\
.xtv-light .stage.zoomed{cursor:grab}\
.xtv-light .stage.zoomed.dragging{cursor:grabbing}\
.xtv-light .stage>video{transform-origin:center center;will-change:transform;grid-area:1/1;max-width:100%;max-height:100%;min-width:0;min-height:0;object-fit:contain;border-radius:20px;background:#000;opacity:0;pointer-events:none;transition:opacity .18s ease}\
.xtv-light .stage.is-video{cursor:zoom-in}\
.xtv-light .stage.is-video.zoomed{cursor:grab}\
.xtv-light .stage.video-ready>video{opacity:1;pointer-events:auto}\
.xtv-light .stage>img{grid-area:1/1;max-width:100%;max-height:100%;min-width:0;min-height:0;width:auto;height:auto;object-fit:contain;border-radius:20px;box-shadow:0 28px 90px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.08);transform-origin:center center;will-change:transform;user-select:none;-webkit-user-drag:none;pointer-events:none;position:relative;z-index:1;transition:opacity .18s ease}\
.xtv-light .stage.video-ready>img{opacity:0}\
.xtv-light .stage>.xtv-adopted{grid-area:1/1;position:relative;z-index:2;max-width:100%;max-height:100%;transform-origin:center center;will-change:transform;border-radius:20px;overflow:hidden}\
.xtv-light .stage.xtv-adopted-on>img,.xtv-light .stage.xtv-adopted-on>video{display:none!important}\
[data-xtv-player-slot]{visibility:hidden;pointer-events:none}\
.xtv-light .lb{position:absolute;z-index:5;appearance:none;border:0;width:40px;height:40px;border-radius:50%;background:transparent;color:#fff;display:grid;place-items:center;cursor:pointer;transition:transform .2s;box-shadow:none}\
.xtv-light .lb:hover{background:transparent;transform:scale(1.04)}\
.xtv-light .lb svg{width:20px;height:20px}\
.xtv-light .x{top:18px;right:18px;left:auto}\
.xtv-light .p{left:18px;top:50%;margin-top:-20px}\
.xtv-light .nx{right:18px;top:50%;margin-top:-20px}\
.xtv-light .tl{position:absolute;z-index:6;top:16px;left:16px;display:flex;align-items:center;gap:8px}\
.xtv-light .ct{position:relative;z-index:5;color:#fff;font:600 14px -apple-system,BlinkMacSystemFont,sans-serif;padding:6px 12px;border-radius:999px;background:transparent;border:0;box-shadow:none}\
.xtv-light .go{position:absolute;z-index:5;top:18px;right:66px;bottom:auto;appearance:none;border:0;border-radius:999px;background:transparent;color:#fff;font:600 14px -apple-system,BlinkMacSystemFont,sans-serif;padding:10px 16px;cursor:pointer;box-shadow:none}\
.xtv-light .go:hover{background:transparent}\
.xtv-light.has-rail{padding-bottom:max(14px,env(safe-area-inset-bottom,0px))}\
.xtv-light.xtv-vbelow{padding-bottom:116px}\
.xtv-light.xtv-vbelow.has-rail{padding-bottom:140px}\
.xtv-light.xtv-clean.xtv-vbelow,.xtv-light.xtv-clean.xtv-vbelow.has-rail{padding-bottom:16px}\
.xtv-light.xtv-clean{padding:16px;gap:0}\
.xtv-light.xtv-clean.has-rail{padding-bottom:16px}\
.xtv-light .lb,.xtv-light .tl,.xtv-light .go,.xtv-light .rail,.xtv-light .vbar,.xtv-light .zoom{transition:opacity .42s cubic-bezier(.32,.72,0,1)}\
.xtv-light.xtv-closing .lb,.xtv-light.xtv-closing .tl,.xtv-light.xtv-closing .ct,.xtv-light.xtv-closing .go,.xtv-light.xtv-closing .rail,.xtv-light.xtv-closing .vbar,.xtv-light.xtv-closing .zoom{opacity:0;pointer-events:none}\
.xtv-light.xtv-clean .lb,.xtv-light.xtv-clean .tl,.xtv-light.xtv-clean .go,.xtv-light.xtv-clean .rail,.xtv-light.xtv-clean .vbar{opacity:0;pointer-events:none}\
.xtv-light .rail{transition:opacity .42s cubic-bezier(.32,.72,0,1),max-height .42s cubic-bezier(.32,.72,0,1),padding .42s cubic-bezier(.32,.72,0,1)}\
.xtv-light.xtv-clean .rail{max-height:0;padding-top:0;padding-bottom:0}\
.xtv-light .rail{position:relative;z-index:4;align-self:center;flex:none;display:flex;width:max-content;max-width:calc(100% - 28px);max-height:64px;gap:8px;align-items:center;padding:4px;overflow-x:auto;overflow-y:hidden;scroll-behavior:smooth;-webkit-overflow-scrolling:touch;background:transparent;border:0;box-shadow:none;scrollbar-width:none}\
.xtv-light .rail::-webkit-scrollbar{display:none}\
.xtv-light .vbar{position:absolute;z-index:6;left:50%;bottom:12px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;width:min(560px,calc(100% - 24px));padding:6px 12px 6px 6px;border-radius:999px;background:rgba(22,24,28,.66);color:#fff;-webkit-backdrop-filter:blur(18px) saturate(1.3);backdrop-filter:blur(18px) saturate(1.3);border:1px solid rgba(255,255,255,.12);box-shadow:0 10px 28px rgba(0,0,0,.28);font:600 12px -apple-system,BlinkMacSystemFont,sans-serif;font-variant-numeric:tabular-nums;touch-action:none}\
.xtv-light .vbar[hidden]{display:none}\
.xtv-light .vbar button{appearance:none;border:0;background:transparent;color:#fff;width:34px;height:34px;border-radius:50%;display:grid;place-items:center;cursor:pointer;flex:none;padding:0}\
.xtv-light .vbar button:hover{background:rgba(255,255,255,.14)}\
.xtv-light .vbar button svg{width:20px;height:20px;display:block}\
.xtv-light .vbar .vt{flex:none;min-width:34px;text-align:center;opacity:.92}\
.xtv-light .vbar input[type=range]{appearance:none;-webkit-appearance:none;height:4px;border-radius:999px;background:linear-gradient(to right,#fff var(--p,0%),rgba(255,255,255,.3) var(--p,0%));outline:none;cursor:pointer;margin:0;flex:1;min-width:40px}\
.xtv-light .vbar input[type=range]::-webkit-slider-thumb{appearance:none;-webkit-appearance:none;width:13px;height:13px;border-radius:50%;background:#fff;border:0;box-shadow:0 1px 4px rgba(0,0,0,.4)}\
.xtv-light .vbar .vgroup{display:flex;align-items:center;gap:2px;flex:none}\
.xtv-light .vbar .vvol{flex:none;width:0!important;opacity:0;pointer-events:none;transition:width .2s ease,opacity .18s ease}\
@media (hover:hover){.xtv-light .vbar .vgroup:hover .vvol,.xtv-light .vbar .vgroup:focus-within .vvol{width:76px!important;opacity:1;pointer-events:auto}}\
@media (hover:none){.xtv-light .vbar .vvol{width:64px!important;opacity:1;pointer-events:auto}}\
.xtv-light .vbar .vtime-d{opacity:.7}\
.xtv-light .zoom{position:relative;z-index:6;display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:999px;background:transparent;color:#fff;border:0;box-shadow:none}\
.xtv-light .zoom button{appearance:none;border:0;background:transparent;color:#fff;min-width:34px;height:34px;border-radius:999px;display:grid;place-items:center;cursor:pointer;padding:0 6px;font:600 13px -apple-system,BlinkMacSystemFont,sans-serif}\
.xtv-light .zoom button:hover{background:transparent}\
.xtv-light .zoom button svg{width:20px;height:20px;display:block}\
.xtv-light .zoom .zl{min-width:46px;font-variant-numeric:tabular-nums}\
@media (max-width:520px){.xtv-light .vbar .vvol{display:none}.xtv-light .vbar{gap:6px;padding-right:8px}}\
.xtv-light .th{appearance:none;border:0;padding:0;flex:none;width:48px;height:48px;border-radius:10px;overflow:hidden;cursor:pointer;background:transparent;box-shadow:0 6px 18px rgba(0,0,0,.35);opacity:.55;transform:none;outline:1.5px solid transparent;outline-offset:1px;transition:opacity .22s ease,outline-color .22s ease,box-shadow .22s ease}\
.xtv-light .th img{width:100%;height:100%;object-fit:cover;object-position:center;transform:scale(1.04);display:block;pointer-events:none;border-radius:inherit}\
.xtv-light .th:hover{opacity:.82}\
.xtv-light .th.on{opacity:1;outline-color:rgba(255,255,255,.88);box-shadow:0 8px 20px rgba(0,0,0,.4)}\
@media (prefers-reduced-motion:reduce){.xtv-light .th,.xtv-light .th.on,.xtv-light .th:hover{transition:none}.xtv-light .rail{scroll-behavior:auto;transition:none}.xtv-light{transition:none}.xtv-light .frame>img{transition:none}}';

  var styled = false;
  function ensureStyle() {
    if (styled) return;
    styled = true;
    var el = document.createElement('style');
    el.textContent = CSS;
    (document.head || document.documentElement).appendChild(el);
  }
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function button(cls, html, title, fn) {
    var b = el('button', cls, html);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); fn(e); });
    return b;
  }

  // Simple line icons in X's weight (not X's own drawings).
  var ICON = {
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="M11 18l-6-6 6-6"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    open: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
    reply: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"><path d="M4 11.5C4 7.4 7.4 4.5 11.5 4.5h1C16.6 4.5 20 7.4 20 11.3c0 4-3.4 6.7-7.6 6.7H11l-4.5 3v-3.5C4.9 16.4 4 14.1 4 11.5z"/></svg>',
    repost: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M7 20V8a2 2 0 0 1 2-2h7"/><path d="M4 17l3 3 3-3"/><path d="M17 4v12a2 2 0 0 1-2 2H8"/><path d="M20 7l-3-3-3 3"/></svg>',
    like: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"/></svg>',
    views: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M5 20V12M10 20V4M15 20v-9M20 20v-5"/></svg>',
    answer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 8L5 13l5 5"/><path d="M5 13h9a5 5 0 0 0 5-5V5"/></svg>',
    goto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7v6a3 3 0 0 0 3 3h8"/><path d="M14 12l4 4-4 4"/></svg>',
    prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>',
    badge: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5l2.4 1.8 3-.2.9 2.9 2.5 1.7-1 2.8 1 2.8-2.5 1.7-.9 2.9-3-.2L12 21.5l-2.4-1.8-3 .2-.9-2.9-2.5-1.7 1-2.8-1-2.8 2.5-1.7.9-2.9 3 .2z"/><path d="M8.5 12.2l2.3 2.3 4.7-4.9" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  // I is an icon: X's own, taken from the page where X already drew it
  // (its buttons and bars), so it is always X's current icon; the line
  // icons above stand in when the page has none to lend.
  // X (2026) draws its icons from a sprite of <symbol id="icon-…">, added
  // as the page first needs each: a <use> of it is X's icon itself.
  var XSPRITE = {
    reply: ['icon-reply'], repost: ['icon-repost'], like: ['icon-heart'], views: ['icon-bar-chart'],
    back: ['icon-arrow-left', 'icon-back'], close: ['icon-close', 'icon-x'],
    badge: ['icon-verified-premium-color', 'icon-verified'], answer: ['icon-compose'] // never the 💬: that one shows the replies
  };
  // Until 2026, X's icons were inline in its buttons: they are copied.
  var XICON = {
    reply: '[data-testid="reply"] svg',
    repost: '[data-testid="retweet"] svg, [data-testid="unretweet"] svg',
    like: '[data-testid="like"] svg',
    views: 'a[href*="/analytics"] svg',
    back: '[data-testid="app-bar-back"] svg',
    close: '[data-testid="app-bar-close"] svg',
    badge: '[data-testid="icon-verified"]',
    answer: '[data-testid="SideNav_NewTweet_Button"] svg'
  };
  var xicons = {};
  function I(name) {
    if (xicons[name]) return xicons[name];
    var ids = XSPRITE[name] || [];
    for (var i = 0; i < ids.length; i++) {
      if (document.getElementById(ids[i])) {
        xicons[name] = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><use href="#' + ids[i] + '"></use></svg>';
        return xicons[name];
      }
    }
    var q = XICON[name];
    var src = q && document.querySelector(q);
    if (src && !(layer && layer.root.contains(src))) {
      var c = src.cloneNode(true);
      c.removeAttribute('class');
      c.removeAttribute('style');
      c.setAttribute('aria-hidden', 'true');
      c.querySelectorAll('[class]').forEach(function (n) { n.removeAttribute('class'); });
      xicons[name] = c.outerHTML;
      return xicons[name];
    }
    return ICON[name] || '';
  }

  // Motion: one easing, X's speed; none when the system asks for less.
  var RM = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var EASE = 'cubic-bezier(.2,.8,.2,1)', EASE_OUT = 'cubic-bezier(.4,0,.2,1)';
  // Zen/Glance closing curve: 1 - (1 - t)^6.
  var GLANCE_OUT = 'linear(0, 0.265 5%, 0.469 10%, 0.623 15%, 0.738 20%, 0.822 25%, 0.882 30%, 0.925 35%, 0.953 40%, 0.972 45%, 0.984 50%, 0.992 55%, 0.996 60%, 0.998 65%, 0.999 70%, 1)';
  function anim(node, frames, opts) {
    if (RM || !node.animate) return { finished: Promise.resolve() };
    var a = node.animate(frames, opts);
    var done = a.finished || new Promise(function (r) { a.onfinish = r; });
    // A hidden window pauses animations: never wait on one longer than it lasts.
    var cap = new Promise(function (r) { setTimeout(r, (opts.duration || 0) + (opts.delay || 0) + 150); });
    return { finished: Promise.race([done.catch(function () {}), cap]).then(function () { if (a.playState !== 'finished') a.finish && a.finish(); }) };
  }
  function onScreen(node) {
    if (!node || !node.isConnected) return null;
    var r = node.getBoundingClientRect();
    return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight ? r : null;
  }

  function num(n) {
    if (!n) return '';
    if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1e4) return Math.round(n / 1e3) + 'K';
    if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(n);
  }
  function ago(d) {
    if (!d) return '';
    var s = (Date.now() - d.getTime()) / 1000;
    if (s < 60) return Math.max(1, Math.floor(s)) + 's';
    if (s < 3600) return Math.floor(s / 60) + 'm';
    if (s < 86400) return Math.floor(s / 3600) + 'h';
    var opts = { month: 'short', day: 'numeric' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  }
  function sized(u, name) { return /^https:\/\/pbs\.twimg\.com\//.test(u) ? u + (u.indexOf('?') < 0 ? '?' : '&') + 'name=' + name : u; }

  // ---- the page's own posts: "Go to reply" finds them there -----------------------

  var STATUS = /^\/(?:[^/]+|i\/web|i)\/status\/(\d+)/;
  function pageStatus() {
    var m = location.pathname.match(STATUS);
    return m ? m[1] : '';
  }
  // X's markup: until 2026 a post is article[data-testid=tweet] with a
  // <time> in its link; since, a plain <article> whose time is a link to
  // /<user>/status/<id> (its photos and stats link deeper than that).
  var POST = 'article';
  var REPLY = '[data-testid="reply"], [data-engagement-action="reply"] a, [data-engagement-action="reply"] button';
  var POST_LINK = /^\/(?:[^/]+|i\/web|i)\/status\/\d+\/?$/;
  function timeLink(art) {
    var t = art.querySelector('a[href*="/status/"] time');
    if (t) return t.closest('a');
    // Its own post links, not a quoted post's: on the post's page the one
    // to the page's post, else one by the post's author (its avatar's).
    var links = [].filter.call(art.querySelectorAll('a[href*="/status/"]'), function (a) {
      return POST_LINK.test(a.getAttribute('href') || '');
    });
    var here = pageStatus();
    for (var i = 0; i < links.length; i++) {
      if (here && statusIdOf(links[i].getAttribute('href')) === here) return links[i];
    }
    var av = art.querySelector('[data-post-avatar] a[href], a[href] img[alt^="@"]');
    var who = av ? ((av.closest('a') || av).getAttribute('href') || '').split('/')[1] : '';
    for (var j = 0; who && j < links.length; j++) {
      if ((links[j].getAttribute('href').split('/')[1] || '').toLowerCase() === who.toLowerCase()) return links[j];
    }
    return links[0] || null;
  }
  function postOf(node) {
    var art = node && node.closest && node.closest(POST);
    // A quoted post is not a post of the page's own.
    while (art && art.parentElement && art.parentElement.closest(POST)) art = art.parentElement.closest(POST);
    return art;
  }
  function articleStatus(art) {
    var a = timeLink(art);
    return a ? statusIdOf(a.getAttribute('href')) : '';
  }
  function pageArticle(id) {
    var arts = document.querySelectorAll(POST);
    for (var i = 0; i < arts.length; i++) {
      if (!(layer && layer.root.contains(arts[i])) && articleStatus(arts[i]) === id) return arts[i];
    }
    return null;
  }
  // goTo closes the panels and shows id where it is on the page.
  function goTo(id) {
    var art = pageArticle(id);
    closeAll(function () {
      if (!art) return;
      var cell = art.closest('[data-testid="cellInnerDiv"], li') || art;
      cell.scrollIntoView({ block: 'center', behavior: RM ? 'auto' : 'smooth' });
      cell.classList.remove('xtv-flash');
      void cell.offsetWidth;
      cell.classList.add('xtv-flash');
    });
  }


  // compose opens X's own reply box for id: the post's reply button on the
  // page when it is there, else X's reply window.
  var composing = false;
  function compose(id) {
    var art = pageArticle(id);
    var rb = art && art.querySelector(REPLY);
    closeAll();
    if (rb) {
      composing = true;
      try { rb.click(); } finally { composing = false; }
      return;
    }
    window.open('/intent/post?in_reply_to=' + id, '_blank', 'width=600,height=640');
  }

  // ---- posts, X's way ---------------------------------------------------------------

  // sheetCtx is what a panel's posts can do: open a reply, show a photo.
  function mediaEl(t, ctx) {
    if (!t.media.length) return null;
    var n = Math.min(t.media.length, 4);
    var box = el('div', 'xtv-media n' + n);
    t.media.slice(0, 4).forEach(function (m) {
      if (m.video) {
        var v = document.createElement('video');
        v.src = m.video; v.poster = m.url; v.controls = true; v.preload = 'none';
        if (m.type === 'animated_gif') { v.loop = true; v.muted = true; v.autoplay = true; }
        v.addEventListener('click', function (e) { e.stopPropagation(); });
        box.appendChild(v);
      } else {
        var img = document.createElement('img');
        img.src = sized(m.url, n > 1 ? 'small' : 'medium'); img.loading = 'lazy'; img.alt = W_.photo;
        var shot = ctx.photo(m.url, t.id, img);
        img.addEventListener('click', function (e) { e.stopPropagation(); ctx.viewer(shot, img); });
        box.appendChild(img);
      }
    });
    return box;
  }

  function avatarEl(t) {
    var a = el('a');
    a.href = '/' + t.handle;
    a.addEventListener('click', function (e) { e.stopPropagation(); });
    var img = document.createElement('img');
    img.className = 'xtv-av'; img.alt = ''; img.src = t.avatar || '';
    a.appendChild(img);
    return a;
  }

  function whoEl(t, long) {
    var w = el('div', 'xtv-who');
    var name = el('a', '', '<b>' + esc(t.name || t.handle) + '</b>');
    name.href = '/' + t.handle;
    name.style.color = 'inherit';
    name.addEventListener('click', function (e) { e.stopPropagation(); });
    // The badge stays on the name's line, as X has it.
    var nr = el('span', 'xtv-nr');
    nr.appendChild(name);
    if (t.verified) nr.appendChild(el('span', 'xtv-badge', I('badge')));
    w.appendChild(nr);
    w.appendChild(el('span', 'sub', '@' + esc(t.handle)));
    if (!long && t.created) {
      w.appendChild(el('span', 'sub', '·'));
      var tm = el('span', 'sub', esc(ago(t.created)));
      tm.title = t.created.toLocaleString();
      w.appendChild(tm);
    }
    // Writing a reply lives here; the 💬 count shows the replies.
    w.appendChild(button('xtv-rp', I('answer'), W_.reply, function () { compose(t.id); }));
    return w;
  }

  function actsEl(t, big, ctx) {
    var a = el('div', 'xtv-acts');
    [['reply', t.replies], ['repost', t.reposts], ['like', t.likes], ['views', t.views]].forEach(function (p) {
      if (big && p[0] === 'views') return;
      if (p[0] === 'reply' && t.replies > 0 && ctx) {
        a.appendChild(button('xtv-act open', I('reply') + '<span>' + num(p[1]) + '</span>', W_.showRepliesOf(t.replies), function () { ctx.open(t.id); }));
        return;
      }
      a.appendChild(el('div', 'xtv-act', I(p[0]) + '<span>' + num(p[1]) + '</span>'));
    });
    return a;
  }

  // footEl: the 💬 N chip that opens the replies on top, and "Go to reply"
  // when the post is on the page underneath.
  function footEl(t) {
    var f = el('div', 'xtv-foot');
    if (pageArticle(t.id)) f.appendChild(button('xtv-goto', ICON.goto + '<span>' + esc(W_.goTo) + '</span>', '', function () { goTo(t.id); }));
    return f.childNodes.length ? f : null;
  }

  // translationEl: X's own post translation, under the post text, as X
  // puts its Grok translation control. The control says "Show translation"
  // (顯示翻譯); a click shows X's translation in place of the text, with
  // "Translated from <language>" (翻譯自…) and "Show original" (顯示原文).
  // The translation is the one X sent in TweetDetail, else X's Grok
  // translation call for this post. It is kept on the post, so a redraw
  // of the drawer keeps it.
  var GROK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M12.7 3.2c-4.9 0-7.6 3.4-7.6 7.1 0 2.6 1.3 4.6 3.3 5.6L6.2 20l3.6-2.6c.9.3 1.9.4 2.9.4 4.9 0 7.6-3.4 7.6-7.1 0-4.2-2.8-7.5-7.6-7.5zm3.9 6.2-4.8 5.3-2.5-2.6-2.6 2.6 4.8-5.3 2.5 2.6z"/></svg>';
  function uiLang() {
    return document.documentElement.lang || navigator.language || '';
  }
  function translationEl(t, textEl) {
    if (!translationOffered(t, uiLang())) return null;
    var bar = el('div', 'xtv-tr');
    var src = el('span', 'xtv-tr-src');
    var btn = button('xtv-tr-btn', '', '', function () { toggleTranslation(t, textEl, bar); });
    bar.appendChild(src);
    bar.appendChild(btn);
    paintTranslation(t, textEl, bar);
    return bar;
  }
  function paintTranslation(t, textEl, bar) {
    var st = t.trState || (t.trState = { show: false, loading: false, failed: false });
    var src = bar.querySelector('.xtv-tr-src');
    var btn = bar.querySelector('.xtv-tr-btn');
    var name = (t.tr && t.tr.sourceName) || st.sourceName || '';
    btn.disabled = !!st.loading;
    if (st.loading) {
      src.innerHTML = GROK_SVG;
      src.hidden = false;
      btn.textContent = W_.translating;
      return;
    }
    if (st.show && t.tr) {
      src.innerHTML = GROK_SVG + '<span>' + esc(name ? W_.translatedFrom(name) : W_.translated) + '</span>';
      src.hidden = false;
      btn.textContent = W_.showOriginal;
      if (textEl.getAttribute('data-xtv-tr') !== '1') {
        if (!textEl.hasAttribute('data-xtv-orig')) textEl.setAttribute('data-xtv-orig', textEl.innerHTML);
        textEl.innerHTML = renderTranslation(t.tr.text, t.tr.entities);
        textEl.setAttribute('data-xtv-tr', '1');
      }
      return;
    }
    if (textEl.getAttribute('data-xtv-tr') === '1') {
      textEl.innerHTML = textEl.getAttribute('data-xtv-orig') || renderText(t);
      textEl.removeAttribute('data-xtv-tr');
    }
    src.innerHTML = GROK_SVG;
    src.hidden = false;
    btn.textContent = st.failed ? W_.translationFailed + ' · ' + W_.showTranslation : W_.showTranslation;
  }
  function toggleTranslation(t, textEl, bar) {
    var st = t.trState || (t.trState = { show: false, loading: false, failed: false });
    if (st.loading) return;
    if (st.show) { st.show = false; paintTranslation(t, textEl, bar); return; }
    if (t.tr) { st.show = true; st.failed = false; paintTranslation(t, textEl, bar); return; }
    st.loading = true; st.failed = false;
    paintTranslation(t, textEl, bar);
    fetchGrokTranslation(t.id).then(function (res) {
      st.loading = false;
      if (!res.text) { st.failed = true; paintTranslation(t, textEl, bar); return; }
      t.tr = { text: res.text, source: '', sourceName: '', entities: res.entities };
      st.show = true;
      paintTranslation(t, textEl, bar);
    }, function () {
      st.loading = false; st.failed = true;
      paintTranslation(t, textEl, bar);
    });
  }

  // fetchGrokTranslation asks X's own Grok translation for a post, the call
  // X's "Show translation" makes: POST api.x.com/2/grok/translation.json
  // { content_type: "POST", id, dst_lang }, with the page's sign-in and the
  // headers of the page's own TweetDetail request.
  var trPending = {};
  function dstLang() {
    var l = String(uiLang() || 'en').replace(/_/g, '-');
    var k = langKey(l);
    if (k === 'zh-hant') return 'zh-TW';
    if (k === 'zh-hans') return 'zh-CN';
    return l || 'en';
  }
  function fetchGrokTranslation(id) {
    var dst = dstLang();
    var key = id + ':' + dst;
    if (trPending[key]) return trPending[key];
    var h = Object.assign({}, (tpl && tpl.headers) || {});
    delete h['x-client-transaction-id'];
    h['content-type'] = 'application/json';
    var csrf = cookie('ct0');
    if (csrf) h['x-csrf-token'] = csrf;
    var body = JSON.stringify({ content_type: 'POST', id: String(id), dst_lang: dst });
    function ask(url) {
      return origFetch.call(Win, url, { method: 'POST', credentials: 'include', headers: h, body: body }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      });
    }
    // X's web app calls api.x.com; if that is refused, try the same path on x.com.
    var p = ask('https://api.x.com/2/grok/translation.json').catch(function () {
      return ask(location.origin + '/i/api/2/grok/translation.json');
    }).then(function (raw) {
      var res = parseGrokTranslation(raw);
      delete trPending[key];
      return res;
    }, function (e) {
      delete trPending[key];
      throw e;
    });
    trPending[key] = p;
    return p;
  }

  function quoteEl(q, ctx) {
    var box = el('div', 'xtv-quote');
    var head = el('div', 'xtv-who');
    var img = document.createElement('img');
    img.className = 'xtv-av'; img.alt = ''; img.src = q.avatar || '';
    head.appendChild(img);
    head.appendChild(el('b', '', esc(q.name || q.handle)));
    head.appendChild(el('span', 'sub', '@' + esc(q.handle) + ' · ' + esc(ago(q.created))));
    box.appendChild(head);
    box.appendChild(el('div', 'xtv-text', renderText(q)));
    var m = mediaEl(q, ctx);
    if (m) box.appendChild(m);
    box.setAttribute('data-xtv-id', q.id);
    // Clicking the quote text must stay a text selection. The reply icon
    // on the row is what opens the next drawer.
    box.addEventListener('click', function (e) { e.stopPropagation(); });
    return box;
  }

  // rowEl is a post in a list: avatar rail joined to the posts above and
  // below in its thread; a click opens it on top.
  function rowEl(t, ctx, up, down, last) {
    var row = el('div', 'xtv-row' + (last ? ' last' : ''));
    row.setAttribute('data-xtv-id', t.id);
    row.setAttribute('role', 'link');
    row.tabIndex = 0;
    var rail = el('div', 'xtv-rail');
    rail.appendChild(el('div', 'up' + (up ? '' : ' none')));
    rail.appendChild(avatarEl(t));
    if (down) rail.appendChild(el('div', 'down'));
    row.appendChild(rail);
    var main = el('div', 'xtv-main');
    main.appendChild(whoEl(t, false));
    var textEl = el('div', 'xtv-text', renderText(t));
    main.appendChild(textEl);
    var tr = translationEl(t, textEl);
    if (tr) main.appendChild(tr);
    var m = mediaEl(t, ctx);
    if (m) main.appendChild(m);
    if (t.quoted) main.appendChild(quoteEl(t.quoted, ctx));
    main.appendChild(actsEl(t, false, ctx));
    var f = footEl(t);
    if (f) main.appendChild(f);
    row.appendChild(main);
    // A click on the reply text is for selecting it. Only the 💬 icon
    // (button.xtv-act.open) opens the next drawer.
    row.addEventListener('click', function (e) {
      if (e.target.closest('a,video,button,img')) return;
      if (e.metaKey || e.ctrlKey) { window.open('/' + t.handle + '/status/' + t.id, '_blank'); return; }
    });
    return row;
  }

  // focalEl is the post a panel is about, large, as X shows a post's page.
  function focalEl(t, ctx) {
    var box = el('div', 'xtv-focal');
    var head = el('div', 'xtv-head');
    head.appendChild(avatarEl(t));
    var w = whoEl(t, true);
    w.style.flexDirection = 'column'; w.style.gap = '0'; w.style.alignItems = 'flex-start';
    w.style.flex = '1';
    var rp = w.querySelector('.xtv-rp');
    head.appendChild(w);
    if (rp) { rp.style.margin = '0'; head.appendChild(rp); }
    box.appendChild(head);
    if (t.replyToHandle) box.appendChild(el('div', 'xtv-reply-to', esc(W_.replyingTo) + ' <a href="/' + esc(t.replyToHandle) + '">@' + esc(t.replyToHandle) + '</a>'));
    var textEl = el('div', 'xtv-text', renderText(t));
    box.appendChild(textEl);
    var tr = translationEl(t, textEl);
    if (tr) box.appendChild(tr);
    var m = mediaEl(t, ctx);
    if (m) box.appendChild(m);
    if (t.quoted) box.appendChild(quoteEl(t.quoted, ctx));
    if (t.created) {
      var when = t.created.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + ' · ' +
        t.created.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      box.appendChild(el('div', 'xtv-when', esc(when) + (t.views ? ' · <b>' + esc(num(t.views)) + '</b> ' + esc(W_.views) : '')));
    }
    box.appendChild(actsEl(t, true, ctx));
    var f = footEl(t);
    if (f) box.appendChild(f);
    return box;
  }

  // ---- full-screen levels: a post opens over the page, its replies push on top ---------

  var layer = null;   // { root, theme, overflow }
  var sheets = [];    // open levels, bottom first: { id, el, body, pane, grab, scroll, name, from }
  var viewer = null;  // the photo viewer, when open

  // Playback that the viewer paused so it does not play together with the
  // video in the viewer. Each entry: { v, t } (the <video>, its time).
  var heldPlayback = [];
  function videoIsPlaying(v) {
    return !!(v && !v.paused && !v.ended);
  }
  // Audible: playing and not muted. A muted GIF loop is not double audio.
  function videoIsAudible(v) {
    return videoIsPlaying(v) && !v.muted && v.volume > 0;
  }
  function holdVideo(v) {
    if (!videoIsAudible(v)) return;
    for (var i = 0; i < heldPlayback.length; i++) if (heldPlayback[i].v === v) return;
    heldPlayback.push({ v: v, t: v.currentTime });
    try { v.pause(); } catch (e) {}
  }
  // Pause every playing <video> except those inside keepRoot.
  function holdOtherVideos(keepRoot) {
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (keepRoot && (v === keepRoot || (keepRoot.contains && keepRoot.contains(v)))) continue;
      holdVideo(v);
    }
  }
  function anyVideoPlaying(root) {
    if (!root) return false;
    if (root.tagName === 'VIDEO' && videoIsAudible(root)) return true;
    var vids = root.querySelectorAll ? root.querySelectorAll('video') : [];
    for (var i = 0; i < vids.length; i++) if (videoIsAudible(vids[i])) return true;
    return false;
  }
  // The viewer closed. Resume what it paused, unless a video is still
  // playing (the restored original), which would make two sounds.
  function releaseHeldPlayback() {
    var list = heldPlayback;
    heldPlayback = [];
    if (anyVideoPlaying(document)) return;
    // Resume one video only, so two held videos do not start together.
    for (var i = 0; i < list.length; i++) {
      var v = list[i].v;
      if (!v.isConnected) continue;
      try { var p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
      break;
    }
  }
  // Resume one held video (it is shown in the viewer again).
  function resumeIfHeld(root) {
    if (!root) return;
    for (var i = heldPlayback.length - 1; i >= 0; i--) {
      var v = heldPlayback[i].v;
      if (v === root || (root.contains && root.contains(v))) {
        heldPlayback.splice(i, 1);
        try { var p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
      }
    }
  }

  function crumb() {
    var top = sheets[sheets.length - 1];
    if (!top) return;
    var c = top.el.querySelector('.xtv-crumb');
    var names = sheets.map(function (x) { return x.name; }).filter(Boolean);
    c.textContent = names.length > 1 ? names.join(' › ') : '';
    c.style.display = names.length > 1 ? '' : 'none';
    syncCloseAll();
  }

  // One click closes every nested comment drawer. The button sits on the
  // right of the top bar, before the open-post icon, and only while more
  // than one drawer is open. The back arrow still closes one level.
  function syncCloseAll() {
    var many = sheets.length > 1;
    for (var i = 0; i < sheets.length; i++) {
      var b = sheets[i].el.querySelector('.xtv-close-all');
      if (b) b.hidden = !many;
    }
  }

  function skeleton() {
    var box = el('div', '');
    for (var i = 0; i < 4; i++) {
      var row = el('div', 'xtv-skel');
      row.appendChild(el('i', 'a'));
      var l = el('div', 'l');
      [38, 92, 74].forEach(function (w, j) { var b = el('i'); b.style.width = (j ? w : w) + '%'; b.style.height = j ? '12px' : '14px'; l.appendChild(b); });
      row.appendChild(l);
      box.appendChild(row);
    }
    return box;
  }

  // openSheet shows post id in a bottom drawer: it rises from below, over
  // the page or over the level under it (which steps back). Snap heights
  // are half the viewport and nearly full (100dvh - 6rem).
  function openSheet(id, from) {
    ensureStyle();
    var prev = sheets[sheets.length - 1];
    if (prev && prev.id === id) return;
    var placement = normalizePlacement(readOpt('placement', 'right'));
    var glass = readBoolOpt('glassBlur', true);
    if (!layer) {
      var th = theme();
      var root = el('div', 'xtv-layer');
      // Click the dimmed page (the layer itself, not the dialog) to close.
      root.addEventListener('pointerdown', function (e) {
        if (e.target === root) { e.preventDefault(); closeTop(); }
      });
      document.body.appendChild(root);
      layer = { root: root, theme: th, overflow: document.documentElement.style.overflow, placement: placement, glass: glass };
      document.documentElement.style.overflow = 'hidden';
    } else {
      placement = layer.placement || placement;
      glass = layer.glass;
    }
    var side = placement === 'left' || placement === 'right';
    var points = viewportSnapPoints(side ? 'x' : 'y');
    var snaps = points.list;
    var prefer = String(readOpt('defaultSnap', 'full') || 'full');
    var snapH = resolveDefaultSnap(prefer, points);
    var cls = 'xtv-dlg ' + layer.theme + (side ? ' side side-' + placement : '') + (glass ? ' glass' : '');
    var sheet = el('div', cls);
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('data-swipe-direction', placement === 'left' ? 'left' : placement === 'right' ? 'right' : 'down');
    sheet.setAttribute('data-snap-points', '');
    if (side) sheet.style.setProperty('--xtv-w', snapH + 'px');
    else sheet.style.setProperty('--xtv-h', snapH + 'px');
    if (snapH >= snaps[snaps.length - 1] - 1) sheet.setAttribute('data-expanded', '');
    var grab = el('div', 'xtv-grab');
    grab.setAttribute('aria-hidden', 'true');
    grab.appendChild(el('div', 'xtv-handle'));
    var bar = el('div', 'xtv-top');
    bar.appendChild(button('xtv-ib', I('back'), W_.close, closeTop));
    var ttl = el('div', 'xtv-ttl', '<h2>' + esc(W_.post) + '</h2>');
    ttl.appendChild(el('div', 'xtv-crumb'));
    bar.appendChild(ttl);
    var closeAllBtn = button('xtv-ib xtv-close-all', I('close'), W_.closeAll, function () { closeAll(); });
    closeAllBtn.setAttribute('aria-label', W_.closeAll);
    closeAllBtn.hidden = true;
    bar.appendChild(closeAllBtn);
    var open = el('a', 'xtv-ib', ICON.open);
    open.href = '/i/status/' + id;
    open.title = W_.open;
    open.addEventListener('click', function (e) { e.preventDefault(); closeAll(function () { location.assign(open.href); }); });
    bar.appendChild(open);
    var scroll = el('div', 'xtv-scroll');
    var col = el('div', 'xtv-col');
    var body = el('div', '');
    body.appendChild(skeleton());
    col.appendChild(body);
    scroll.appendChild(col);
    var pane = el('div', 'xtv-body');
    pane.appendChild(bar);
    pane.appendChild(scroll);
    sheet.appendChild(grab);
    sheet.appendChild(pane);
    layer.root.appendChild(sheet);
    var s = { id: id, el: sheet, body: body, pane: pane, grab: grab, scroll: scroll, name: '', from: from || null, snap: snapH, snaps: snaps, placement: placement, axis: side ? 'x' : 'y', sign: placement === 'left' ? -1 : 1 };
    sheets.push(s);
    crumb();
    bindDrawer(s);
    if (!prev) {
      layer.root.classList.add('open');
      layer.root.style.removeProperty('background-color');
    } else {
      restack(true);
    }
    rise(sheet, placement);
    fill(s, body);
  }

  function viewportSnapPoints(axis) {
    var rem = 16;
    try {
      rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    } catch (e) {}
    if (axis === 'x') {
      var vw = window.innerWidth || document.documentElement.clientWidth || 800;
      return snapPoints(vw, rem, 'x');
    }
    var vh = window.innerHeight || document.documentElement.clientHeight || 800;
    return snapPoints(vh, rem, 'y');
  }

  function viewportSnaps(axis) {
    return viewportSnapPoints(axis).list;
  }

  // rise brings a level in from its edge to its place.
  var RISE = 500, SHEET = 'cubic-bezier(.32,.72,0,1)', SETTLE = 'cubic-bezier(.22,1,.36,1)';
  function rise(sheet, placement) {
    var from = 'translate3d(0,100%,0)';
    if (placement === 'left') from = 'translate3d(-100%,0,0)';
    else if (placement === 'right') from = 'translate3d(100%,0,0)';
    anim(sheet, [{ transform: from }, { transform: 'translate3d(0,0,0) scale(1)' }], { duration: RISE, easing: SHEET });
  }
  // sink takes a level back out past its edge.
  function sink(sheet, placement) {
    var from = sheet.style.transform || 'translate3d(0,0,0) scale(1)';
    var to = 'translate3d(0,calc(100% + 2rem),0)';
    if (placement === 'left') to = 'translate3d(calc(-100% - 2rem),0,0)';
    else if (placement === 'right') to = 'translate3d(calc(100% + 2rem),0,0)';
    return anim(sheet, [{ transform: from }, { transform: to }], { duration: 360, easing: SHEET });
  }

  function scrimFor(l, k) {
    var th = l ? l.theme : 'light';
    var base = th === 'light' ? 0.28 : th === 'dim' ? 0.36 : 0.5;
    return 'rgba(0,0,0,' + (Math.round(base * k * 1000) / 1000) + ')';
  }
  // scrim: the overlay colour at opacity k (1 = open). Softer than a flat
  // black dim, with a blur on the layer, the way shadcn's overlay reads.
  function scrim(k) {
    return scrimFor(layer, k);
  }

  function setSnap(s, height, animate) {
    var axis = s.axis || 'y';
    var snaps = s.snaps || viewportSnaps(axis);
    var h = nearestSnap(height, snaps);
    s.snap = h;
    s.snaps = snaps;
    var full = snaps[snaps.length - 1];
    if (h >= full - 1) s.el.setAttribute('data-expanded', '');
    else s.el.removeAttribute('data-expanded');
    var prop = axis === 'x' ? '--xtv-w' : '--xtv-h';
    var cssProp = axis === 'x' ? 'width' : 'height';
    if (animate && !RM && s.el.animate) {
      var box = s.el.getBoundingClientRect();
      var prev = (axis === 'x' ? box.width : box.height) || h;
      s.el.style.setProperty(prop, h + 'px');
      var frames = [{}, {}];
      frames[0][cssProp] = prev + 'px';
      frames[1][cssProp] = h + 'px';
      anim(s.el, frames, { duration: 280, easing: SHEET });
    } else {
      s.el.style.setProperty(prop, h + 'px');
    }
  }

  // restack puts every drawer where the stack wants it: the front one in
  // place, the ones behind stepped back, scaled and lifted so their rounded
  // tops peek out. progress follows a swipe down of the front drawer.
  function restack(animate, progress, keepFront) {
    var n = sheets.length;
    if (!n) return;
    var front = sheets[n - 1];
    for (var i = 0; i < n; i++) {
      var s = sheets[i];
      var depth = n - 1 - i;
      var pose = stackPose(depth, s.snap, front.snap, depth ? progress : 0);
      var under = depth > 0;
      s.el.classList.toggle('under', under);
      s.el.setAttribute('aria-hidden', under ? 'true' : 'false');
      if (under) s.el.setAttribute('data-nested-drawer-open', '');
      else s.el.removeAttribute('data-nested-drawer-open');
      var next = poseTransform(pose, 0, s.axis || 'y', s.sign == null ? 1 : s.sign);
      var before = s.el.style.transform || 'translate3d(0,0,0) scale(1)';
      if (keepFront && i === n - 1) continue; // the front one is being dragged
      s.el.style.transform = next;
      s.pose = pose;
      var shown = String(Math.round(pose.content * 1000) / 1000);
      if (s.pane) s.pane.style.opacity = shown;
      if (s.grab) s.grab.style.opacity = shown;
      if (animate && before !== next) {
        anim(s.el, [{ transform: before }, { transform: next }], { duration: under ? RISE : 380, easing: SHEET });
      }
    }
  }

  // bindDrawer: swipe handle + top bar. Drag toward the outside edge to
  // dismiss / change snap. Interactive controls in the top bar are skipped
  // so back / open keep their click (pointer capture must not steal them).
  function bindDrawer(s) {
    var sheet = s.el;
    var grab = sheet.querySelector('.xtv-grab');
    var bar = sheet.querySelector('.xtv-top');
    var scroll = s.scroll;
    var axis = s.axis || 'y';
    var sign = s.sign == null ? 1 : s.sign; // left: -1 (outward = negative x)
    var drag = null;

    function clientPos(e) {
      if (axis === 'x') {
        return e.clientX != null ? e.clientX : (e.touches && e.touches[0] && e.touches[0].clientX);
      }
      return e.clientY != null ? e.clientY : (e.touches && e.touches[0] && e.touches[0].clientY);
    }
    // Map raw pointer delta into outward-positive for dismiss math.
    function outward(raw) {
      if (axis === 'x') return raw * sign;
      return raw;
    }
    function xf(off) {
      return poseTransform(null, off, axis, sign);
    }

    function onDown(e, fromScroll) {
      if (e.button != null && e.button !== 0) return;
      if (sheets[sheets.length - 1] !== s) return;
      if (viewer) return;
      if (fromScroll && scroll.scrollTop > 0) return;
      // Never capture on buttons / links — that ate the back button click.
      var t = e.target;
      if (t && t.closest && t.closest('button,a,input,textarea,select,label,[role="button"]')) return;
      var p0 = clientPos(e);
      if (p0 == null) return;
      // Capturing on pointerdown steals the drag that selects text in the
      // replies. From the scroll area, wait until the pointer has moved.
      drag = { p0: p0, x0: e.clientX, y0: e.clientY, d: 0, fromScroll: !!fromScroll, pid: e.pointerId, moved: false, captured: false };
      if (!fromScroll) {
        sheet.setAttribute('data-swiping', '');
        try { if (e.pointerId != null) sheet.setPointerCapture(e.pointerId); drag.captured = true; } catch (err) {}
      }
    }
    function onMove(e) {
      if (!drag) return;
      var sel = window.getSelection && window.getSelection();
      if (sel && !sel.isCollapsed && String(sel).length) {
        drag = null;
        sheet.removeAttribute('data-swiping');
        return;
      }
      var p = clientPos(e);
      if (p == null) return;
      var raw = p - drag.p0;
      var out = outward(raw);
      if (drag.fromScroll && out < 0) { out = 0; }
      if (drag.fromScroll && !drag.captured) {
        var dx = (e.clientX != null ? e.clientX : drag.x0) - drag.x0;
        var dy = (e.clientY != null ? e.clientY : drag.y0) - drag.y0;
        // Horizontal drags are text selection. Only a clear downward swipe
        // starts moving the drawer.
        if (Math.abs(dx) > Math.abs(dy) || out < 8) return;
        sheet.setAttribute('data-swiping', '');
        try { if (drag.pid != null) sheet.setPointerCapture(drag.pid); drag.captured = true; } catch (err) {}
      }
      drag.d = out;
      drag.moved = drag.moved || Math.abs(out) > 4;
      var off = dragOffset(out);
      sheet.style.transform = xf(off);
      var prog = Math.min(1, Math.max(0, off) / (s.snap || 400));
      if (sheets.length > 1) restack(false, prog, true);
      if (layer && sheets[0] === s) {
        layer.root.style.setProperty('--xtv-scrim-k', String(Math.max(0.35, 1 - prog)));
      }
      if (e.cancelable) e.preventDefault();
    }
    function onUp() {
      if (!drag) return;
      var d = drag.d;
      var lastOff = dragOffset(d);
      drag = null;
      sheet.removeAttribute('data-swiping');
      var box = sheet.getBoundingClientRect();
      var h = s.snap || (axis === 'x' ? box.width : box.height);
      if (shouldDismiss(d, h)) {
        sheet.style.transform = xf(lastOff);
        closeTop();
        return;
      }
      var projected = h - d;
      setSnap(s, projected, true);
      sheet.style.transform = xf(0);
      anim(sheet, [{ transform: xf(lastOff) }, { transform: xf(0) }], { duration: 420, easing: SETTLE });
      if (sheets.length > 1) restack(true, 0);
      if (layer && sheets.length === 1) layer.root.style.removeProperty('--xtv-scrim-k');
    }

    function ptrDown(e) { onDown(e, false); }
    function ptrDownScroll(e) {
      if (axis !== 'y') return;
      if (scroll.scrollTop > 0) return;
      onDown(e, true);
    }
    [grab, bar].forEach(function (node) {
      if (!node) return;
      node.addEventListener('pointerdown', ptrDown);
    });
    scroll.addEventListener('pointerdown', ptrDownScroll);
    sheet.addEventListener('pointermove', onMove);
    sheet.addEventListener('pointerup', onUp);
    sheet.addEventListener('pointercancel', onUp);
  }

  function foldParent(row) {
    var wrap = el('div', 'xtv-fold folded');
    var btn = button('xtv-fold-btn', esc(W_.showParent), '', function () {
      var folded = wrap.classList.toggle('folded');
      btn.setAttribute('aria-expanded', folded ? 'false' : 'true');
      btn.textContent = folded ? W_.showParent : W_.hideParent;
    });
    btn.setAttribute('aria-expanded', 'false');
    wrap.appendChild(btn);
    wrap.appendChild(row);
    return wrap;
  }

  // fill loads a panel: the post it answers, the post, "Replies", the
  // replies (each with its own 💬 N), and the end mark.
  function fill(s, scroll) {
    var shots = [];
    var ctx = {
      open: function (id) { openSheet(id); },
      photo: function (url, from, origin) { var i = shots.length; shots.push({ url: url, from: from, origin: origin || null }); return i; },
      viewer: function (i, thumb) { openViewer(shots, i, thumb); }
    };
    load(s.id).then(function (d) {
      if (sheets.indexOf(s) < 0) return;
      scroll.innerHTML = '';
      if (!d.focal) { failed(scroll, s.id); return; }
      s.name = d.focal.name || '@' + d.focal.handle;
      crumb();
      var parent = d.ancestors[d.ancestors.length - 1];
      if (parent) {
        var prow = rowEl(parent, ctx, false, true, false);
        // A reply drawer should open on that reply, not on the post above it.
        // Keep the earlier post folded until the reader asks for it.
        scroll.appendChild(foldParent(prow));
      }
      scroll.appendChild(focalEl(d.focal, ctx));
      var head = el('div', 'xtv-div', esc(W_.repliesHead));
      if (d.focal.replies) head.appendChild(el('span', 'n', esc(num(d.focal.replies))));
      scroll.appendChild(head);
      var list = el('div', '');
      scroll.appendChild(list);
      renderThreads(list, d.threads, ctx);
      tail(list, s.id, d.cursor, ctx, !d.threads.length);
      anim(scroll, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: EASE });
    }, function () {
      if (sheets.indexOf(s) < 0) return;
      scroll.innerHTML = '';
      failed(scroll, s.id);
    });
  }

  function renderThreads(list, threads, ctx) {
    threads.forEach(function (th) {
      th.forEach(function (t, i) {
        list.appendChild(rowEl(t, ctx, i > 0, i < th.length - 1, i === th.length - 1));
      });
    });
  }

  // tail is "Show more replies" while there are more, then the end mark.
  function tail(list, id, cursor, ctx, empty) {
    if (!cursor) {
      list.appendChild(el('div', empty ? 'xtv-msg' : 'xtv-end', esc(empty ? W_.none : W_.end)));
      return;
    }
    var b = button('xtv-more', esc(W_.more), '', function () {
      b.disabled = true;
      b.innerHTML = '<div class="xtv-spin" style="margin:0 auto;width:20px;height:20px"></div>';
      fetchDetail(id, cursor).then(function (p) {
        b.remove();
        var before = list.children.length;
        renderThreads(list, p.threads, ctx);
        for (var k = before; k < list.children.length; k++) {
          anim(list.children[k], [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: Math.min(k - before, 10) * 30, easing: EASE, fill: 'backwards' });
        }
        tail(list, id, p.cursor && p.cursor !== cursor ? p.cursor : '', ctx, false);
      }, function () { b.remove(); tail(list, id, '', ctx, false); });
    });
    list.appendChild(b);
  }

  function failed(scroll, id) {
    var m = el('div', 'xtv-msg', esc(W_.failed) + '<br>');
    var a = el('a', '', esc(W_.openInstead));
    a.href = '/i/status/' + id;
    a.addEventListener('click', function () { closeAll(); });
    m.appendChild(a);
    scroll.appendChild(m);
  }

  function closeTop() {
    if (viewer) { closeViewer(); return; }
    var s = sheets.pop();
    if (!s) return;
    var place = s.placement || (layer && layer.placement) || 'right';
    if (sheets.length) {
      restack(true, 0);
      crumb();
      sink(s.el, place).finished.then(function () { s.el.remove(); });
      return;
    }
    var l = layer;
    layer = null;
    document.documentElement.style.overflow = l.overflow;
    l.root.classList.remove('open');
    var a = sink(s.el, place);
    l.root.style.setProperty('--xtv-scrim-k', '0');
    l.root.style.pointerEvents = 'none';
    a.finished.then(function () { l.root.remove(); });
  }
  // closeAll fades every level out at once, then runs then.
  function closeAll(then) {
    if (viewer) {
      if (viewer.releaseAdopted) viewer.releaseAdopted();
      viewer.remove(); viewer = null;
      document.removeEventListener('touchmove', onLightTouchMove, { capture: true });
      unlockPageScroll();
      releaseHeldPlayback();
    }
    if (!layer) { if (then) then(); return; }
    var l = layer;
    layer = null;
    sheets = [];
    document.documentElement.style.overflow = l.overflow;
    l.root.classList.remove('open');
    l.root.style.pointerEvents = 'none';
    anim(l.root, [{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: EASE_OUT }).finished.then(function () {
      l.root.remove();
      if (then) then();
    });
  }

  // ---- photos zoom out of their thumbnail, over the levels ---------------------------

  // Media cells of an X post, in page order. X puts each photo and each
  // video of a post in its own [data-testid="tweetPhoto"] cell; a video's
  // cell holds [data-testid="videoPlayer"] and a <video poster>. A video
  // player outside any tweetPhoto cell counts as a cell of its own.
  var MEDIA_CELL = '[data-testid="tweetPhoto"], [data-testid="videoPlayer"]';
  function mediaCellsOf(art) {
    var nodes = art.querySelectorAll(MEDIA_CELL);
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      // A quoted post can be an <article> inside this one. Its media is not
      // this post's media.
      if (n.closest('article') !== art) continue;
      var up = n.parentElement && n.parentElement.closest(MEDIA_CELL);
      if (up && art.contains(up)) continue;
      out.push(n);
    }
    return out;
  }
  function cellIsVideo(cell) {
    var V = 'video, [data-testid="videoPlayer"], [data-testid="videoComponent"]';
    return !!(cell.matches(V) || cell.querySelector(V));
  }
  function bgImageOf(node) {
    var st = (node && node.getAttribute && node.getAttribute('style')) || '';
    var m = /background-image:\s*url\((['"]?)([^'")]+)\1\)/i.exec(st);
    return m ? m[2] : '';
  }
  function usableImageUrl(url) {
    var u = mediaUrlOf(url || '');
    return u && !/^blob:/i.test(u) ? u : '';
  }
  // cellPoster is the still image of a cell: the photo, or a video's poster.
  function cellPoster(cell) {
    var v = cell.tagName === 'VIDEO' ? cell : cell.querySelector('video'); 
    var u = v && usableImageUrl(v.getAttribute('poster') || v.poster || '');
    if (u) return u;
    var imgs = cell.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) {
      u = usableImageUrl(imgs[i].currentSrc || imgs[i].getAttribute('src') || '');
      if (u) return u;
    }
    u = usableImageUrl(bgImageOf(cell));
    if (u) return u;
    var bgs = cell.querySelectorAll('[style*="background-image"]');
    for (i = 0; i < bgs.length; i++) {
      u = usableImageUrl(bgImageOf(bgs[i]));
      if (u) return u;
    }
    return '';
  }
  function cellVideoFile(cell) {
    var v = cell.tagName === 'VIDEO' ? cell : cell.querySelector('video'); 
    if (!v) return '';
    var src = v.currentSrc || v.getAttribute('src') || '';
    if (isFileVideoUrl(src)) return src;
    var ss = v.querySelectorAll('source');
    for (var i = 0; i < ss.length; i++) {
      src = ss[i].getAttribute('src') || '';
      if (isFileVideoUrl(src) && /\.mp4(\?|$)/i.test(src)) return src;
    }
    return '';
  }

  // videoFromReact reads a playable file off the video cell's React props.
  // Timeline video elements use blob: MSE, but the props often still hold
  // video_info.variants with an mp4.
  function videoFromReact(cell) {
    var node = cell;
    var hops = 0;
    while (node && hops < 6) {
      var keys = Object.keys(node);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (k.indexOf('__reactProps$') !== 0 && k.indexOf('__reactFiber$') !== 0) continue;
        var found = videoInObject(node[k], 0, []);
        if (found) return found;
      }
      node = node.parentElement;
      hops++;
    }
    return '';
  }
  function videoInObject(o, depth, seen) {
    if (!o || typeof o !== 'object' || depth > 6) return '';
    if (seen.indexOf(o) >= 0) return '';
    seen.push(o);
    if (o.video_info && o.video_info.variants) {
      var u = bestVideo(o);
      if (isFileVideoUrl(u)) return u;
    }
    var keys = Object.keys(o);
    for (var i = 0; i < keys.length && i < 40; i++) {
      var k = keys[i];
      if (k === 'return' || k === 'child' || k === 'sibling' || k === 'stateNode' || k === 'alternate' || k === '_owner' || k === 'ref') continue;
      var v = o[k];
      if (v && typeof v === 'object') {
        var found = videoInObject(v, depth + 1, seen);
        if (found) return found;
      }
    }
    return '';
  }

  // posterFromReact: the DOM often has no <video poster> or poster img;
  // the media_url_https still sits in the cell's React props.
  function posterFromReact(cell) {
    var node = cell, hops = 0;
    while (node && hops < 6) {
      var keys = Object.keys(node);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (k.indexOf('__reactProps$') !== 0 && k.indexOf('__reactFiber$') !== 0) continue;
        var found = imageInObject(node[k], 0, []);
        if (found) return found;
      }
      node = node.parentElement; hops++;
    }
    return '';
  }
  function imageInObject(o, depth, seen) {
    if (!o || typeof o !== 'object' || depth > 6) return '';
    if (seen.indexOf(o) >= 0) return '';
    seen.push(o);
    var direct = o.media_url_https || o.preview_image_url || o.poster_url || '';
    if (typeof direct === 'string' && /pbs\.twimg\.com\/(media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//.test(direct)) return usableImageUrl(direct);
    var keys = Object.keys(o);
    for (var i = 0; i < keys.length && i < 40; i++) {
      var k = keys[i];
      if (k === 'return' || k === 'child' || k === 'sibling' || k === 'stateNode' || k === 'alternate' || k === '_owner' || k === 'ref') continue;
      var v = o[k];
      if (v && typeof v === 'object') {
        var found = imageInObject(v, depth + 1, seen);
        if (found) return found;
      }
    }
    return '';
  }

  // tweetIn finds a post by id in a parsed TweetDetail answer.
  function tweetIn(d, id) {
    if (!d) return null;
    var all = [];
    if (d.focal) all.push(d.focal);
    (d.ancestors || []).forEach(function (t) { all.push(t); });
    (d.threads || []).forEach(function (th) { th.forEach(function (t) { all.push(t); }); });
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === id) return all[i];
      if (all[i].quoted && all[i].quoted.id === id) return all[i].quoted;
    }
    return null;
  }
  // videoForShot picks the playable URL of a video shot from the post's
  // media list: by the poster / thumbnail id, else by its position when
  // the DOM and the API list the same number of media.
  function videoForShot(media, shot, index, sameCount) {
    var stem = mediaStemOf(shot.url);
    var i;
    if (stem) {
      for (i = 0; i < media.length; i++) {
        if (media[i].video && mediaStemOf(media[i].url) === stem) return media[i].video;
      }
    }
    if (sameCount && media[index] && media[index].video) return media[index].video;
    return '';
  }

  // From an X timeline/status article: collect the post's media (photos and
  // videos, in page order) and open the soft glass viewer on the one that
  // was clicked (not X's /photo or /video page). clicked is the media cell
  // or an a[href*="/photo/"] / a[href*="/video/"].
  function openPhotosFromArticle(art, clicked) {
    if (!art) return false;
    // postOf walks to the outermost article, but the media cells belong to
    // the innermost article around the click; mediaCellsOf(outermost)
    // filters them all out (closest article !== outermost), leaving one
    // fallback shot and no rail/nav on multi-media posts.
    var scope = (clicked && clicked.closest && clicked.closest('article')) || art;
    var id = articleStatus(scope) || articleStatus(art);
    var cells = mediaCellsOf(scope);
    if (!cells.length && scope !== art) cells = mediaCellsOf(art);
    var shots = [];
    cells.forEach(function (cell) {
      var video = cellIsVideo(cell);
      var file = video ? cellVideoFile(cell) : '';
      if (video && !file) {
        try { file = videoFromReact(cell); } catch (e) { file = ''; }
      }
      var player = null;
      if (video) {
        player = (cell.matches && cell.matches('[data-testid="videoPlayer"]')) ? cell : cell.querySelector('[data-testid="videoPlayer"]');
      }
      shots.push({ url: cellPoster(cell) || (video ? posterFromReact(cell) : ''), from: id, video: file, isVideo: video, origin: cell.querySelector('img') || cell.querySelector('video') || cell, player: player });
    });
    // X may wrap a whole media grid (photos, or video + photo) in one
    // tweetPhoto cell, leaving one shot and no thumbnail rail / prev-next.
    // Rebuild shots from every distinct media item in the article, in DOM
    // order, when that finds more than the cells did.
    {
      var mediaShots = [], seenStems = {};
      var mediaNodes = scope.querySelectorAll('[data-testid="videoPlayer"], [data-testid="videoComponent"], video, [data-testid="tweetPhoto"] img, a[href*="/photo/"] img, img[src*="pbs.twimg.com/media/"]'); 
      // Quoted-post media sits in a nested article; it is not this post's.
      if (scope.tagName === 'ARTICLE') {
        mediaNodes = Array.prototype.filter.call(mediaNodes, function (node) {
          return node.closest('article') === scope;
        });
      }
      for (var pi = 0; pi < mediaNodes.length; pi++) {
        var node = mediaNodes[pi];
        var testid = node.getAttribute && node.getAttribute('data-testid');
        if (node.tagName === 'VIDEO' || testid === 'videoPlayer' || testid === 'videoComponent') {
          var playerNode = (node.closest && node.closest('[data-testid="videoPlayer"]')) || node;
          // X sometimes puts the controls beside videoComponent, not inside
          // it: adopting only the component leaves a blank stage. Climb to
          // the widest wrapper holding this one video and no photo link.
          while (playerNode.parentElement && playerNode.parentElement !== scope && playerNode.parentElement.tagName !== 'ARTICLE' && !playerNode.parentElement.querySelector('a[href*="/photo/"]') && playerNode.parentElement.querySelectorAll('video').length === 1) playerNode = playerNode.parentElement;
          if (mediaShots.some(function (sh) { return sh.player && (sh.player === playerNode || sh.player.contains(playerNode) || playerNode.contains(sh.player)); })) continue;
          var vfile = cellVideoFile(playerNode);
          if (!vfile) { try { vfile = videoFromReact(playerNode); } catch (e) { vfile = ''; } }
          mediaShots.push({ url: cellPoster(playerNode) || posterFromReact(playerNode), from: id, video: vfile, isVideo: true, origin: playerNode.querySelector ? (playerNode.querySelector('video') || playerNode.querySelector('img') || playerNode) : playerNode, player: playerNode });
          continue;
        }
        // A video's poster img is not a separate photo shot.
        if (node.closest && node.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"]')) continue;
        var purl = usableImageUrl(node.currentSrc || node.getAttribute('src') || '');
        var stem = mediaStemOf(purl) || purl;
        if (!purl || seenStems[stem]) continue;
        seenStems[stem] = true;
        mediaShots.push({ url: purl, from: id, video: '', isVideo: false, origin: node, player: null });
      }
      if (mediaShots.length > shots.length) shots = mediaShots;
    }
    if (!shots.length) {
      var n = (clicked && clicked.tagName === 'IMG') ? clicked : (clicked && clicked.querySelector && clicked.querySelector('img'));
      var one = n && usableImageUrl(n.currentSrc || n.src || '');
      if (one) shots.push({ url: one, from: id, video: '', isVideo: false });
    }
    if (!shots.length) return false;
    // Which cell was clicked: by the DOM first, then by the /photo/N or
    // /video/N link.
    var at = -1;
    if (clicked && clicked.tagName === 'IMG') {
      var clickedStem = mediaStemOf(usableImageUrl(clicked.currentSrc || clicked.src || ''));
      for (var si = 0; si < shots.length; si++) {
        if (shots[si].origin === clicked || (clickedStem && mediaStemOf(shots[si].url) === clickedStem)) { at = si; break; }
      }
    }
    var cell = clicked && clicked.closest ? clicked.closest(MEDIA_CELL) : null;
    if (at < 0 && cell) {
      for (var i = 0; i < cells.length; i++) {
        // cells are the outermost media cells, so the clicked cell is one of
        // them or sits inside one of them.
        if (cells[i] === cell || cells[i].contains(cell)) { at = i; break; }
      }
    }
    var link = clicked && clicked.closest ? clicked.closest('a[href*="/photo/"], a[href*="/video/"]') : null;
    var href = (link && link.getAttribute('href')) || '';
    if (!href && clicked && clicked.getAttribute) href = clicked.getAttribute('href') || '';
    if (at < 0) at = mediaIndexFromHref(href);
    if (at < 0 || at >= shots.length) at = 0;
    var thumb = null;
    var tc = cells[at] || cell;
    if (tc) thumb = tc.querySelector('img') || tc.querySelector('video') || tc;
    if (clicked && clicked.tagName === 'IMG') thumb = clicked;
    // API media is the source of truth for shots (count, order, posters,
    // video files); DOM shots only supply the adopted player / origin.
    // Reconcile by media stem, falling back to index.
    function reconcile(media) {
      if (!media || !media.length) return;
      var byStem = {};
      shots.forEach(function (sh) { var s = mediaStemOf(sh.url); if (s) byStem[s] = sh; });
      var next = media.map(function (m, k) {
        var old = byStem[mediaStemOf(m.url)] || shots[k] || {};
        return { url: mediaUrlOf(m.url) || old.url || '', from: id,
          video: (m.video && isFileVideoUrl(m.video)) ? m.video : (old.video || ''),
          isVideo: m.type !== 'photo', origin: old.origin || null, player: old.player || null };
      });
      shots.splice.apply(shots, [0, shots.length].concat(next));
      if (window.localStorage && localStorage.getItem('xtv-debug')) console.log('[xtv] shots', shots.map(function (s) { return (s.isVideo ? 'video' : 'photo') + ':' + (mediaStemOf(s.url) || s.url); }));
    }
    if (id && cache[id]) { var ct = tweetIn(cache[id], id); if (ct) reconcile(ct.media); }
    if (at >= shots.length) at = 0;
    ensureStyle();
    openViewer(shots, at, thumb);
    if (id && (tpl || cache[id])) {
      load(id).then(function (d) {
        var t = tweetIn(d, id);
        if (!t) return;
        reconcile(t.media);
        if (viewer && viewer.refresh) viewer.refresh();
      }, function () {});
    }
    return true;
  }

  var lightScrollY = 0, lightScrollLocked = false;
  // Do not restyle html/body. position:fixed on body shifts the page behind
  // the viewer. Block the scroll gestures instead, and snap back if the
  // page still moves (scrollbar drag).
  function onLightWheelBlock(e) {
    if (!lightScrollLocked) return;
    if (viewer && viewer.contains(e.target)) return;
    if (e.cancelable) e.preventDefault();
  }
  function onLightScrollSnap() {
    if (!lightScrollLocked) return;
    var y = window.scrollY || window.pageYOffset || 0;
    if (y !== lightScrollY) window.scrollTo(0, lightScrollY);
  }
  function lockPageScroll() {
    if (lightScrollLocked) return;
    lightScrollLocked = true;
    lightScrollY = window.scrollY || window.pageYOffset || 0;
    document.addEventListener('wheel', onLightWheelBlock, { capture: true, passive: false });
    window.addEventListener('scroll', onLightScrollSnap, { capture: true });
  }
  function unlockPageScroll() {
    if (!lightScrollLocked) return;
    lightScrollLocked = false;
    document.removeEventListener('wheel', onLightWheelBlock, { capture: true });
    window.removeEventListener('scroll', onLightScrollSnap, { capture: true });
  }
  function onLightTouchMove(e) {
    if (!viewer) return;
    if (e.target && viewer.contains(e.target) && e.target.closest && e.target.closest('.stage')) return;
    e.preventDefault();
  }

  function closeViewer() {
    var v = viewer;
    viewer = null;
    document.removeEventListener('touchmove', onLightTouchMove, { capture: true });
    if (!v) { unlockPageScroll(); return; }
    // Pausing a <video> can blank its frame in WebKit, and video-ready hides
    // the poster. Put the poster back before pausing, or the close is a black screen.
    if (v.restorePoster) v.restorePoster();
    if (v.stopMedia) v.stopMedia();
    if (v.cleanup) v.cleanup();
    v.style.pointerEvents = 'none';
    var finish = function () {
      unlockPageScroll();
      // Put X's player back in the post before the viewer is removed.
      if (v.releaseAdopted) v.releaseAdopted();
      if (v.parentNode) v.remove();
      releaseHeldPlayback();
    };
    // Reverse of the open: the picture shrinks back to its thumbnail while
    // the glass backdrop clears. A plain opacity fade on the lightbox is
    // easy to miss, and Safari keeps backdrop-filter painted until removal.
    if (v.animateClose) v.animateClose().then(finish, finish);
    else anim(v, [{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing: EASE_OUT }).finished.then(finish);
  }

  function openViewer(shots, at, thumb) {
    if (!shots.length) return;
    var box = el('div', 'xtv-light');
    var stage = el('div', 'stage');
    var img = document.createElement('img');
    img.alt = W_.photo;
    stage.appendChild(img);
    var vid = document.createElement('video');
    // No native controls: Safari draws them on an empty box before the
    // first frame, and its bar can be missing. Our own bar (.vbar) below.
    vid.controls = false;
    vid.removeAttribute('controls');
    vid.playsInline = true;
    vid.setAttribute('playsinline', '');
    vid.preload = 'auto';
    vid.style.display = 'none';
    stage.appendChild(vid);
    box.appendChild(stage);
    // The X video player shown in the viewer, moved here from the post so
    // the viewer uses X's own player and its own controls (no second copy).
    var adopted = null;
    function playerForShot(shot) {
      if (!shot || !(shot.isVideo || shot.video)) return null;
      var pl = (shot.player && shot.player.isConnected) ? shot.player : null;
      if (!pl && shot.origin && shot.origin.closest) pl = shot.origin.closest('[data-testid="videoPlayer"]');
      if (!pl || (box.contains(pl) && !(adopted && adopted.node === pl))) return null;
      // Multi-media grids: controls sit beside videoPlayer/videoComponent,
      // not inside it. Climb to the widest wrapper holding this one video
      // and no photo link, or the adopted stage shows no controls.
      while (pl.parentElement && !box.contains(pl.parentElement) && pl.parentElement.tagName !== 'ARTICLE' && !pl.parentElement.querySelector('a[href*="/photo/"]') && pl.parentElement.querySelectorAll('video').length === 1) pl = pl.parentElement;
      return pl;
    }
    function fitAdopted() {
      if (!adopted) return;
      var sw = stage.clientWidth, sh = stage.clientHeight;
      if (!sw || !sh) return;
      var aspect = adopted.aspect || 16 / 9;
      var w = sw, h = w / aspect;
      if (h > sh) { h = sh; w = h * aspect; }
      adopted.node.style.width = Math.round(w) + 'px';
      adopted.node.style.height = Math.round(h) + 'px';
      adopted.node.style.maxWidth = '100%';
      adopted.node.style.maxHeight = '100%';
    }
    // Put the X player back where it was. pauseIfPlaying: the viewer stays
    // open on another item, so pause this player if it plays (held, resumed
    // when it is shown again or when the viewer closes).
    function releaseAdopted(pauseIfPlaying) {
      if (!adopted) return;
      var a = adopted;
      adopted = null;
      stage.classList.remove('xtv-adopted-on');
      a.node.classList.remove('xtv-adopted');
      if (pauseIfPlaying) {
        var vs = a.node.tagName === 'VIDEO' ? [a.node] : a.node.querySelectorAll('video');
        for (var i = 0; i < vs.length; i++) holdVideo(vs[i]);
      }
      if (a.style == null) a.node.removeAttribute('style');
      else a.node.setAttribute('style', a.style);
      if (a.placeholder && a.placeholder.parentNode) {
        a.placeholder.parentNode.insertBefore(a.node, a.placeholder);
        a.placeholder.remove();
      } else if (a.parent && a.parent.isConnected) {
        if (a.next && a.next.parentNode === a.parent) a.parent.insertBefore(a.node, a.next);
        else a.parent.appendChild(a.node);
      }
    }
    function adoptPlayer(player) {
      if (!player) return false;
      if (adopted && adopted.node === player) {
        resumeIfHeld(player);
        fitAdopted();
        return true;
      }
      releaseAdopted(true);
      var parent = player.parentNode;
      if (!parent) return false;
      var rect = player.getBoundingClientRect();
      var ph = document.createElement('div');
      ph.setAttribute('data-xtv-player-slot', '');
      if (rect.width) ph.style.width = rect.width + 'px';
      if (rect.height) ph.style.height = rect.height + 'px';
      var next = player.nextSibling;
      parent.insertBefore(ph, player);
      var style = player.getAttribute('style');
      stage.appendChild(player);
      adopted = {
        node: player, parent: parent, next: next, placeholder: ph, style: style,
        aspect: rect.width && rect.height ? rect.width / rect.height : 16 / 9
      };
      player.classList.add('xtv-adopted');
      stage.classList.add('xtv-adopted-on');
      try { vid.pause(); } catch (e) {}
      // Timeline autoplay is muted; in the viewer the user asked for sound.
      var avs = player.tagName === 'VIDEO' ? [player] : player.querySelectorAll('video');
      for (var ai = 0; ai < avs.length; ai++) { avs[ai].muted = false; if (!avs[ai].volume) avs[ai].volume = 1; }
      resumeIfHeld(player);
      holdOtherVideos(player);
      fitAdopted();
      return true;
    }
    box.adoptedNode = function () { return adopted ? adopted.node : null; };
    box.releaseAdopted = function () { releaseAdopted(false); };

    box.stopMedia = function () {
      // The adopted X player is the original: leave its playback as it is.
      if (adopted) return;
      try { vid.pause(); } catch (e) {}
    };
    box.restorePoster = function () {
      if (adopted) return;
      img.style.transition = 'none';
      vid.style.transition = 'none';
      stage.classList.remove('video-ready');
      vid.controls = false;
      vid.style.opacity = '0';
      vid.style.visibility = 'hidden';
      img.style.opacity = '1';
      img.style.display = '';
    };
    box.appendChild(button('lb x', I('close'), W_.close, closeViewer));
    var topLeft = el('div', 'tl');
    box.appendChild(topLeft);
    var ct = el('div', 'ct');
    var many = shots.length > 1;
    var rail = null, thumbs = [];
    if (many) {
      box.classList.add('has-rail');
      topLeft.appendChild(ct);
      box.appendChild(button('lb p', ICON.prev, '', function () { go(-1); }));
      box.appendChild(button('lb nx', ICON.next, '', function () { go(1); }));
      rail = el('div', 'rail');
      rail.setAttribute('role', 'list');
      shots.forEach(function (shot, i) {
        var th = document.createElement('button');
        th.type = 'button';
        th.className = 'th' + (i === at ? ' on' : '');
        th.setAttribute('role', 'listitem');
        th.setAttribute('aria-label', (i + 1) + ' / ' + shots.length);
        var tip = document.createElement('img');
        tip.alt = '';
        tip.loading = 'lazy';
        if (shot.url) {
          tip.addEventListener('error', function () {
            // name=thumb is not valid for every poster host; retry plain.
            if (tip.src !== shot.url) tip.src = shot.url;
          });
          tip.src = sized(shot.url, 'thumb');
        }
        th.appendChild(tip);
        if (shot.isVideo || shot.video) th.classList.add('vid');
        th.addEventListener('click', function (e) {
          e.stopPropagation();
          if (i === at) return;
          showAt(i, i > at ? 1 : -1);
        });
        rail.appendChild(th);
        thumbs.push(th);
      });
      box.appendChild(rail);
    }
    var goBtn = button('go', esc(W_.goTo), '', function () {
      var id = shots[at].from;
      closeViewer();
      goTo(id);
    });
    box.appendChild(goBtn);

    // Zoom controls: visible - / % / + for photos and videos.
    var ZI = {
      in: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5M11 8v6M8 11h6"/></svg>',
      out: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5M8 11h6"/></svg>'
    };
    var zoomBar = el('div', 'zoom');
    var zoomOutBtn = button('', ZI.out, W_.zoomOut, function () { stepZoom(1 / 1.4); });
    var zoomLabel = button('zl', '100%', W_.zoomReset, function () { resetZoom(); });
    var zoomInBtn = button('', ZI.in, W_.zoomIn, function () { stepZoom(1.4); });
    [zoomOutBtn, zoomLabel, zoomInBtn].forEach(function (b) { b.setAttribute('aria-label', b.title); zoomBar.appendChild(b); });
    topLeft.appendChild(zoomBar);

    // Video control bar: play/pause, scrubber, time, mute, volume. Always
    // there for a video, so playback never depends on native controls.
    var VI = {
      play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>',
      pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
      vol: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
      muted: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>'
    };
    var vbar = el('div', 'vbar');
    vbar.hidden = true;
    var playBtn = button('', VI.play, W_.play, function () {
      if (vid.paused || vid.ended) { var p = vid.play(); if (p && p.catch) p.catch(function () {}); }
      else vid.pause();
    });
    var curT = el('span', 'vt', '0:00');
    var seek = document.createElement('input');
    seek.type = 'range'; seek.min = '0'; seek.max = '1000'; seek.step = '1'; seek.value = '0';
    seek.className = 'vseek';
    seek.setAttribute('aria-label', W_.seek);
    var durT = el('span', 'vt vtime-d', '0:00');
    var muteBtn = button('', VI.vol, W_.mute, function () {
      vid.muted = !vid.muted;
      if (!vid.muted && vid.volume === 0) vid.volume = 1;
      syncVbar();
    });
    var vol = document.createElement('input');
    vol.type = 'range'; vol.min = '0'; vol.max = '1'; vol.step = '0.02'; vol.value = '1';
    vol.className = 'vvol';
    vol.setAttribute('aria-label', W_.volume);
    var vgroup = el('div', 'vgroup');
    vgroup.appendChild(muteBtn);
    vgroup.appendChild(vol);
    [playBtn, curT, seek, durT, vgroup].forEach(function (n) { vbar.appendChild(n); });
    box.appendChild(vbar);
    function fmtTime(x) {
      if (!isFinite(x) || x < 0) x = 0;
      x = Math.floor(x);
      var h = Math.floor(x / 3600), m = Math.floor((x % 3600) / 60), s = x % 60;
      return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
    }
    var seeking = false;
    function syncVbar() {
      var playing = !vid.paused && !vid.ended;
      playBtn.innerHTML = playing ? VI.pause : VI.play;
      playBtn.title = playing ? W_.pause : W_.play;
      playBtn.setAttribute('aria-label', playBtn.title);
      var d = vid.duration, c = vid.currentTime;
      if (!seeking) {
        var pct = d > 0 && isFinite(d) ? Math.min(1000, Math.round(c / d * 1000)) : 0;
        seek.value = String(pct);
        seek.style.setProperty('--p', (pct / 10) + '%');
      }
      curT.textContent = fmtTime(c);
      durT.textContent = fmtTime(d);
      var muted = vid.muted || vid.volume === 0;
      muteBtn.innerHTML = muted ? VI.muted : VI.vol;
      muteBtn.title = muted ? W_.unmute : W_.mute;
      muteBtn.setAttribute('aria-label', muteBtn.title);
      var v = muted ? 0 : vid.volume;
      vol.value = String(v);
      vol.style.setProperty('--p', (v * 100) + '%');
    }
    seek.addEventListener('input', function () {
      seeking = true;
      var d = vid.duration;
      var pct = +seek.value / 1000;
      seek.style.setProperty('--p', (pct * 100) + '%');
      if (d > 0 && isFinite(d)) { try { vid.currentTime = pct * d; } catch (e) {} }
      curT.textContent = fmtTime(vid.currentTime);
    });
    function endSeek() { seeking = false; syncVbar(); }
    seek.addEventListener('change', endSeek);
    seek.addEventListener('pointerup', endSeek);
    vol.addEventListener('input', function () {
      vid.volume = Math.max(0, Math.min(1, +vol.value));
      vid.muted = vid.volume === 0;
      syncVbar();
    });
    ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'loadedmetadata', 'volumechange'].forEach(function (ev) {
      vid.addEventListener(ev, syncVbar);
    });
    // Put the bar at the bottom of the picture, inside it. Zoom and pan
    // move the picture, so use its unscaled box: the bar stays put and is
    // never scaled. It stays above the thumbnail rail.
    function placeVbar() {
      if (vbar.hidden) return;
      var media = (stage.classList.contains('video-ready') && vid.style.display !== 'none' && vid.clientHeight) ? vid : img;
      var br = box.getBoundingClientRect();
      var sr = stage.getBoundingClientRect();
      // Unscaled layout box. Zoom and pan must not move the control bar,
      // and the bar sits in the gap under the picture, not on top of it.
      var picBottom = sr.top + sr.height / 2 + media.clientHeight / 2;
      var picLeft = sr.left + sr.width / 2 - media.clientWidth / 2;
      var picRight = sr.left + sr.width / 2 + media.clientWidth / 2;
      var gapTop = picBottom + 8;
      var gapBottom = br.bottom - 10;
      if (rail) gapBottom = Math.min(gapBottom, rail.getBoundingClientRect().top - 10);
      var barH = vbar.offsetHeight || 46;
      var avail = gapBottom - gapTop;
      var barTop;
      if (avail >= barH) barTop = gapTop + (avail - barH) / 2;
      else barTop = gapBottom - barH;
      var b = br.bottom - (barTop + barH);
      vbar.style.bottom = Math.max(8, b) + 'px';
      var visW = Math.min(picRight, sr.right) - Math.max(picLeft, sr.left);
      var w = Math.min(560, Math.max(220, visW - 24));
      vbar.style.width = w + 'px';
      var centre = (Math.max(picLeft, sr.left) + Math.min(picRight, sr.right)) / 2 - br.left;
      vbar.style.left = centre + 'px';
    }

    var scale = 1, tx = 0, ty = 0, minScale = 0.25, maxScale = 4;
    function zoomTargets() { var t = [img, vid]; if (adopted) t.push(adopted.node); return t; }
    function applyZoom() {
      var tf = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
      zoomTargets().forEach(function (n) { n.style.transform = tf; });
      if (scale > 1.01) stage.classList.add('zoomed'); else stage.classList.remove('zoomed');
      zoomLabel.textContent = Math.round(scale * 100) + '%';
      placeVbar();
    }
    var zoomAnimTimer = 0;
    function armZoomTransition() {
      var tr = 'transform .28s cubic-bezier(.32,.72,0,1)';
      zoomTargets().forEach(function (n) { n.style.transition = tr; });
      if (zoomAnimTimer) clearTimeout(zoomAnimTimer);
      zoomAnimTimer = setTimeout(function () {
        zoomTargets().forEach(function (n) { n.style.transition = ''; });
        zoomAnimTimer = 0;
      }, 320);
    }
    function resetZoom(animate) {
      scale = 1; tx = 0; ty = 0;
      if (animate !== false) armZoomTransition();
      applyZoom();
    }
    function stepZoom(k) {
      zoomAt(scale * k, null, null, true);
    }
    function clampPan() {
      if (scale <= 1) { tx = 0; ty = 0; return; }
      var sw = stage.clientWidth, sh = stage.clientHeight;
      var media = adopted ? adopted.node : (stage.classList.contains('is-video') && vid.clientWidth) ? vid : img;
      var iw = media.clientWidth * scale, ih = media.clientHeight * scale;
      var maxX = Math.max(0, (iw - sw) / 2), maxY = Math.max(0, (ih - sh) / 2);
      tx = Math.max(-maxX, Math.min(maxX, tx));
      ty = Math.max(-maxY, Math.min(maxY, ty));
    }
    function zoomAt(next, cx, cy, animate) {
      var rect = stage.getBoundingClientRect();
      var px = (cx != null ? cx : rect.left + rect.width / 2) - rect.left - rect.width / 2;
      var py = (cy != null ? cy : rect.top + rect.height / 2) - rect.top - rect.height / 2;
      var prev = scale;
      scale = Math.max(minScale, Math.min(maxScale, next));
      if (scale === prev) return;
      var k = scale / prev;
      tx = px - (px - tx) * k;
      ty = py - (py - ty) * k;
      clampPan();
      if (animate) armZoomTransition();
      else {
        if (zoomAnimTimer) { clearTimeout(zoomAnimTimer); zoomAnimTimer = 0; }
        img.style.transition = 'none';
        vid.style.transition = 'none';
      }
      applyZoom();
    }

    function videoShown() { return stage.classList.contains('is-video'); }
    box.addEventListener('wheel', function (e) {
      if (stage.contains(e.target)) return;
      e.preventDefault();
    }, { passive: false });
    // Wheel zooms photos and videos. A trackpad pinch arrives as a wheel
    // event with ctrlKey, with small deltas: scale smoothly by exp(-dy).
    stage.addEventListener('wheel', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16; else if (e.deltaMode === 2) dy *= 400;
      var k = e.ctrlKey ? Math.exp(-dy * 0.01) : (dy > 0 ? 0.9 : dy < 0 ? 1.12 : 1);
      zoomAt(scale * k, e.clientX, e.clientY);
    }, { passive: false });
    // Safari on the Mac sends a trackpad pinch as gesture events.
    var gestureScale = 1;
    stage.addEventListener('gesturestart', function (e) {
      e.preventDefault();
      gestureScale = scale;
    }, { passive: false });
    stage.addEventListener('gesturechange', function (e) {
      e.preventDefault();
      zoomAt(gestureScale * (e.scale || 1), e.clientX, e.clientY);
    }, { passive: false });

    var lastTap = 0;
    stage.addEventListener('dblclick', function (e) {
      e.preventDefault();
      cancelCleanToggle();
      if (Math.abs(scale - 1) > 0.05) resetZoom(); else zoomAt(2.4, e.clientX, e.clientY, true);
    });
    stage.addEventListener('touchend', function (e) {
      if (e.changedTouches.length !== 1 || e.touches.length) return;
      var now = Date.now();
      if (now - lastTap < 280) {
        e.preventDefault();
        cancelCleanToggle();
        var t = e.changedTouches[0];
        if (Math.abs(scale - 1) > 0.05) resetZoom(); else zoomAt(2.4, t.clientX, t.clientY, true);
        lastTap = 0;
      } else lastTap = now;
    });

    var pointers = new Map();
    var pinchStartDist = 0, pinchStartScale = 1, panOrigin = null;
    function dist(a, b) {
      var dx = a.clientX - b.clientX, dy = a.clientY - b.clientY;
      return Math.sqrt(dx * dx + dy * dy);
    }
    // X's own player controls inside the viewer: let X handle the pointer.
    // Uses the event path, so a control inside a shadow root is found too.
    var CONTROL_SEL = 'button, [role="button"], [role="slider"], [role="progressbar"], [role="menu"], [role="menuitem"], input, select, a';
    var CONTROL_LABEL = /(^|[^a-z])(play|pause|mute|unmute|volume|seek|progress|settings|playback speed|speed|captions?|subtitles?|picture.in.picture|pip|quality|full ?screen|extend|expand)([^a-z]|$)|播放|暫停|暂停|靜音|静音|音量|字幕|設定|设置|畫質|画质|全螢幕|全屏|全畫面/i;
    function eventPath(e) {
      var path = null;
      if (e && e.composedPath) { try { path = e.composedPath(); } catch (err) { path = null; } }
      if (!path || !path.length) {
        path = [];
        for (var n = e && e.target; n; n = n.parentNode) path.push(n);
      }
      return path;
    }
    function onPlayerControl(e) {
      if (!adopted || !e) return false;
      var path = eventPath(e);
      var inside = false;
      for (var i = 0; i < path.length; i++) if (path[i] === adopted.node) { inside = true; break; }
      if (!inside && e.target && adopted.node.contains && adopted.node.contains(e.target)) inside = true;
      if (!inside) return false;
      for (var j = 0; j < path.length; j++) {
        var n = path[j];
        if (n === adopted.node) break;
        if (!n || n.nodeType !== 1 || !n.getAttribute) continue;
        if (n.matches && n.matches(CONTROL_SEL)) return true;
        var label = (n.getAttribute('aria-label') || '') + ' ' + (n.getAttribute('title') || '');
        if (label.trim() && CONTROL_LABEL.test(label)) return true;
      }
      return false;
    }
    // Capture the pointer only after it moves (a drag or a pinch). A plain
    // click is never captured, so it reaches the element under it, such as
    // X's video controls.
    var downX = 0, downY = 0, captured = {}, downControl = {};
    function captureLater(e) {
      if (captured[e.pointerId] || downControl[e.pointerId]) return;
      if (Math.abs(e.clientX - downX) <= 6 && Math.abs(e.clientY - downY) <= 6 && pointers.size < 2) return;
      try { stage.setPointerCapture(e.pointerId); captured[e.pointerId] = true; } catch (err) {}
    }
    stage.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      if (pointers.size === 0) { downX = e.clientX; downY = e.clientY; }
      downControl[e.pointerId] = onPlayerControl(e);
      if (downControl[e.pointerId]) return;
      pointers.set(e.pointerId, e);
      if (pointers.size === 2) {
        var pts = Array.from(pointers.values());
        pinchStartDist = dist(pts[0], pts[1]) || 1;
        pinchStartScale = scale;
        panOrigin = null;
      } else if (scale > 1.01) {
        panOrigin = { x: e.clientX - tx, y: e.clientY - ty };
        stage.classList.add('dragging');
      }
    });
    stage.addEventListener('pointermove', function (e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, e);
      captureLater(e);
      if (pointers.size === 2) {
        var pts = Array.from(pointers.values());
        var d = dist(pts[0], pts[1]) || 1;
        zoomAt(pinchStartScale * (d / pinchStartDist), (pts[0].clientX + pts[1].clientX) / 2, (pts[0].clientY + pts[1].clientY) / 2);
      } else if (panOrigin && scale > 1.01) {
        tx = e.clientX - panOrigin.x;
        ty = e.clientY - panOrigin.y;
        clampPan();
        applyZoom();
      }
    });
    function endPointer(e) {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchStartDist = 0;
      if (pointers.size === 0) { panOrigin = null; stage.classList.remove('dragging'); }
      else if (pointers.size === 1 && scale > 1.01) {
        var p = Array.from(pointers.values())[0];
        panOrigin = { x: p.clientX - tx, y: p.clientY - ty };
      }
    }
    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);

    // Single click on the picture hides every viewer control, so only the
    // image is left. Click again to bring the controls back. Wait a moment
    // so a double-click can zoom instead of toggling this mode twice.
    var cleanTimer = 0;
    var tapX = 0, tapY = 0, tapMoved = false;
    function cancelCleanToggle() {
      if (cleanTimer) { clearTimeout(cleanTimer); cleanTimer = 0; }
    }
    stage.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      tapX = e.clientX; tapY = e.clientY; tapMoved = false;
    });
    stage.addEventListener('pointermove', function (e) {
      if (Math.abs(e.clientX - tapX) > 8 || Math.abs(e.clientY - tapY) > 8) tapMoved = true;
    });
    stage.addEventListener('pointerup', function (e) {
      if (e.button != null && e.button !== 0) return;
      if (tapMoved || pointers.size > 0) return;
      if (downControl[e.pointerId] || onPlayerControl(e)) return;
      cancelCleanToggle();
      cleanTimer = setTimeout(function () {
        cleanTimer = 0;
        box.classList.toggle('xtv-clean');
      }, 280);
    });

    box.addEventListener('mousedown', function (e) {
      if (e.target === box && scale <= 1.01) closeViewer();
    });

    var first = true;
    function syncRail() {
      if (!rail) return;
      for (var i = 0; i < thumbs.length; i++) {
        if (i === at) thumbs[i].classList.add('on'); else thumbs[i].classList.remove('on');
      }
      var on = thumbs[at];
      // Scroll only the rail. scrollIntoView() also scrolls ancestors, and
      // with the page locked (body fixed) that could move the page under it.
      if (on && rail.scrollTo) {
        var left = on.offsetLeft - (rail.clientWidth - on.offsetWidth) / 2;
        var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        try { rail.scrollTo({ left: Math.max(0, left), behavior: reduce ? 'auto' : 'smooth' }); } catch (err) { rail.scrollLeft = Math.max(0, left); }
      }
    }
    var shownIndex = -1;
    function playVideo() {
      vid.muted = false; if (!vid.volume) vid.volume = 1;
      var p = vid.play();
      if (p && p.catch) p.catch(function () {});
    }
    function fitVideoToPoster() {
      var w = img.clientWidth, h = img.clientHeight;
      if (!w || !h) return;
      vid.style.width = w + 'px';
      vid.style.height = h + 'px';
    }
    img.addEventListener('load', function () { fitVideoToPoster(); placeVbar(); });
    function onViewerResize() { placeVbar(); fitAdopted(); }
    window.addEventListener('resize', onViewerResize);
    box.cleanup = function () { window.removeEventListener('resize', onViewerResize); };
    vid.addEventListener('loadedmetadata', placeVbar);
    function markVideoReady() {
      if (!stage.classList.contains('is-video')) return;
      if (vid.readyState < 2) return; // HAVE_CURRENT_DATA: a frame is decoded
      fitVideoToPoster();
      stage.classList.add('video-ready');
      vid.controls = false;
      placeVbar();
    }
    vid.addEventListener('loadeddata', markVideoReady);
    vid.addEventListener('playing', markVideoReady);
    function showVideo(shot) {
      // Use X's own player (with X's controls) when it is on the page.
      if (adoptPlayer(playerForShot(shot))) {
        stage.classList.add('is-video');
        // No usable poster: capture a frame for the thumbnail rail.
        var tip = thumbs[at] && thumbs[at].querySelector('img');
        var av = adopted.node.tagName === 'VIDEO' ? adopted.node : adopted.node.querySelector('video');
        if (tip && av && av.videoWidth) {
          try {
            var cv = document.createElement('canvas');
            cv.width = 160; cv.height = Math.max(1, Math.round(160 * av.videoHeight / av.videoWidth));
            cv.getContext('2d').drawImage(av, 0, 0, cv.width, cv.height);
            tip.src = cv.toDataURL('image/jpeg', 0.7);
          } catch (e) {}
        }
        return;
      }
      releaseAdopted(true);
      // Keep the poster <img> visible. A <video> has no size until its
      // metadata arrives, and Safari draws its controls on that empty box.
      img.style.display = '';
      img.style.opacity = '';
      if (shot.url) img.src = sized(shot.url, 'large');
      vid.style.display = '';
      stage.classList.add('is-video');
      stage.classList.remove('video-ready');
      vid.controls = false;
      fitVideoToPoster();
      vid.poster = shot.url ? sized(shot.url, 'large') : '';
      if (shot.video) {
        if (vid.getAttribute('src') !== shot.video) {
          vid.src = shot.video;
          holdOtherVideos(box);
          playVideo();
        } else {
          markVideoReady();
        }
      } else if (vid.getAttribute('src')) {
        // Another video was playing. Drop it so this poster is what shows.
        try { vid.pause(); } catch (e) {}
        vid.removeAttribute('src');
        vid.load();
      }
    }
    // refresh: the video URL of a shot arrived from TweetDetail after open.
    box.refresh = function () {
      var shot = shots[at];
      if (adopted) return;
      if (shot && (shot.isVideo || shot.video) && shot.video && vid.getAttribute('src') !== shot.video) {
        vid.src = shot.video;
        holdOtherVideos(box);
        playVideo();
      }
      if (shot && shot.url && (shot.isVideo || shot.video) && !vid.poster) vid.poster = sized(shot.url, 'large');
      if (shot && shot.url && (shot.isVideo || shot.video) && !img.getAttribute('src')) img.src = sized(shot.url, 'large');
      if (shot && shot.url && rail) {
        for (var k = 0; k < thumbs.length; k++) {
          var tip = thumbs[k].querySelector('img');
          if (tip && shots[k] && shots[k].url && tip.src !== sized(shots[k].url, 'thumb')) tip.src = sized(shots[k].url, 'thumb');
        }
      }
    };
    var slideToken = 0;
    var slideGhost = null;
    function visibleStageMedia() {
      if (adopted && adopted.node && adopted.node.isConnected) return adopted.node;
      if (stage.classList.contains('video-ready') && vid && vid.style.display !== 'none') return vid;
      return img;
    }
    function snapshotStageMedia() {
      var src = visibleStageMedia();
      if (!src) return null;
      var r = src.getBoundingClientRect();
      var sr = stage.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      var ghost = document.createElement('canvas');
      ghost.className = 'xtv-slide-ghost';
      ghost.width = Math.max(1, Math.round(r.width * (window.devicePixelRatio || 1)));
      ghost.height = Math.max(1, Math.round(r.height * (window.devicePixelRatio || 1)));
      var painted = false;
      try {
        var ctx = ghost.getContext('2d');
        if (src.tagName === 'CANVAS') ctx.drawImage(src, 0, 0, ghost.width, ghost.height);
        else if (src.tagName === 'VIDEO' || src.tagName === 'IMG') ctx.drawImage(src, 0, 0, ghost.width, ghost.height);
        else {
          var inner = src.querySelector && (src.querySelector('video') || src.querySelector('img'));
          if (inner) ctx.drawImage(inner, 0, 0, ghost.width, ghost.height);
        }
        painted = true;
        if (src.tagName !== 'CANVAS' && src.tagName !== 'VIDEO' && src.tagName !== 'IMG') {
          var paintedInner = src.querySelector && (src.querySelector('video') || src.querySelector('img'));
          if (!paintedInner) painted = false;
        }
      } catch (err) { painted = false; }
      if (!painted) {
        // Cross-origin frame: fall back to a clone of an <img> poster if we have one.
        if (src.tagName === 'IMG') {
          ghost = src.cloneNode(false);
          ghost.className = 'xtv-slide-ghost';
        } else if (img && img.getAttribute('src')) {
          ghost = img.cloneNode(false);
          ghost.className = 'xtv-slide-ghost';
        } else return null;
      }
      ghost.setAttribute('aria-hidden', 'true');
      ghost.style.position = 'absolute';
      ghost.style.left = (r.left - sr.left) + 'px';
      ghost.style.top = (r.top - sr.top) + 'px';
      ghost.style.width = r.width + 'px';
      ghost.style.height = r.height + 'px';
      ghost.style.margin = '0';
      ghost.style.maxWidth = 'none';
      ghost.style.maxHeight = 'none';
      ghost.style.objectFit = 'contain';
      ghost.style.borderRadius = '20px';
      ghost.style.overflow = 'hidden';
      ghost.style.pointerEvents = 'none';
      ghost.style.zIndex = '3';
      stage.appendChild(ghost);
      if (slideGhost && slideGhost !== ghost && slideGhost.parentNode) slideGhost.parentNode.removeChild(slideGhost);
      slideGhost = ghost;
      return ghost;
    }
    function incomingStageMedia() {
      return visibleStageMedia();
    }
    function stopMediaAnimations(node) {
      if (!node || !node.getAnimations) return;
      var list = node.getAnimations();
      for (var i = 0; i < list.length; i++) {
        try { list[i].cancel(); } catch (err) {}
      }
    }
    function slideStageMedia(ghost, dir) {
      var token = ++slideToken;
      var incoming = incomingStageMedia();
      stopMediaAnimations(incoming);
      stopMediaAnimations(ghost);
      if (!ghost || !incoming || !dir) {
        if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
        if (slideGhost === ghost) slideGhost = null;
        if (incoming) incoming.style.visibility = '';
        return;
      }
      var sign = dir > 0 ? 1 : -1;
      var ease = 'cubic-bezier(.22,.61,.36,1)';
      var dur = 480;
      stopMediaAnimations(stage);
      stage.style.clipPath = '';
      incoming.style.visibility = 'hidden';
      function stageClipFor(box, sr) {
        var insetL = Math.max(0, box.left - sr.left);
        var insetR = Math.max(0, sr.right - box.right);
        return 'inset(0px ' + insetR + 'px 0px ' + insetL + 'px round 20px)';
      }
      var run = function () {
        if (token !== slideToken) return;

        incoming.style.visibility = '';
        // Carousel track: the two pictures stay side by side with a small
        // gap and move together. The stage window starts as the outgoing
        // picture and ends as the incoming picture, so a picture that has
        // left is clipped away instead of sitting in the side margin, and a
        // wider next picture is not peeking in at the start.
        var sr = stage.getBoundingClientRect();
        var gr = ghost.getBoundingClientRect();
        var ir = incoming.getBoundingClientRect();
        var gap = 24;
        var span = sign > 0 ? (gr.right + gap) - ir.left : (ir.right + gap) - gr.left;
        span = Math.ceil(span);
        if (span < 48) span = 48;
        var clipAnim = anim(stage, [
          { clipPath: stageClipFor(gr, sr) },
          { clipPath: stageClipFor(ir, sr) }
        ], { duration: dur, easing: ease, fill: 'forwards' });
        var outAnim = anim(ghost, [
          { transform: 'translate3d(0,0,0)' },
          { transform: 'translate3d(' + (-sign * span) + 'px,0,0)' }
        ], { duration: dur, easing: ease, fill: 'forwards' });
        var inAnim = anim(incoming, [
          { transform: 'translate3d(' + (sign * span) + 'px,0,0)' },
          { transform: 'translate3d(0,0,0)' }
        ], { duration: dur, easing: ease });
        Promise.all([clipAnim.finished, outAnim.finished, inAnim.finished]).then(function () {
          if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
          if (slideGhost === ghost) slideGhost = null;
          if (token === slideToken) {
            stopMediaAnimations(stage);
            stage.style.clipPath = '';
            applyZoom();
          }
        });
      };
      var ready = Promise.resolve();
      if (incoming.tagName === 'IMG') {
        if (incoming.decode) ready = incoming.decode().catch(function () {});
        else if (!incoming.complete) ready = new Promise(function (res) {
          incoming.addEventListener('load', res, { once: true });
          incoming.addEventListener('error', res, { once: true });
        });
      }
      ready.then(run);
    }
    function showAt(i, dir) {
      at = ((i % shots.length) + shots.length) % shots.length;
      var shot = shots[at];
      var changed = at !== shownIndex;
      shownIndex = at;
      var next = sized(shot.url, 'large');
      resetZoom(false);
      var slideDir = (dir || 0) > 0 ? 1 : (dir || 0) < 0 ? -1 : 0;
      var slideOut = null;
      if (!first && slideDir && changed) {
        // Settle an in-flight slide before copying the picture, otherwise the
        // snapshot is taken from a half-moved frame.
        stopMediaAnimations(stage);
        stopMediaAnimations(img);
        stopMediaAnimations(vid);
        if (adopted && adopted.node) stopMediaAnimations(adopted.node);
        stage.style.clipPath = '';
        if (slideGhost && slideGhost.parentNode) slideGhost.parentNode.removeChild(slideGhost);
        slideGhost = null;
        slideOut = snapshotStageMedia();
      }
      if (shot.isVideo || shot.video) {
        if (changed || vid.style.display === 'none') showVideo(shot);
      } else {
        releaseAdopted(true);
        try { vid.pause(); } catch (e) {}
        vid.style.display = 'none';
        vid.controls = false;
        img.style.display = '';
        img.style.opacity = '';
        stage.classList.remove('is-video');
        stage.classList.remove('video-ready');
        img.src = next;
      }
      if (slideOut) slideStageMedia(slideOut, slideDir);
      if (many) ct.textContent = (at + 1) + ' / ' + shots.length;
      goBtn.style.display = pageArticle(shots[at].from) ? '' : 'none';
      syncRail();
      // No custom video bar: a video in the viewer uses X's own controls.
      vbar.hidden = true;
      box.classList.remove('xtv-vbelow');
      syncVbar();
      placeVbar();
    }
    function go(d) { showAt(at + d, d); }
    showAt(at, 0);
    first = false;
    box.go = go;
    lockPageScroll();
    document.addEventListener('touchmove', onLightTouchMove, { capture: true, passive: false });
    // Mount inside X's React root, not body. The adopted X player is a
    // React subtree and its controls use handlers delegated at that root;
    // moving the player to body leaves them visible but unclickable.
    var mount = document.getElementById('react-root');
    if (!mount) {
      var seed = (shots[at] && (shots[at].player || shots[at].origin)) || thumb;
      var node = seed && seed.nodeType === 1 ? seed : null;
      while (node && node.parentElement && node.parentElement !== document.body) node = node.parentElement;
      mount = node && node.parentElement === document.body ? node : document.body;
    }
    mount.appendChild(box);
    viewer = box;
    fitAdopted();
    box.animateClose = function () {
      // The stage is the full lightbox, so measure the picture itself.
      // Let the picture leave the stage: the stage clips its children.
      stage.style.overflow = 'visible';
      img.style.transition = 'none';
      vid.style.transition = 'none';
      var visual = adopted ? adopted.node : (stage.classList.contains('video-ready') && vid.style.display !== 'none') ? vid : img;
      var shot = shots[at];
      // The adopted player moved out of the post: fly back to its slot there.
      var origin = (adopted && adopted.placeholder) || (shot && shot.origin) || thumb;
      var from = visual.getBoundingClientRect();
      var to = onScreen(origin);
      var jobs = [];
      // The blur lives on ::before. Fade that layer's opacity, the way Glance
      // clears the page behind its card: a critically damped spring, about
      // 233 ms. Do not animate backdrop-filter itself; WebKit can paint that
      // as a solid black sheet.
      box.classList.remove('xtv-shade-on');
      box.classList.add('xtv-closing');
      // Fade the controls with the closing class. A Web Animations fade
      // without fill:forwards snaps back to opacity 1 when it ends, and the
      // CSS opacity transition then plays that snap, so the controls flash
      // and stay on the page until the lightbox is removed.
      var chrome = box.querySelectorAll('.lb, .tl, .ct, .go, .rail, .vbar, .zoom');
      for (var c = 0; c < chrome.length; c++) chrome[c].style.opacity = '0';
      var startTf = getComputedStyle(visual).transform;
      if (!startTf || startTf === 'none') startTf = 'none';
      var pieces = adopted ? [adopted.node] : [img, vid];
      if (to && from.width && from.height) {
        var zoom = scale > 1 ? scale : 1;
        var sx = (to.width / from.width) * zoom, sy = (to.height / from.height) * zoom;
        var dx = to.left + to.width / 2 - (from.left + from.width / 2);
        var dy = to.top + to.height / 2 - (from.top + from.height / 2);
        var endTf = 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ')';
        for (var p = 0; p < pieces.length; p++) {
          var piece = pieces[p];
          if (piece.style.display === 'none') continue;
          // Keep the picture opaque while it flies back to the thumbnail.
          // Fading it out leaves only the dark backdrop.
          jobs.push(anim(piece, [
            { transform: startTf },
            { transform: endTf }
          ], { duration: 350, easing: GLANCE_OUT }).finished);
        }
      } else {
        for (var q = 0; q < pieces.length; q++) {
          var bit = pieces[q];
          if (bit.style.display === 'none') continue;
          jobs.push(anim(bit, [
            { opacity: getComputedStyle(bit).opacity, transform: startTf },
            { opacity: 0, transform: startTf === 'none' ? 'scale(.96)' : startTf + ' scale(.96)' }
          ], { duration: 240, easing: EASE_OUT }).finished);
        }
      }
      return Promise.all(jobs);
    };
    // Glance opens its backdrop on a 350 ms spring with a little bounce.
    if (RM) box.classList.add('xtv-shade-on');
    else requestAnimationFrame(function () {
      requestAnimationFrame(function () { box.classList.add('xtv-shade-on'); });
    });
    var from = onScreen(adopted && adopted.placeholder ? adopted.placeholder : thumb);
    var shownEl = adopted ? adopted.node : img;
    var zoomIn = function () {
      var to = shownEl.getBoundingClientRect();
      if (!from || !to.width) {
        anim(shownEl, [{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: EASE });
        return;
      }
      var sx = from.width / to.width, sy = from.height / to.height;
      var dx = from.left + from.width / 2 - (to.left + to.width / 2);
      var dy = from.top + from.height / 2 - (to.top + to.height / 2);
      anim(shownEl, [{ transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ')', borderRadius: '16px' }, { transform: 'none', borderRadius: '20px' }], { duration: 320, easing: EASE });
    };
    if (shownEl !== img || (img.complete && img.naturalWidth)) zoomIn(); else img.addEventListener('load', zoomIn, { once: true });
  }

  // Open link in app: MyPack has no address bar, so Cmd/Ctrl+Shift+O
  // prompts for an X link (or paste one outside a text field) and
  // navigates this window to it.
  function openLinkInApp(text) {
    var m = /x\.com\/(i\/status\/(\d+)|([A-Za-z0-9_]+)\/status\/(\d+))/.exec(String(text || ''));
    if (!m) return false;
    location.assign('/' + m[1]);
    return true;
  }
  document.addEventListener('paste', function (e) {
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    var text = e.clipboardData && e.clipboardData.getData('text');
    if (text && openLinkInApp(text)) e.preventDefault();
  }, true);
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'O' || e.key === 'o')) {
      e.preventDefault(); e.stopImmediatePropagation();
      var link = window.prompt('Open X link in app');
      if (link) openLinkInApp(link);
      return;
    }
    if (!layer && !viewer) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeTop(); return; }
    if (!viewer && e.key === 'ArrowLeft' && e.altKey) { e.preventDefault(); e.stopImmediatePropagation(); closeTop(); return; }
    if (viewer && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault(); e.stopImmediatePropagation(); viewer.go(e.key === 'ArrowLeft' ? -1 : 1);
    }
  }, true);

  // ---- on X's page: the 💬 count shows replies; writing one moves up -----------------

  function replyCount(rb) {
    return parseInt(((rb && rb.getAttribute('aria-label')) || '').replace(/[^\d]/g, ''), 10) || 0;
  }

  // clickedExtend: the click landed on X's extend control inside player.
  function clickedExtend(e, player) {
    var path = e.composedPath ? e.composedPath() : null;
    if (!path) {
      path = [];
      for (var n = e.target; n; n = n.parentNode) path.push(n);
    }
    for (var i = 0; i < path.length; i++) {
      var n = path[i];
      if (n === player) break;
      if (!n || n.nodeType !== 1 || !n.getAttribute) continue;
      var label = (n.getAttribute('aria-label') || '') + ' ' + (n.getAttribute('title') || '');
      if (isExtendLabel(label)) return true;
    }
    return false;
  }

  // extendControlOf: X sometimes renders the extend / full screen button
  // in a sibling wrapper beside [data-testid="videoPlayer"] (the same
  // layout that hid multi-media controls), so requiring the click to be
  // inside the player misses it and X enters native fullscreen. Find the
  // control anywhere in the click path up to the article instead.
  function extendControlOf(e, art) {
    var path = e.composedPath ? e.composedPath() : null;
    if (!path) {
      path = [];
      for (var n = e.target; n; n = n.parentNode) path.push(n);
    }
    for (var i = 0; i < path.length; i++) {
      var node = path[i];
      if (node === art) break;
      if (!node || node.nodeType !== 1 || !node.getAttribute) continue;
      var label = (node.getAttribute('aria-label') || '') + ' ' + (node.getAttribute('title') || '');
      if (isExtendLabel(label)) return node;
    }
    return null;
  }

  // playerNearExtend: the player belonging to an extend control. Climb
  // from the control to the narrowest ancestor (within the article) that
  // holds exactly one video, mirroring the wrapper-climb used when
  // adopting a player; fall back to the article's first player.
  function playerNearExtend(control, art) {
    for (var n = control && control.parentNode; n && n !== art; n = n.parentNode) {
      if (n.querySelectorAll && n.querySelectorAll('video').length === 1) {
        return n.querySelector('[data-testid="videoPlayer"]') || n.querySelector('video');
      }
    }
    return art.querySelector('[data-testid="videoPlayer"], video');
  }

  // Multi-media carousel: X dismisses a hovered video's controls almost
  // immediately. While the pointer is anywhere over a multi-media post,
  // keep re-pinning its control bars visible and replay mousemove so X's
  // own auto-hide timer keeps resetting; stop when the pointer leaves.
  var pinnedControls = [], hoverPin = null;
  function unpinControls() {
    pinnedControls.forEach(function (n) {
      n.style.removeProperty('opacity');
      n.style.removeProperty('visibility');
      n.style.removeProperty('pointer-events');
    });
    pinnedControls = [];
  }
  function pinControlsIn(art) {
    var btns = art.querySelectorAll('[aria-label="Full screen"], [aria-label="Mute"], [aria-label="Unmute"], [aria-label="Settings"], [aria-label="Play"], [aria-label="Pause"], [aria-label="Picture-in-Picture"]');
    var seen = new Set(pinnedControls);
    btns.forEach(function (b) {
      for (var m = b; m && m !== art; m = m.parentNode) {
        if (m.nodeType !== 1 || !m.style) continue;
        m.style.setProperty('opacity', '1', 'important');
        m.style.setProperty('visibility', 'visible', 'important');
        m.style.setProperty('pointer-events', 'auto', 'important');
        if (!seen.has(m)) { seen.add(m); pinnedControls.push(m); }
      }
    });
  }
  function stopHoverPin() {
    if (hoverPin) { clearInterval(hoverPin.timer); hoverPin = null; }
    unpinControls();
  }
  document.addEventListener('pointermove', function (e) {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (!e.target.closest || (viewer && viewer.contains(e.target))) return;
    var art = e.target.closest('article');
    if (!art || art.querySelectorAll('video').length < 1) { stopHoverPin(); return; }
    var media = art.querySelectorAll('video, [data-testid="tweetPhoto"] img, a[href*="/photo/"] img').length;
    if (media <= 1) { stopHoverPin(); return; }
    if (!hoverPin || hoverPin.art !== art) {
      stopHoverPin();
      hoverPin = { art: art, x: e.clientX, y: e.clientY, timer: 0 };
      hoverPin.timer = setInterval(function () {
        if (!hoverPin) return;
        pinControlsIn(hoverPin.art);
        var el = document.elementFromPoint(hoverPin.x, hoverPin.y);
        if (el) el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: hoverPin.x, clientY: hoverPin.y }));
      }, 300);
    }
    hoverPin.x = e.clientX; hoverPin.y = e.clientY;
    pinControlsIn(art);
  }, true);
  document.addEventListener('pointerout', function (e) {
    if (hoverPin && e.target.closest && e.target.closest('article') === hoverPin.art &&
        !(e.relatedTarget && hoverPin.art.contains(e.relatedTarget))) stopHoverPin();
  }, true);

  document.addEventListener('click', function (e) {
    if (composing || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var art = postOf(e.target);
    // X (2026) wraps each post in a clickable box around its <article>.
    if (!art && e.target.closest) {
      var box = e.target.closest('li');
      art = box && !(layer && layer.root.contains(box)) && box.querySelector(POST);
    }
    if (!art || (layer && layer.root.contains(art))) return;
    var id = articleStatus(art);
    if (!id) return;
    // Extend / full screen on a timeline video opens the viewer, never
    // native fullscreen -- including when X puts the button beside the
    // player rather than inside it. Inside the viewer itself, X's own
    // full screen control keeps working.
    if (!(viewer && viewer.contains(e.target))) {
      var extendCtl = extendControlOf(e, art);
      if (extendCtl) {
        var extendPlayer = playerNearExtend(extendCtl, art);
        if (extendPlayer) {
          e.preventDefault();
          e.stopImmediatePropagation();
          var extendScope = extendCtl.closest('article') || art;
          if (extendScope !== art && !art.contains(extendScope)) extendScope = art;
          if (!openPhotosFromArticle(extendScope, extendPlayer)) {
            if (tpl || cache[id]) openSheet(id, art);
          }
          return;
        }
      }
    }
    // Photos: soft glass viewer from DOM URLs (no TweetDetail tpl needed).
    // meta/ctrl-click filtered above so X's /photo page still works.
    var photoHit = e.target.closest('[data-testid="tweetPhoto"], [data-testid="videoPlayer"], a[href*="/photo/"], a[href*="/video/"]');
    if (photoHit) {
      // A video: only X's extend (expand / full screen) control opens the
      // viewer. Play/pause, seek, volume, settings and PiP stay X's own.
      var vplayer = e.target.closest('[data-testid="videoPlayer"]');
      var videoLink = photoHit.closest && photoHit.closest('a[href*="/video/"]');
      if (vplayer || videoLink || cellIsVideo(photoHit)) {
        if (!vplayer || !clickedExtend(e, vplayer)) return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      // A quoted post can be a nested <article>. Open that post's media.
      var scope = photoHit.closest('article') || art;
      if (scope !== art && !art.contains(scope)) scope = art;
      if (!openPhotosFromArticle(scope, photoHit)) {
        if (tpl || cache[id]) openSheet(id, art);
      }
      return;
    }
    // Until X's request for a post has been seen once, there is nothing to
    // ask X with: X opens this one, and the next ones open here.
    if (!tpl && !cache[id]) return;
    // The count opens the replies (on any page), when there are some.
    var rb = e.target.closest(REPLY);
    if (rb) {
      if (!replyCount(rb)) return; // none: X's own reply box
      e.preventDefault();
      e.stopImmediatePropagation();
      openSheet(id, art);
      return;
    }
    // A click on a post opens it full screen, over the page (not the post
    // a post's page is about: that one is already open).
    if (id === pageStatus()) return;
    if (e.target.closest('a,button,[role="button"],[role="menu"],[role="group"],video,[data-testid="card.wrapper"],[data-engagement-action],[data-post-avatar],[data-slot],input,textarea,.xtv-hrp')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    openSheet(id, art);
  }, true);

  // decorate puts a ↩ reply button in each post's header, after its time,
  // and says on the count that it shows the replies.
  function decorate() {
    var arts = document.querySelectorAll(POST + ':not([data-xtv])');
    for (var i = 0; i < arts.length; i++) {
      var art = arts[i];
      if (layer && layer.root.contains(art)) continue;
      if (postOf(art) !== art) continue; // a quoted post
      var ta = timeLink(art);
      if (!ta) continue;
      art.setAttribute('data-xtv', '1');
      var id = statusIdOf(ta.getAttribute('href'));
      ensureStyle();
      var b = el('button', 'xtv-hrp', I('answer'));
      b.type = 'button';
      b.title = W_.reply;
      b.setAttribute('aria-label', W_.reply);
      (function (id) {
        b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); compose(id); });
      })(id);
      ta.insertAdjacentElement('afterend', b);
      var rb = art.querySelector(REPLY);
      var n = replyCount(rb);
      if (rb && n) rb.setAttribute('title', W_.showRepliesOf(n));
    }
  }
  // Timeline ads: X labels them "Ad", "Ad from <site>", or puts twclid on
  // the link. Fold the post and leave one line the reader can open.
  var adOpen = {};
  function isAdLabel(t) {
    if (!t || t.length > 80) return false;
    if (t === 'Ad' || t === 'Promoted' || t === '廣告' || t === '推广' || t === '推廣') return true;
    if (/^Ad from\s+\S/i.test(t)) return true;
    return false;
  }
  function isAdArticle(art) {
    if (art.querySelector('a[href*="twclid="]')) return true;
    if (art.closest('[data-testid="placementTracking"]')) return true;
    var nodes = art.querySelectorAll('span, a, div');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.closest('[data-testid="tweetText"]')) continue;
      if (n.parentElement && n.parentElement.closest('article') !== art) continue;
      if (n.childElementCount > 3) continue;
      if (isAdLabel((n.textContent || '').replace(/\s+/g, ' ').trim())) return true;
    }
    return false;
  }
  function syncAdFold(art) {
    var id = articleStatus(art) || '';
    var btn = art.querySelector(':scope > .xtv-ad-toggle');
    if (!isAdArticle(art)) {
      if (btn) btn.remove();
      art.classList.remove('xtv-ad', 'xtv-ad-folded');
      return;
    }
    art.classList.add('xtv-ad');
    if (!btn) {
      btn = button('xtv-ad-toggle', '', '', function () {
        var folded = art.classList.toggle('xtv-ad-folded');
        var key = articleStatus(art) || '';
        if (key) adOpen[key] = !folded;
        btn.textContent = folded ? W_.showAd : W_.hideAd;
        btn.setAttribute('aria-expanded', folded ? 'false' : 'true');
      });
      art.insertBefore(btn, art.firstChild);
    }
    var open = !!(id && adOpen[id]);
    art.classList.toggle('xtv-ad-folded', !open);
    btn.textContent = open ? W_.hideAd : W_.showAd;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function scanAds() {
    var arts = document.querySelectorAll(POST);
    for (var i = 0; i < arts.length; i++) {
      var art = arts[i];
      if (layer && layer.root.contains(art)) continue;
      if (postOf(art) !== art) continue;
      syncAdFold(art);
    }
  }

  var pending = 0;
  new MutationObserver(function () {
    if (pending) return;
    pending = requestAnimationFrame(function () { pending = 0; decorate(); scanAds(); });
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('popstate', closeAll);
})();
