// =====================================================================
// Aster v4.3.6 (40314) extension for Revera/Orpheon
//   - Primary: NetEase (zero-config Meting injahow / qijieya fallback)
//   - Fallback: Qobuz  (direct www.qobuz.com catalog with app_id +
//                       unstreamable-region fallback, automatic qbz-mirror
//                       search fallback, qbz-mirror/accountToken streams)
//   - Strict original-artist, album & edition accuracy before Hi-Res
//   - Unicode/accent-folded broad niche search + album fallback
//   - Smart ISRC master handling (keeps 24-bit Hi-Res remasters)
//   - Sub-4.6s interactive / 6s ahead budget (no 5s hook kills)
//   - Single-source unreachable bypass (never locks out other sources)
//   - ARCOD Hi-Res FLAC (arcod.xyz, limit max 20) with 2 KB FLAC header check
//   - Enhanced NetEase lossless/24-bit FLAC via ncm.squid.wtf/api (with
//     music.163.com & Meting fallbacks, Jio-safe search + lyrics)
//   - Qobuz temporarily disabled by default (re-enable anytime in settings)
//   - 24-bit Hi-Res preferred first, then 16-bit FLAC, then 320 kbps
// =====================================================================

var ARCOD_API_BASE = "https://arcod.xyz";
var ARCOD_STREAM_BASE = "https://api.arcod.xyz";
var ARCOD_LIMIT = 20;

var NCM_API_BASE = "https://ncm.squid.wtf/api";

var QOBUZ_API_BASE = "https://qbz-mirror.fly.dev";
var QOBUZ_DIRECT_BASE = "https://www.qobuz.com/api.json/0.2";
var QOBUZ_DEFAULT_APP_ID = "712109809";
var QOBUZ_DEFAULT_APP_SECRET = "589be88e4538daea11f509d29e4a23b1";

var NETEASE_SEARCH_URL = "https://music.163.com/api/cloudsearch/pc";
var NETEASE_ALT_SEARCH_URL = "https://music.163.com/api/search/get";
var NETEASE_LYRIC_URL = "https://music.163.com/api/song/lyric";
var METING_INSTANCES = [
  "https://api.injahow.cn/meting/",
  "https://api.qijieya.cn/meting/"
];

var PUNCT = /[\s\-_‐‑‒–—―'"`‘’“”….,:;!?()\[\]{}<>\/\\|~+&*#@%^=·・、。]/g;
var TRACK_LIMIT = 25;
var NETEASE_LIMIT = 20;
var ALBUM_LIMIT = 6;
var MISS_TTL_MS = 8 * 1000;
var MEDIA_CACHE_TTL_MS = 90 * 1000;

// Revera Custom allows 600 requests/min from one extension; stay safely under it.
var REQUEST_BUDGET = 500;
var requestTimes = [];
var hostCooldownUntil = {};
var hostDegradedUntil = {};
var hostUnreachableUntil = {};
var hostFailCount = {};
var arcodBadUntil = 0;
var ncmBadUntil = 0;
var ncmSearchBadUntil = 0;
var qDirectBadUntil = 0;
var qDirectBadCount = 0;
var qProxyUnauthUntil = 0;
var qijieyaBadUntil = 0;
var DEGRADED_TTL_MS = 30000;
var CONNECT_BYPASS_MS = 120000;
var TIMEOUT_BYPASS_MS = 30000;
var CONNECT_ERR_RE = /failed to connect|econnrefused|enetunreach|ehostunreach|unknownhost|connection reset|network is unreachable|no route to host/i;

// Bounded caches
var arcodCache = {};
var ARCOD_CACHE_MAX = 300;
var findCache = {};
var FIND_CACHE_MAX = 300;
var directCache = {};
var DIRECT_CACHE_MAX = 150;
var neteaseCache = {};
var NETEASE_CACHE_MAX = 200;
var mediaCache = {};
var MEDIA_CACHE_MAX = 80;

var directBlockedToken = '';
var directBlockedUntil = 0;

// ---------------------------------------------------------------------
// Settings & common helpers
// ---------------------------------------------------------------------
function boolSetting(key, fallback) {
  var v = myspoti.settings.get(key);
  return v === undefined || v === null ? fallback : !!v;
}

function arcodEnabled() {
  return boolSetting('arcodEnabled', true);
}

function neteaseEnabled() {
  return boolSetting('netease', true);
}

function qobuzEnabled() {
  return boolSetting('qobuzEnabled', false);
}

function isHttpUrl(url) {
  return /^https?:\/\//i.test(String(url || '').trim());
}

function upgradeCdnUrl(url) {
  var s = String(url || '').trim();
  var m = /^http:\/\/([^\/]*\.music\.126\.net)(.*)$/i.exec(s);
  if (m) return 'https://' + m[1] + m[2];
  return s;
}

function normalizeLocationUrl(loc) {
  var s = String(loc || '').trim();
  if (!s) return '';
  if (s.indexOf('//') === 0) return 'https:' + s;
  return isHttpUrl(s) ? s : '';
}

function urlHost(url) {
  var m = /^https?:\/\/([^\/:?#]+)/i.exec(String(url || ''));
  return m ? m[1].toLowerCase() : '';
}

function isHostCoolingDown(url) {
  var h = urlHost(url);
  if (!h) return false;
  var until = hostCooldownUntil[h] || 0;
  if (until && until <= Date.now()) {
    delete hostCooldownUntil[h];
    return false;
  }
  return until > Date.now();
}

function coolDownHost(url, ms) {
  var h = urlHost(url);
  if (!h) return;
  hostCooldownUntil[h] = Date.now() + Math.min(30000, Math.max(5000, Math.round(ms || 20000)));
}

function isHostUnreachable(url) {
  var h = urlHost(url);
  if (!h) return false;
  var until = hostUnreachableUntil[h] || 0;
  if (until && until <= Date.now()) {
    delete hostUnreachableUntil[h];
    hostFailCount[h] = 0;
    return false;
  }
  return until > Date.now();
}

function isHostDegraded(url) {
  var h = urlHost(url);
  if (!h) return false;
  if (isHostCoolingDown(url)) return true;
  var until = hostDegradedUntil[h] || 0;
  if (until && until <= Date.now()) {
    delete hostDegradedUntil[h];
    hostFailCount[h] = 0;
    return false;
  }
  return until > Date.now();
}

function isHostHealthy(url) {
  return !isHostCoolingDown(url) && !isHostUnreachable(url) && !isHostDegraded(url);
}

function recordHostFailure(url, kind) {
  var h = urlHost(url);
  if (!h) return;
  var now = Date.now();
  hostFailCount[h] = (hostFailCount[h] || 0) + 1;
  if (kind === 'connect') {
    hostDegradedUntil[h] = now + DEGRADED_TTL_MS;
    hostUnreachableUntil[h] = now + CONNECT_BYPASS_MS;
    return;
  }
  // 2 consecutive timeouts / 5xx gently degrade timeout caps; only 3 consecutive
  // status=0 timeouts trigger a brief 30s single-source bypass (when other source is healthy).
  if (hostFailCount[h] >= 2) {
    hostDegradedUntil[h] = now + DEGRADED_TTL_MS;
  }
  if (kind === 'timeout' && hostFailCount[h] >= 3) {
    hostUnreachableUntil[h] = now + TIMEOUT_BYPASS_MS;
  }
}

function recordHostResponse(url, r) {
  var h = urlHost(url);
  if (!h) return;
  var st = r ? Number(r.status) || 0 : 0;
  var errMsg = String((r && r.error) || '');
  if (r && !r.error && (r.ok || (st >= 300 && st < 400) || (st >= 400 && st < 500 && st !== 429))) {
    hostFailCount[h] = 0;
    delete hostDegradedUntil[h];
    delete hostUnreachableUntil[h];
    return;
  }
  if (!r || r.error || st === 0 || st === 502 || st === 503 || st === 504) {
    var kind = CONNECT_ERR_RE.test(errMsg) ? 'connect' : ((st === 502 || st === 503 || st === 504) ? '5xx' : 'timeout');
    recordHostFailure(url, kind);
  }
}

function formatId(label, fallback) {
  var m = /\((\d+)\)\s*$/.exec(label || '');
  return m ? m[1] : String(fallback);
}

function headerValue(headers, name) {
  if (!headers) return '';
  var want = String(name).toLowerCase();
  for (var k in headers) {
    if (String(k).toLowerCase() === want) {
      return String(headers[k] === null || headers[k] === undefined ? '' : headers[k]);
    }
  }
  return '';
}

function sampleRateHz(rate) {
  var n = Number(rate) || 0;
  if (n <= 0) return undefined;
  // qbz-api answers in kHz (44.1, 48, 96); Revera wants Hz.
  return n < 1000 ? Math.round(n * 1000) : Math.round(n);
}

function normalizeDurationMs(val, unitHint) {
  var n = Number(val) || 0;
  if (n <= 0) return 0;
  if (unitHint === 'ms') return Math.round(n);
  return n > 100000 ? Math.round(n) : Math.round(n * 1000);
}

function trackDurationMs(track) {
  if (!track) return 0;
  if (track.durationMs) return Math.round(Number(track.durationMs)) || 0;
  if (track.durationSec) return Math.round(Number(track.durationSec) * 1000) || 0;
  return 0;
}

function mimeForFormat(fmt) {
  if (fmt === 'flac') return 'audio/flac';
  if (fmt === 'mp3') return 'audio/mpeg';
  if (fmt === 'm4a') return 'audio/mp4';
  return undefined;
}

function isHiResMedia(media) {
  if (!media || media.format !== 'flac') return false;
  return (Number(media.bitDepth) || 0) >= 24 || (Number(media.sampleRate) || 0) > 48000;
}

// Quality tier for cross-source ranking:
//   2 = 24-bit / >48 kHz Hi-Res FLAC
//   1 = 16-bit / standard FLAC
//   0 = lossy (M4A / MP3)
// Within a tier, highest sample rate wins first (192 > 176.4 > 96 > 88.2 > 48 > 44.1 kHz),
// then higher bit depth (24 > 16); sourcePriority (NetEase first) breaks exact ties.
function mediaTier(media) {
  if (!media) return -1;
  if (isHiResMedia(media)) return 2;
  if (media.format === 'flac') return 1;
  return 0;
}

function isBetterMedia(cand, best, wantLossless, cross24Bit) {
  if (!cand) return false;
  if (!best) return true;
  if (cross24Bit) {
    var ct = mediaTier(cand);
    var bt = mediaTier(best);
    if (ct !== bt) return ct > bt;
    var cs = Number(cand.sampleRate) || 0;
    var bs = Number(best.sampleRate) || 0;
    if (cs !== bs) return cs > bs;
    var cb = Number(cand.bitDepth) || 0;
    var bb = Number(best.bitDepth) || 0;
    if (cb !== bb) return cb > bb;
    return false;
  }
  if (wantLossless) {
    var cf = cand.format === 'flac';
    var bf = best.format === 'flac';
    if (cf !== bf) return cf;
    if (cf && bf) {
      var lcs = Number(cand.sampleRate) || 0;
      var lbs = Number(best.sampleRate) || 0;
      if (lcs !== lbs) return lcs > lbs;
      var lcb = Number(cand.bitDepth) || 0;
      var lbb = Number(best.bitDepth) || 0;
      if (lcb !== lbb) return lcb > lbb;
    }
  }
  return false;
}

function maxSampleRateOf(item) {
  return Number(item && (item.maxSampleRate || item.metaSampleRate)) || 0;
}

function altCandidatesBetterThan(alts, curBest, want24, limit) {
  var out = [];
  var bestSr = Number(curBest && curBest.sampleRate) || 0;
  var bestHR = isHiResMedia(curBest);
  var bestLossy = !!(curBest && curBest.format !== 'flac');
  for (var i = 0; i < (alts || []).length && out.length < limit; i++) {
    var a = alts[i];
    if (!a) continue;
    var t = Number(a.hiResTier) || 0;
    var sr = maxSampleRateOf(a);
    if (!curBest ||
        (want24 && !bestHR && t >= 2) ||
        (want24 && bestHR && t >= 2 && sr > bestSr) ||
        (bestLossy && t >= 1)) {
      out.push(a);
    }
  }
  return out;
}

function mediaLabel(media) {
  if (media.format === 'flac') {
    var parts = ['FLAC'];
    if (media.bitDepth) parts.push(media.bitDepth + '-bit');
    if (media.sampleRate) {
      parts.push((media.sampleRate / 1000).toFixed(1).replace(/\.0$/, '') + ' kHz');
    }
    return parts.join(' · ');
  }
  if (media.format === 'mp3') return 'MP3 · ' + (media.kbps || 320) + ' kbps';
  if (media.format === 'm4a') return 'AAC · ' + (media.kbps || 256) + ' kbps';
  return media.provider || 'Audio';
}

function isSampleResponse(body, durMs) {
  if (!body) return true;
  if (body.sample === true) return true;
  var d = Number(body.duration) || 0;
  if (durMs > 60000 && d > 0 && d <= 35) return true;
  return false;
}

function safeJson(r) {
  if (!r || r.error || !r.ok) return null;
  try { return r.json(); } catch (e) { return null; }
}

// ---------------------------------------------------------------------
// Rate limiting & parallel HTTP helpers
// ---------------------------------------------------------------------
function rateLimitedError(waitMs) {
  return { rateLimitedMs: Math.max(1000, Math.round(waitMs || 60000)) };
}

function isRateLimitMessage(value) {
  var text = String((value && value.message) || value || '');
  return /120 requests|rate.?limit|too many requests/i.test(text);
}

function reserveRequests(n) {
  var now = Date.now();
  while (requestTimes.length && now - requestTimes[0] >= 60000) requestTimes.shift();
  if (requestTimes.length + n > REQUEST_BUDGET) {
    var wait = requestTimes.length ? 60000 - (now - requestTimes[0]) + 250 : 1000;
    throw rateLimitedError(wait);
  }
  for (var i = 0; i < n; i++) requestTimes.push(now);
}

function rateLimitOutcome(e) {
  if (!e || !e.rateLimitedMs) return null;
  return {
    outcome: 'rate-limited',
    retryAfterMs: e.rateLimitedMs,
    detail: 'Request budget reached'
  };
}

function retryAfterMs(response, fallback) {
  var raw = headerValue(response && response.headers, 'retry-after');
  var v = raw ? Number(raw) : NaN;
  return isFinite(v) && v > 0 ? v * 1000 : fallback;
}

function failedResponse(status) {
  return {
    ok: false,
    status: status || 0,
    body: '',
    headers: {},
    json: function () { return null; }
  };
}

function clampTimeout(timeout, fallback) {
  if (timeout === undefined || timeout === null) return fallback || 4000;
  var n = Number(timeout);
  if (!isFinite(n)) return fallback || 4000;
  return Math.max(500, Math.round(n));
}

function extGet(url, headers, timeout) {
  if (isHostCoolingDown(url)) return failedResponse(429);
  reserveRequests(1);
  var r;
  try {
    r = myspoti.http.get(url, {
      headers: headers || {},
      timeout: clampTimeout(timeout, 4000)
    });
  } catch (e) {
    if (isRateLimitMessage(e)) throw rateLimitedError(60000);
    var msg = String((e && e.message) || e || '');
    recordHostFailure(url, CONNECT_ERR_RE.test(msg) ? 'connect' : 'timeout');
    myspoti.log('[Aster] http.get threw: ' + msg);
    return failedResponse(0);
  }
  if (r && r.status === 429) {
    var wait = retryAfterMs(r, 30000);
    coolDownHost(url, wait);
    myspoti.log('[Aster] HTTP 429 from ' + urlHost(url));
    return r;
  }
  var out = r || failedResponse(0);
  recordHostResponse(url, out);
  return out;
}

function qbzCall(path, options) {
  options = options || {};
  return extGet(QOBUZ_API_BASE + path, options.headers || {}, options.timeout);
}

// Runs up to 4 heterogeneous GET requests concurrently when http.all is available.
// Each entry: { url, headers?, timeout? }
function httpAll(reqList) {
  reqList = reqList || [];
  if (!reqList.length) return [];

  var results = [];
  var activeIdx = [];
  var activeReqs = [];
  var i;

  for (i = 0; i < reqList.length; i++) {
    results.push(failedResponse(429));
    if (!isHostCoolingDown(reqList[i].url)) {
      activeIdx.push(i);
      activeReqs.push({
        url: reqList[i].url,
        method: 'GET',
        headers: reqList[i].headers || {},
        timeout: clampTimeout(reqList[i].timeout, 3500)
      });
    }
  }
  if (!activeReqs.length) return results;

  var useBatch = activeReqs.length > 1 &&
                 myspoti.features &&
                 myspoti.features.indexOf('http.all') >= 0;

  if (useBatch) {
    for (var start = 0; start < activeReqs.length; start += 4) {
      var chunk = activeReqs.slice(start, start + 4);
      var chunkIdx = activeIdx.slice(start, start + 4);
      reserveRequests(chunk.length);
      var answers = [];
      try {
        answers = myspoti.http.all(chunk) || [];
      } catch (e) {
        if (isRateLimitMessage(e)) throw rateLimitedError(60000);
        var bMsg = String((e && e.message) || e || '');
        if (CONNECT_ERR_RE.test(bMsg)) {
          for (i = 0; i < chunk.length; i++) {
            var ch = urlHost(chunk[i].url);
            if (ch && bMsg.toLowerCase().indexOf(ch) >= 0) {
              recordHostFailure(chunk[i].url, 'connect');
            }
          }
        }
        myspoti.log('[Aster] http.all threw: ' + bMsg);
        answers = [];
      }
      for (i = 0; i < chunkIdx.length; i++) {
        var r = answers[i] || failedResponse(0);
        if (r.status === 429) coolDownHost(chunk[i].url, retryAfterMs(r, 30000));
        else recordHostResponse(chunk[i].url, r);
        results[chunkIdx[i]] = r;
      }
    }
  } else {
    for (i = 0; i < activeReqs.length; i++) {
      results[activeIdx[i]] = extGet(activeReqs[i].url, activeReqs[i].headers, activeReqs[i].timeout);
    }
  }
  return results;
}

function fetchBodies(urls, timeoutMs) {
  var reqs = [];
  for (var i = 0; i < (urls || []).length; i++) {
    reqs.push({ url: urls[i], timeout: timeoutMs });
  }
  var responses = httpAll(reqs);
  var bodies = [];
  for (var j = 0; j < responses.length; j++) {
    bodies.push(safeJson(responses[j]));
  }
  return bodies;
}

// ---------------------------------------------------------------------
// Matching, normalization, caching & LRC parsing
// ---------------------------------------------------------------------
var FOLD_MAP = {
  'à':'a','á':'a','â':'a','ã':'a','ä':'a','å':'a','ā':'a','ă':'a','ą':'a',
  'ç':'c','ć':'c','č':'c','ď':'d','đ':'d',
  'è':'e','é':'e','ê':'e','ë':'e','ē':'e','ĕ':'e','ė':'e','ę':'e','ě':'e',
  'ğ':'g','ġ':'g','ì':'i','í':'i','î':'i','ï':'i','ĩ':'i','ī':'i','į':'i','ı':'i',
  'ñ':'n','ń':'n','ň':'n',
  'ò':'o','ó':'o','ô':'o','õ':'o','ö':'o','ø':'o','ō':'o','ő':'o',
  'ŕ':'r','ř':'r','ś':'s','ş':'s','š':'s','ș':'s',
  'ť':'t','ț':'t','ù':'u','ú':'u','û':'u','ü':'u','ũ':'u','ū':'u','ů':'u','ű':'u','ų':'u',
  'ý':'y','ÿ':'y','ź':'z','ż':'z','ž':'z',
  'ß':'ss','æ':'ae','œ':'oe','ł':'l'
};

function asciiFold(value) {
  var s = String(value === null || value === undefined ? '' : value);
  var out = '';
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    var lo = ch.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(FOLD_MAP, lo)) {
      var rep = FOLD_MAP[lo];
      out += (ch !== lo && rep.length === 1) ? rep.toUpperCase() : rep;
    } else {
      out += ch;
    }
  }
  return out;
}

function normText(value) {
  return asciiFold(value)
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/\$/g, 's')
    .replace(/\bpt\.?\s*(\d+)/g, 'part$1')
    .replace(PUNCT, '');
}

function tokens(value) {
  var parts = String(value === null || value === undefined ? '' : value)
    .toLowerCase().split(/[,/&;]|\bfeat\.?|\bft\.?|\band\b/);
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var n = normText(parts[i]);
    if (n) out.push(n);
  }
  return out;
}

function getArtistString(track) {
  if (!track) return '';
  if (Array.isArray(track.artists) && track.artists.length > 0) {
    return track.artists.map(function (a) {
      return typeof a === 'string' ? a : (a && a.name ? a.name : '');
    }).filter(Boolean).join(', ');
  }
  return String(track.artist || track.artistNames || '');
}

function sameIsrc(a, b) {
  return !!(a && b && String(a).toUpperCase() === String(b).toUpperCase());
}

function isrcConflict(track, candidate) {
  return !!(track && candidate && track.isrc && candidate.isrc &&
            !sameIsrc(track.isrc, candidate.isrc));
}

var VERSION_MISMATCH_RE = /\b(?:live|remix|rmx|re[\s\-]?mixer|rework|lofi|lo[\s\-]?fi|slowed|reverb|sped\s*up|speed\s*up|nightcore|daycore|8[\s\-]?bit|8d(?:\s*audio)?|bass\s*boost(?:ed)?|instrumental|karaokey?|acoustic|cover|tribute|flip|mashup|demo|commentary|unplugged|a\s*cappella|acapella|ringtone|emulation|parody|dance\s*mix|club\s*mix|dub\s*mix|extended\s*mix|bootleg|orchestral|symphonic|choir|medley|bossa\s*nova|string\s*quartet|music\s*box|lullaby|babies\s*go|rendition|made\s*famous\s*by|originally\s*(?:performed|by)|in\s*the\s*style\s*of|piano\s*(?:cover|version|instrumental|rendition)|guitar\s*(?:cover|version)|violin\s*(?:cover|version)|cello\s*(?:cover|version)|vocal\s*version|phonk|triple\s*layered|performed\s*by|style\s*of|stripped|reimagined|tiny\s*desk|spotify\s*singles|colors\s*show|bbc\s*session|sing[\s\-]?along|chipmunk)\b|翻自|翻唱|伴奏|纯音乐|降调|升调|慢摇/gi;
var ALBUM_MISMATCH_RE = /\b(?:karaokey?|tribute|lullaby|renditions?|babies\s*go|in\s*the\s*style\s*of|originally\s*(?:performed|by)|made\s*famous|string\s*quartet|piano\s*(?:cover|covers|dreamers|tribute|instrumentals?|versions?)|acoustic\s*covers?|lofi\s*covers?|lo[\s\-]?fi\s*(?:covers?|instrumentals?|beats?)|instrumental\s*covers?|popular\s*covers?|cover\s+of|performs|backing\s*track|exercise\s*for|ministry\s+of\s+sound|live\s+(?:at|in|from|on|sessions?|album|concert|recording)|unplugged|tiny\s*desk|bbc\s+session|spotify\s+singles|colors\s+show)\b|\b(?:dreamers|players?|band|quartet|orchestra|ensemble|trio|duo|piano|guitar|violin|cello|choir|kids|babies|singers?|symphony|allstars)\s+(?:play|plays|perform|performs)\b|\(\s*cover\b|翻自|翻唱|伴奏/gi;
var ARTIST_MISMATCH_RE = /\b(?:karaokey?|tribute|piano\s*(?:covers?|dreamers|tribute|players?)|string\s*quartet|symphony\s*orchestra|rockabye|babies\s*go|lullaby|slowed\s*\+|sped\s*up|nightcore|daycore|bass\s*boost(?:ed)?|lofi\s*fruits|8d\s*audio|bossa\s*nova\s*vine|no\/vox)\b/gi;
var EDITION_DIFF_RE = /\b(?:taylor'?s\s+version|from\s+the\s+vault|2:00\s*am\s*version|new\s+mix|alt(?:ernative)?\s+version|vip\s+mix|radio\s+edit|clean\s+version|extended\s+version|special\s+edition|bonus\s+track|rough\s+mix|re[\s\-]?recorded|mono\s+mix|remake|true\s+electric|single\s+edit)\b/gi;

function cleanBaseTitle(title) {
  var s = String(title || '').trim();
  // Strip featured credits, soundtrack "(From ...)" / "- From ...", and remaster/mix/release tags
  s = s.replace(/\s*[\(\[](?:feat|ft|with)\.?\s+[^\)\]]+[\)\]]/ig, '');
  s = s.replace(/\s*[\(\[]from\s+[^\)\]]+[\)\]]/ig, '');
  s = s.replace(/\s*[\(\[]original\s+(?:motion\s+picture\s+)?soundtrack[^\)\]]*[\)\]]/ig, '');
  s = s.replace(/\s*[\(\[](?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?[^\)\]]*[\)\]]/ig, '');
  s = s.replace(/\s*[\(\[](?:explicit|clean|bonus\s+track|album\s+version|single\s+version|mono|stereo)[\)\]]/ig, '');
  s = s.replace(/\s*[\-\u2013\u2014]\s*(?:from\s+.+|(?:\d{4}\s+)?remaster(?:ed)?.*|\d{4}\s+mix|single\s+version|album\s+version|radio\s+edit|original\s+motion\s+picture\s+soundtrack.*)$/ig, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s || String(title || '').trim();
}

function hasPatternMismatch(regex, allowedText, foundText) {
  var w = String(allowedText || '');
  var f = String(foundText || '');
  if (!f) return false;
  regex.lastIndex = 0;
  var m;
  while ((m = regex.exec(f)) !== null) {
    var tok = m[0];
    if (/^[a-z0-9\s\-'+:/]+$/i.test(tok)) {
      var esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s\-]+/g, '[\\s\\-]?');
      if (!(new RegExp('(?:^|\\W)' + esc + '(?:$|\\W)', 'i').test(w))) return true;
    } else if (w.indexOf(tok) < 0) {
      return true;
    }
  }
  return false;
}

function hasVersionMismatch(wantedTitle, foundTitle) {
  return hasPatternMismatch(VERSION_MISMATCH_RE, wantedTitle, foundTitle);
}

function titleScore(wanted, found) {
  var a = normText(wanted);
  var b = normText(found);
  if (!a || !b) return 0;
  if (a === b) return 50;
  var ca = normText(cleanBaseTitle(wanted));
  var cb = normText(cleanBaseTitle(found));
  if (ca && cb && ca === cb && !hasVersionMismatch(wanted, found)) return 45;
  if (a.length >= 4 && b.length >= 4 && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0)) {
    var r = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    return r >= 0.5 ? 25 : 15;
  }
  if (ca.length >= 4 && cb.length >= 4 && (ca.indexOf(cb) >= 0 || cb.indexOf(ca) >= 0)) {
    var cr = Math.min(ca.length, cb.length) / Math.max(ca.length, cb.length);
    return cr >= 0.5 ? 20 : 12;
  }
  return 0;
}

function matchArtistDetails(artist, candidate) {
  var wanted = tokens(artist);
  var wantedFull = normText(artist);
  if (wantedFull && wanted.indexOf(wantedFull) < 0) wanted.push(wantedFull);
  var primaryRaw = (candidate.performer && candidate.performer.name) || '';
  var primaryToks = tokens(primaryRaw);
  var primaryFull = normText(primaryRaw);
  if (primaryFull && primaryToks.indexOf(primaryFull) < 0) primaryToks.push(primaryFull);
  // Use filtered artist-only credits when available (ignores Qobuz Composer/Producer/Re-Mixer roles)
  var creditStr = candidate.artistCredits !== undefined ? candidate.artistCredits : candidate.performers;
  var allToks = primaryToks.concat(tokens(creditStr));
  if (!wanted.length || !allToks.length) return { matched: false, exact: false, primary: false };

  var i, j, a, b;
  for (i = 0; i < wanted.length; i++) {
    a = wanted[i];
    if (a.length < 2) continue;
    for (j = 0; j < primaryToks.length; j++) {
      if (a === primaryToks[j]) return { matched: true, exact: true, primary: true };
    }
  }
  for (i = 0; i < wanted.length; i++) {
    a = wanted[i];
    if (a.length < 2) continue;
    for (j = 0; j < allToks.length; j++) {
      if (a === allToks[j]) return { matched: true, exact: true, primary: false };
    }
  }
  // Strict partial match: only >=5 char tokens and never accept cover/tribute suffix performers.
  if (hasPatternMismatch(ARTIST_MISMATCH_RE, artist, primaryRaw) ||
      hasPatternMismatch(VERSION_MISMATCH_RE, artist, primaryRaw)) {
    return { matched: false, exact: false, primary: false };
  }
  for (i = 0; i < wanted.length; i++) {
    a = wanted[i];
    if (a.length < 5) continue;
    for (j = 0; j < primaryToks.length; j++) {
      b = primaryToks[j];
      if (b.length >= 5 && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0)) {
        return { matched: true, exact: false, primary: true };
      }
    }
  }
  return { matched: false, exact: false, primary: false };
}

function artistScore(artist, candidate) {
  return matchArtistDetails(artist, candidate).matched;
}

function scoreCandidate(track, candidate, diffMs) {
  var artistStr = getArtistString(track);
  var hasWantedArtist = normText(artistStr).length > 0;
  var ts = titleScore(track.title, candidate.title);
  var exactBaseTitle = ts >= 45;
  var ad = matchArtistDetails(artistStr, candidate);
  var as = ad.matched;
  var primaryRaw = (candidate.performer && candidate.performer.name) || '';
  var foundAlbumRaw = (candidate.album && candidate.album.title) || '';

  var titleMismatch = hasVersionMismatch(track.title, candidate.title);
  var albumMismatch = hasPatternMismatch(ALBUM_MISMATCH_RE, (track.title || '') + ' ' + (track.album || ''), foundAlbumRaw);
  var artistMismatch = hasPatternMismatch(ARTIST_MISMATCH_RE, (track.title || '') + ' ' + artistStr, primaryRaw);
  var remixMismatch = !!candidate.isRemixer && !hasVersionMismatch('remix', track.title) && !/remix|rework|flip/i.test(track.title || '');
  var mismatch = titleMismatch || albumMismatch || artistMismatch || remixMismatch;
  var editionDiff = hasPatternMismatch(EDITION_DIFF_RE, track.title || '', candidate.title || '');

  var score = ts + (ad.exact ? 35 : (as ? 22 : 0)) + (ad.primary ? 5 : 0) - (mismatch ? 80 : 0) - (editionDiff ? 18 : 0);

  var album = normText(track.album);
  var foundAlbum = normText(foundAlbumRaw);
  var albumMatch = false;
  if (album && foundAlbum &&
      (album === foundAlbum ||
       (album.length >= 4 && foundAlbum.length >= 4 &&
        (album.indexOf(foundAlbum) >= 0 || foundAlbum.indexOf(album) >= 0)))) {
    albumMatch = true;
    score += 12;
  }

  var soft = false;
  var verySoft = false;
  if (diffMs !== null) {
    if (diffMs <= 1000) score += 40;
    else if (diffMs <= 2000) score += 28;
    else if (diffMs <= 3000) score += 14;
    else if (diffMs <= 5000) score += 0;
    else if (diffMs <= 8000 && exactBaseTitle && as && !mismatch) {
      // Handles 5-8s trailing-silence / catalog differences (e.g. Sadderdaze 245s vs 250.8s)
      score -= 10;
      soft = true;
    } else if (diffMs <= 15000 && exactBaseTitle && ad.exact && albumMatch && !mismatch && !editionDiff) {
      // Niche/indie masters with 8-15s intro/outro differences when title+artist+album all match
      score -= 20;
      soft = true;
      verySoft = true;
    } else score -= 60;
  }

  // HARD ACCURACY RULE: when the source track specifies an artist, NEVER let a wrong-artist
  // cover/tribute/karaoke/stealth-live/remix recording qualify (even in 24-bit Hi-Res!).
  var artistOk = !hasWantedArtist || as;
  var ok = artistOk && !albumMismatch && !artistMismatch && !remixMismatch && score >= 55 &&
    (ts > 0 || (as && diffMs !== null && diffMs <= 1500));
  return {
    score: score,
    ok: ok,
    mismatch: mismatch,
    albumMismatch: albumMismatch,
    artistMismatch: artistMismatch,
    editionDiff: editionDiff,
    exactBaseTitle: exactBaseTitle,
    albumMatch: albumMatch,
    ts: ts,
    as: as,
    exactArtist: ad.exact,
    primaryArtist: ad.primary,
    soft: soft,
    verySoft: verySoft
  };
}

function pickBestTracks(track, items, preferHiRes) {
  var durMs = trackDurationMs(track);
  var matches = [];
  for (var i = 0; i < (items || []).length; i++) {
    var candidate = items[i];
    if (!candidate || !candidate.id) continue;
    if (candidate.streamable === false && !candidate.catalogUnstreamable) continue;
    var isrcMatch = sameIsrc(track.isrc, candidate.isrc);
    var conflict = !isrcMatch && isrcConflict(track, candidate);
    var diff = null;
    if (durMs && candidate.duration) {
      diff = Math.abs(candidate.duration * 1000 - durMs);
      if (!isrcMatch && diff > 15000) continue;
    }
    var scored = scoreCandidate(track, candidate, diff);
    // Allow alternate-ISRC editions ONLY when unmistakably the same studio recording
    // (fixes Warner/Atlantic 24-bit Hi-Res masters like Chase Atlantic Consume/Swim/Into It).
    if (conflict) {
      var sameRecordingMaster = scored.as && scored.exactBaseTitle && !scored.mismatch &&
        !scored.editionDiff && (scored.albumMatch || (diff !== null && diff <= 2000));
      if (!sameRecordingMaster) continue;
    }
    if (!isrcMatch && !scored.ok) continue;
    var strong = isrcMatch || (!scored.soft && !scored.mismatch && !scored.editionDiff && scored.as && scored.ts >= 40 && scored.score >= 85);
    matches.push({
      item: candidate,
      isrcMatch: isrcMatch,
      mismatch: scored.mismatch,
      editionDiff: scored.editionDiff,
      exactArtist: scored.exactArtist || isrcMatch,
      primaryArtist: scored.primaryArtist || isrcMatch,
      albumMatch: scored.albumMatch,
      strong: strong,
      catalogUnstreamable: !!candidate.catalogUnstreamable,
      soft: scored.soft && !isrcMatch,
      verySoft: scored.verySoft && !isrcMatch,
      score: scored.score,
      diff: diff !== null ? diff : 99999,
      tier: Number(candidate.hiResTier) || 0,
      sr: Number(candidate.maxSampleRate || candidate.metaSampleRate) || 0,
      br: Number(candidate.metaBitrate) || 0
    });
  }
  if (!matches.length) return { primary: null, alt: null, alts: [] };

  matches.sort(function (a, b) {
    // 1. Studio/requested version before Live/Remix/Cover/Karaoke/8-Bit/Lofi mismatches
    if (a.mismatch !== b.mismatch) return a.mismatch ? 1 : -1;
    // 2. Exact edition before Taylor's Version / Radio Edit / New Mix / alternate editions
    if (a.editionDiff !== b.editionDiff) return a.editionDiff ? 1 : -1;
    // 3. Normal <=5s before soft 5-8s before exact-album 8-15s catalog differences
    if (a.verySoft !== b.verySoft) return a.verySoft ? 1 : -1;
    if (a.soft !== b.soft) return a.soft ? 1 : -1;
    // 4. Primary artist match before featured/secondary artist match
    if (a.primaryArtist !== b.primaryArtist) return a.primaryArtist ? -1 : 1;
    // 5. Exact artist token match before substring artist match
    if (a.exactArtist !== b.exactArtist) return a.exactArtist ? -1 : 1;
    // 6. Confident title+artist+duration matches before weak partial matches
    if (a.strong !== b.strong) return a.strong ? -1 : 1;
    // 6b. Prefer catalog-streamable entries over region-flagged unstreamable fallback entries
    if (a.catalogUnstreamable !== b.catalogUnstreamable) return a.catalogUnstreamable ? 1 : -1;
    // 7. Within verified genuine original recordings, prioritize Hi-Res tier & sample rate!
    if (preferHiRes) {
      if (b.tier !== a.tier) return b.tier - a.tier;
      if (b.sr !== a.sr) return b.sr - a.sr;
    }
    // 8. Exact ISRC, matching album, score, bitrate, and closest duration
    if (a.isrcMatch !== b.isrcMatch) return a.isrcMatch ? -1 : 1;
    if (a.albumMatch !== b.albumMatch) return a.albumMatch ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    if (b.br !== a.br) return b.br - a.br;
    return a.diff - b.diff;
  });

  var primary = matches[0].item;
  var alts = [];
  var seenIds = {};
  seenIds[primary.id] = true;
  for (var k = 1; k < matches.length && alts.length < 3; k++) {
    var cand = matches[k].item;
    if (!seenIds[cand.id]) {
      seenIds[cand.id] = true;
      alts.push(cand);
    }
  }
  return { primary: primary, alt: alts[0] || null, alts: alts };
}

function pickTrack(track, items) {
  return pickBestTracks(track, items, true).primary;
}

function primaryArtistName(track) {
  if (!track) return '';
  if (Array.isArray(track.artists) && track.artists.length) {
    var first = track.artists[0];
    var firstName = typeof first === 'string' ? first.trim() : String((first && first.name) || '').trim();
    if (firstName) return firstName;
  }
  var raw = typeof track.artist === 'string' ? track.artist.trim() : getArtistString(track).trim();
  if (!raw) return '';
  // Preserve names containing internal commas like "Tyler, The Creator"
  if (/,\s*the\s+[a-z]/i.test(raw) && raw.split(',').length === 2) return raw;
  var parts = raw.split(/\s*(?:,|;|\bfeat\.?|\bft\.?)\s*/i);
  return (parts[0] || raw).trim();
}

function secondArtistName(track) {
  if (!track) return '';
  var first = primaryArtistName(track).toLowerCase();
  if (Array.isArray(track.artists) && track.artists.length > 1) {
    for (var i = 1; i < track.artists.length; i++) {
      var a = track.artists[i];
      var name = typeof a === 'string' ? a.trim() : String((a && a.name) || '').trim();
      if (name && name.toLowerCase() !== first) return name;
    }
  }
  var parts = String(track.artist || '').split(/[,/&;]|\bfeat\.?|\bft\.?/i);
  for (var j = 1; j < parts.length; j++) {
    var p = parts[j].trim();
    if (p && p.toLowerCase() !== first) return p;
  }
  return '';
}

function queriesFor(track) {
  var rawTitle = String(track.title || '').trim();
  var cleanTitle = cleanBaseTitle(rawTitle);
  var artist = primaryArtistName(track);
  var artist2 = secondArtistName(track);
  var album = cleanBaseTitle(String(track.album || '').trim());
  var queries = [], seen = {};
  function add(q) {
    q = String(q || '').replace(/\s+/g, ' ').trim();
    if (!q || seen[q]) return;
    seen[q] = true;
    queries.push(q);
  }
  add(cleanTitle && artist ? cleanTitle + ' ' + artist : (cleanTitle || artist));
  var folded = asciiFold(cleanTitle && artist ? cleanTitle + ' ' + artist : (cleanTitle || artist));
  if (folded) add(folded);
  if (cleanTitle && artist2) add(cleanTitle + ' ' + artist2);
  if (cleanTitle && album && normText(album) !== normText(cleanTitle)) add(cleanTitle + ' ' + album);
  if (rawTitle && rawTitle !== cleanTitle && artist) add(rawTitle + ' ' + artist);
  if (cleanTitle && artist) add(artist + ' ' + cleanTitle);
  if (cleanTitle) add(cleanTitle);
  if (rawTitle && rawTitle !== cleanTitle) add(rawTitle);
  return queries;
}

function findCacheKey(track) {
  return [
    normText(track.title),
    normText(getArtistString(track)),
    normText(track.album),
    Math.round(trackDurationMs(track) / 500),
    String(track.isrc || '').toUpperCase()
  ].join('|');
}

function cacheGet(store, key) {
  var entry = store[key];
  if (!entry) return null;
  if (entry.expires && entry.expires <= Date.now()) {
    delete store[key];
    return null;
  }
  return entry;
}

function cachePut(store, max, key, entry) {
  var now = Date.now();
  var keys = Object.keys(store);
  if (keys.length >= max && !Object.prototype.hasOwnProperty.call(store, key)) {
    for (var i = 0; i < keys.length; i++) {
      var ek = keys[i];
      if (store[ek] && store[ek].expires && store[ek].expires <= now) {
        delete store[ek];
      }
    }
    keys = Object.keys(store);
    while (keys.length >= max) {
      delete store[keys[0]];
      keys.shift();
    }
  }
  store[key] = entry;
}

function parseLrc(lrc) {
  var out = [];
  var rows = String(lrc || '').split(/\r?\n/);
  var tag = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  for (var i = 0; i < rows.length; i++) {
    var line = rows[i];
    var times = [];
    var m;
    tag.lastIndex = 0;
    while ((m = tag.exec(line)) !== null) {
      var mins = parseInt(m[1], 10);
      var secs = parseInt(m[2], 10);
      var ms = m[3] ? parseInt((m[3] + '000').slice(0, 3), 10) : 0;
      times.push((mins * 60 + secs) * 1000 + ms);
    }
    var text = line.replace(tag, '').trim();
    if (!text || !times.length) continue;
    for (var j = 0; j < times.length; j++) {
      out.push({ time: Math.round(times[j]), text: text });
    }
  }
  out.sort(function (a, b) { return a.time - b.time; });
  return out;
}

function stripLrcTags(lrc) {
  return String(lrc || '')
    .replace(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '')
    .replace(/^\s*\[(?:ar|ti|al|by|offset|length|re|ve|id):[^\]]*\]\s*$/gim, '')
    .split(/\r?\n/)
    .map(function (s) { return s.trim(); })
    .filter(Boolean)
    .join('\n');
}

// ---------------------------------------------------------------------
// Binary header & Range probe helpers (works with both 302 and auto-follow)
// ---------------------------------------------------------------------
function parseFlacStreamInfo(body) {
  if (!body || body.length < 26 || body.indexOf('fLaC') !== 0) return {};
  for (var i = 0; i < 26; i++) {
    if (body.charCodeAt(i) > 255) return {};
  }
  var blockType = body.charCodeAt(4) & 0x7F;
  var blockLen = (body.charCodeAt(5) << 16) |
                 (body.charCodeAt(6) << 8) |
                 body.charCodeAt(7);
  if (blockType !== 0 || blockLen !== 34) return {};
  var b18 = body.charCodeAt(18);
  var b19 = body.charCodeAt(19);
  var b20 = body.charCodeAt(20);
  var b21 = body.charCodeAt(21);
  var sr = ((b18 << 12) | (b19 << 4) | (b20 >>> 4)) >>> 0;
  var ch = ((b20 >>> 1) & 0x07) + 1;
  var bd = (((b20 & 0x01) << 4) | (b21 >>> 4)) + 1;
  var validRates = [8000, 11025, 12000, 16000, 22050, 24000, 32000,
                    44100, 48000, 64000, 88200, 96000, 128000, 176400, 192000, 352800, 384000];
  if (validRates.indexOf(sr) < 0) return {};
  if (ch < 1 || ch > 8) return {};
  if (bd !== 16 && bd !== 20 && bd !== 24 && bd !== 32) return {};
  return { sampleRate: sr, bitDepth: bd, channels: ch };
}

function isMpegAudioHeader(body) {
  if (!body || body.length < 2) return false;
  var b0 = body.charCodeAt(0);
  var b1 = body.charCodeAt(1);
  return b0 === 0xFF && b1 <= 255 && (b1 & 0xE0) === 0xE0;
}

function parseProbeResponse(r, url, durMs) {
  if (!r || r.error || (r.status !== 200 && r.status !== 206)) return null;
  var ct = headerValue(r.headers, 'content-type').toLowerCase();
  if (ct.indexOf('text/') === 0 || ct.indexOf('json') >= 0 ||
      ct.indexOf('html') >= 0 || ct.indexOf('xml') >= 0 ||
      ct.indexOf('dash') >= 0 || ct.indexOf('mpegurl') >= 0) {
    return null;
  }

  var disp = headerValue(r.headers, 'content-disposition').toLowerCase();
  var total = 0;
  var cr = /\/(\d+)\s*$/.exec(headerValue(r.headers, 'content-range'));
  if (cr) total = parseInt(cr[1], 10) || 0;
  else if (r.status === 200) total = parseInt(headerValue(r.headers, 'content-length') || '0', 10) || 0;

  var body = String(r.body || '');
  var durSec = durMs > 0 ? durMs / 1000 : 0;
  var kbps = (total > 0 && durSec > 0) ? Math.round((total * 8) / durSec / 1000) : 0;

  var fmt = '';
  if (body.indexOf('fLaC') === 0) fmt = 'flac';
  else if (body.indexOf('ID3') === 0 || isMpegAudioHeader(body)) fmt = 'mp3';
  else if (body.substring(4, 8) === 'ftyp') fmt = 'm4a';
  else if (/\.flac(?:["';?\s]|$)/i.test(disp) || /\.flac(?:\?|$)/i.test(url) || ct.indexOf('flac') >= 0) fmt = 'flac';
  else if (/\.m4a(?:["';?\s]|$)/i.test(disp) || /\.m4a(?:\?|$)/i.test(url) || ct.indexOf('mp4') >= 0 || ct.indexOf('m4a') >= 0 || ct.indexOf('aac') >= 0) fmt = 'm4a';
  else if (/\.mp3(?:["';?\s]|$)/i.test(disp) || /\.mp3(?:\?|$)/i.test(url) || ct.indexOf('mpeg') >= 0 || ct.indexOf('mp3') >= 0) fmt = 'mp3';

  // NetEase CDNs label FLAC responses as "audio/mpeg; charset=UTF-8". If binary
  // body was stripped by the runtime, a >400 kbps file from a FLAC request is FLAC.
  if (fmt === 'mp3' && !body && kbps > 400 && /[?&]br=(?:2000|999)\b/.test(url)) {
    fmt = 'flac';
  }

  if (!fmt) return null;
  var minBytes = (durMs > 0 && durMs < 20000) ? 32000 : 250000;
  if (total > 0 && total < minBytes) return null;

  // Reject 30-second VIP trial clips
  if (kbps > 0) {
    if (fmt === 'flac' && durSec >= 60 && kbps < 320) return null;
    if (fmt !== 'flac' && kbps < 96) return null;
  }

  var flacInfo = fmt === 'flac' ? parseFlacStreamInfo(body) : {};
  return {
    format: fmt,
    totalBytes: total,
    kbps: kbps,
    bitDepth: flacInfo.bitDepth,
    sampleRate: flacInfo.sampleRate
  };
}

function probeMediaUrl(url, timeout, durMs) {
  if (timeout < 600) return null;
  var r = extGet(url, { 'Range': 'bytes=0-2047', 'Accept': '*/*' }, timeout);
  return parseProbeResponse(r, url, durMs);
}

// ---------------------------------------------------------------------
// ARCOD (zero-config Hi-Res FLAC via arcod.xyz, limit max 20)
// ---------------------------------------------------------------------
function isArcodHealthy() {
  return arcodBadUntil <= Date.now() && !isHostCoolingDown(ARCOD_API_BASE);
}

function markArcodBad(reason, ms) {
  var dur = ms || 60000;
  var until = Date.now() + dur;
  if (until > arcodBadUntil) {
    arcodBadUntil = until;
    myspoti.log('[Aster] ARCOD bypassed ' + Math.round(dur / 1000) + 's (' + reason + ')');
  }
}

function isValidArcodTracksBody(body) {
  return !!(body && body.success !== false && body.data && body.data.tracks && Array.isArray(body.data.tracks.items));
}

function parseArcodSearchItems(body, allowUnstreamable) {
  if (!isValidArcodTracksBody(body)) return [];
  return parseQobuzSearchItems(body.data, false, allowUnstreamable);
}

function arcodSearchReq(q, timeoutMs) {
  return {
    url: ARCOD_API_BASE + '/api/search?' + myspoti.query({
      q: q, type: 'track', limit: ARCOD_LIMIT
    }),
    headers: { 'Accept': 'application/json' },
    timeout: clampTimeout(timeoutMs, 2400)
  };
}

function arcodStreamReq(itemId, fmt, timeoutMs) {
  return {
    url: ARCOD_API_BASE + '/api/player/stream/' + encodeURIComponent(String(itemId)) +
         '?quality=' + encodeURIComponent(String(fmt)),
    headers: { 'Accept': 'application/json' },
    timeout: clampTimeout(timeoutMs, 2800)
  };
}

function arcodNicheQueries(track, queries, round1Valid) {
  var out = [], seen = {};
  function add(q) {
    q = String(q || '').replace(/\s+/g, ' ').trim();
    if (!q || seen[q]) return;
    seen[q] = true;
    out.push(q);
  }
  var isrc = String((track && track.isrc) || '').trim().toUpperCase();
  if (isrc) add(isrc);
  var start = round1Valid ? 1 : 0;
  for (var i = start; i < queries.length && out.length < 4; i++) {
    add(queries[i]);
  }
  return out;
}

function runArcodQueries(queries, timeoutMs, seen, pool, stats) {
  if (!queries.length || !isArcodHealthy()) return false;
  var reqs = [];
  for (var i = 0; i < queries.length; i++) {
    reqs.push(arcodSearchReq(queries[i], timeoutMs));
  }
  var resps = httpAll(reqs);
  var anyOk = false;
  var rawTotal = 0;
  for (var j = 0; j < resps.length; j++) {
    var r = resps[j];
    if (r && (r.status === 429 || r.status === 503)) {
      markArcodBad('http-' + r.status, retryAfterMs(r, 30000));
      break;
    }
    if (r && (r.status === 401 || r.status === 403)) {
      markArcodBad('http-' + r.status, 60000);
      break;
    }
    var body = safeJson(r);
    if (!isValidArcodTracksBody(body)) continue;
    anyOk = true;
    var rawItems = body.data.tracks.items;
    rawTotal += rawItems.length;
    var items = parseArcodSearchItems(body, false);
    for (var k = 0; k < items.length; k++) {
      if (seen[items[k].id]) continue;
      seen[items[k].id] = true;
      pool.push(items[k]);
    }
  }
  if (stats) {
    stats.ok = stats.ok || anyOk;
    stats.raw = (stats.raw || 0) + rawTotal;
  }
  return anyOk;
}

function buildArcodMedia(r, body, item, requestedFmt, trackDurMs, isrcMatched, deadline, skipProbe) {
  if (!r) return null;
  if (r.status === 429 || r.status === 503) {
    markArcodBad('http-' + r.status, retryAfterMs(r, 30000));
    return null;
  }
  if (r.status === 401 || r.status === 403) {
    markArcodBad('http-' + r.status, 60000);
    return null;
  }
  if (r.status !== 200 || !body || !isHttpUrl(body.url)) {
    if (r.status && r.status !== 404) {
      myspoti.log('[Aster] ARCOD stream failed id=' + (item ? item.id : '?') + ' st=' + r.status);
    }
    return null;
  }
  var ct = String(body.mimeType || body.mime_type || '').toLowerCase();
  var qNum = Number(body.quality != null ? body.quality : requestedFmt) || 0;
  var isMp3 = qNum === 5 || ct.indexOf('mpeg') >= 0 || ct.indexOf('mp3') >= 0;
  var fmt = isMp3 ? 'mp3' : 'flac';
  var initBd;
  var initSr;
  if (!isMp3) {
    if (qNum === 6) {
      initBd = 16;
      initSr = 44100;
    } else if (item && Number(item.maxBitDepth) > 0) {
      initBd = Number(item.maxBitDepth);
      initSr = Number(item.maxSampleRate) > 0 ? Number(item.maxSampleRate) : undefined;
    } else {
      initBd = (qNum === 27 || qNum === 7) ? 24 : 16;
    }
  }
  var bitDepth = initBd;
  var sampleRate = initSr;
  var kbps = isMp3 ? 320 : undefined;
  var mimeType = isMp3 ? 'audio/mpeg' : mimeForFormat('flac');

  // Verify real FLAC bytes & exact STREAMINFO bit depth/sample rate with a 2 KB Range GET.
  if (!isMp3 && !skipProbe && deadline - Date.now() >= 650) {
    var pr = extGet(String(body.url), { 'Range': 'bytes=0-2047', 'Accept': '*/*' },
                    Math.min(1100, deadline - Date.now() - 120));
    if (pr && (pr.status === 401 || pr.status === 403 || pr.status === 404 || pr.status >= 500)) {
      myspoti.log('[Aster] ARCOD play probe failed id=' + (item ? item.id : '?') + ' st=' + pr.status);
      return null;
    }
    if (pr && (pr.status === 200 || pr.status === 206)) {
      var pInfo = parseProbeResponse(pr, String(body.url), trackDurMs);
      if (pInfo) {
        fmt = pInfo.format;
        mimeType = mimeForFormat(fmt);
        if (fmt === 'flac') {
          if (pInfo.bitDepth) bitDepth = pInfo.bitDepth;
          if (pInfo.sampleRate) sampleRate = pInfo.sampleRate;
          kbps = undefined;
        } else {
          bitDepth = undefined;
          sampleRate = undefined;
          kbps = pInfo.kbps || 320;
        }
      } else {
        var pCt = headerValue(pr.headers, 'content-type').toLowerCase();
        var pCr = /\/(\d+)\s*$/.exec(headerValue(pr.headers, 'content-range'));
        var pTotal = pCr ? (parseInt(pCr[1], 10) || 0) :
          (pr.status === 200 ? (parseInt(headerValue(pr.headers, 'content-length') || '0', 10) || 0) : 0);
        if (pCt.indexOf('text/') === 0 || pCt.indexOf('json') >= 0 || pCt.indexOf('html') >= 0 ||
            (pTotal > 0 && pTotal < 250000)) {
          return null;
        }
      }
    }
  }

  var media = {
    url: String(body.url),
    mimeType: mimeType,
    format: fmt,
    bitDepth: bitDepth,
    sampleRate: sampleRate,
    kbps: kbps,
    durationMs: trackDurMs || (item && item.duration ? item.duration * 1000 : undefined),
    provider: 'ARCOD',
    isrcMatched: !!isrcMatched
  };
  if (isHiResMedia(media)) media.provider = 'ARCOD Hi-Res';
  return media;
}

function fetchArcodOnce(item, fmt, track, durMs, deadline) {
  var left = deadline - Date.now();
  if (!item || !item.id || !isArcodHealthy() || left < 650) return null;
  var req = arcodStreamReq(item.id, fmt, Math.min(2800, left - 150));
  var r = extGet(req.url, req.headers, req.timeout);
  return buildArcodMedia(r, safeJson(r), item, fmt, durMs, sameIsrc(track.isrc, item.isrc), deadline, false);
}

function fetchArcodBatch(items, fmt, track, durMs, deadline) {
  if (!items || !items.length || !isArcodHealthy()) return [];
  var sorted = items.slice().sort(function (a, b) {
    var td = (Number(b.hiResTier) || 0) - (Number(a.hiResTier) || 0);
    if (td) return td;
    var sd = (Number(b.maxSampleRate) || 0) - (Number(a.maxSampleRate) || 0);
    if (sd) return sd;
    return (Number(b.metaBitrate) || 0) - (Number(a.metaBitrate) || 0);
  });
  var left = deadline - Date.now();
  if (left < 650) return [];
  var timeoutMs = Math.min(2400, left - 150);
  var reqs = [];
  for (var i = 0; i < sorted.length; i++) {
    reqs.push(arcodStreamReq(sorted[i].id, fmt, timeoutMs));
  }
  var resps = httpAll(reqs);
  var medias = [];
  for (var k = 0; k < sorted.length; k++) {
    var m = buildArcodMedia(
      resps[k], safeJson(resps[k]), sorted[k], fmt, durMs,
      sameIsrc(track.isrc, sorted[k].isrc), deadline, false
    );
    if (m) {
      medias.push(m);
      var remMaxSr = 0;
      for (var n = k + 1; n < sorted.length; n++) {
        var nSr = Number(sorted[n].maxSampleRate) || 0;
        if ((Number(sorted[n].hiResTier) || 0) >= 2 && nSr > remMaxSr) remMaxSr = nSr;
      }
      if (isHiResMedia(m) && (Number(m.sampleRate) || 0) >= remMaxSr) break;
    }
  }
  return medias;
}

// ---------------------------------------------------------------------
// Qobuz (direct account token if set, else qbz-api)
// ---------------------------------------------------------------------
function qobuzCatalogAppId() {
  return String(myspoti.settings.get('accountAppId') || '').trim() || QOBUZ_DEFAULT_APP_ID;
}

function qobuzCatalogReq(path, timeoutMs) {
  var appId = qobuzCatalogAppId();
  var sep = path.indexOf('?') >= 0 ? '&' : '?';
  var fullPath = path + sep + 'app_id=' + encodeURIComponent(appId);
  return {
    url: QOBUZ_DIRECT_BASE + fullPath,
    headers: { 'X-App-Id': appId },
    timeout: clampTimeout(timeoutMs, 2600)
  };
}

function isValidQobuzTracksBody(body) {
  return !!(body && body.status !== 'error' && body.tracks && Array.isArray(body.tracks.items));
}

function isValidQobuzAlbumsBody(body) {
  return !!(body && body.status !== 'error' && body.albums && Array.isArray(body.albums.items));
}

function isValidQobuzAlbumDetail(body) {
  return !!(body && body.status !== 'error' && body.tracks && Array.isArray(body.tracks.items));
}

function canUseDirectCatalog() {
  if (qDirectBadUntil && qDirectBadUntil <= Date.now()) {
    qDirectBadUntil = 0;
    qDirectBadCount = 0;
  }
  return qDirectBadUntil <= Date.now() &&
    !isHostCoolingDown(QOBUZ_DIRECT_BASE) &&
    !isHostUnreachable(QOBUZ_DIRECT_BASE);
}

function markDirectBad(reason, force) {
  if (force) {
    qDirectBadCount = 2;
    qDirectBadUntil = Date.now() + 60000;
    myspoti.log('[Aster] qobuz-catalog bypassed 60s (' + reason + ')');
    return;
  }
  qDirectBadCount++;
  if (qDirectBadCount >= 2) {
    qDirectBadUntil = Date.now() + 60000;
    myspoti.log('[Aster] qobuz-catalog bypassed 60s (' + reason + ' x' + qDirectBadCount + ')');
  }
}

function isProxyUnauthResponse(body) {
  if (!body || !Array.isArray(body.restrictions)) return false;
  for (var i = 0; i < body.restrictions.length; i++) {
    var code = body.restrictions[i] && String(body.restrictions[i].code || '');
    if (/UserUnauthenticated/i.test(code)) return true;
  }
  return false;
}

function isProxyUnauth() {
  if (qProxyUnauthUntil && qProxyUnauthUntil <= Date.now()) {
    qProxyUnauthUntil = 0;
    return false;
  }
  return qProxyUnauthUntil > Date.now();
}

function markProxyUnauth() {
  var wasActive = isProxyUnauth();
  qProxyUnauthUntil = Date.now() + 60000;
  if (!wasActive) {
    myspoti.log('[Aster] qbz-mirror UserUnauthenticated — bypassed 60s');
  }
}

function logFileUrlFailure(itemId, r, body) {
  if (!r || r.error) return;
  if (isProxyUnauthResponse(body)) {
    markProxyUnauth();
    return;
  }
  var restr = '';
  if (body && Array.isArray(body.restrictions) && body.restrictions.length) {
    var codes = [];
    for (var i = 0; i < body.restrictions.length && i < 2; i++) {
      codes.push((body.restrictions[i] && body.restrictions[i].code) || 'restricted');
    }
    restr = codes.join(',');
  }
  if (!r.ok || restr || (body && !isHttpUrl(body.url))) {
    myspoti.log('[Aster] file-url id=' + itemId + ' st=' + (r.status || 0) + (restr ? ' restr=' + restr : ''));
  }
}

function qobuzDirectCreds() {
  var token = String(myspoti.settings.get('accountToken') || '').trim();
  if (!token) return null;
  if (directBlockedToken === token && Date.now() < directBlockedUntil) return null;
  return {
    token: token,
    appId: qobuzCatalogAppId(),
    appSecret: String(myspoti.settings.get('accountAppSecret') || '').trim() || QOBUZ_DEFAULT_APP_SECRET
  };
}

function directBlock(cred) {
  directBlockedToken = cred.token;
  directBlockedUntil = Date.now() + 10 * 60 * 1000;
}

function directTrackItem(it, allowUnstreamable) {
  if (!it || !it.id) return null;
  if (it.streamable === false && !allowUnstreamable) return null;
  var copy = {};
  for (var k in it) {
    if (Object.prototype.hasOwnProperty.call(it, k)) copy[k] = it[k];
  }
  copy.id = String(it.id);
  if (it.streamable === false) copy.catalogUnstreamable = true;
  if (it.version) {
    var vStr = String(it.version).trim();
    var tStr = String(it.title || '');
    if (vStr && normText(tStr).indexOf(normText(vStr)) < 0) {
      copy.title = tStr + ' (' + vStr + ')';
    }
  }
  return copy;
}

function directFormatOrder(prefFmt) {
  var f = String(prefFmt);
  if (f === '5') return ['5', '6'];
  if (f === '6') return ['6', '5'];
  if (f === '7') return ['7', '6', '5'];
  return ['27', '7', '6', '5'];
}

function buildDirectFileUrlReq(item, cred, fmt, intent, timeoutMs) {
  var ts = Math.floor(Date.now() / 1000).toString();
  var raw = 'trackgetFileUrlformat_id' + fmt + 'intent' + intent +
            'track_id' + item.id + ts + cred.appSecret;
  var sig = '';
  try { sig = myspoti.util.md5(raw); } catch (e) { return null; }
  var path = '/track/getFileUrl?' + myspoti.query({
    request_ts: ts,
    request_sig: sig,
    track_id: item.id,
    format_id: fmt,
    intent: intent
  });
  return {
    url: QOBUZ_DIRECT_BASE + path,
    headers: { 'X-App-Id': cred.appId, 'X-User-Auth-Token': cred.token },
    timeout: clampTimeout(timeoutMs, 3500)
  };
}

function formatQobuzMedia(body, requestedFmt, trackDurMs, baseProvider, isrcMatched) {
  if (!body || !isHttpUrl(body.url)) return null;
  if (isSampleResponse(body, trackDurMs)) return null;
  var explicitFmt = body.format_id != null ? String(body.format_id) : '';
  var actualFmt = explicitFmt || String(requestedFmt);
  var isMp3 = actualFmt === '5';
  var rawBd = body.bit_depth != null ? body.bit_depth : body.bitDepth;
  var bdNum = Number(rawBd) || 0;
  var bitDepth;
  if (!isMp3) {
    if (bdNum > 0) bitDepth = bdNum;
    else if (explicitFmt === '27' || explicitFmt === '7') bitDepth = 24;
    else bitDepth = 16;
  }
  var rate = body.sampling_rate != null ? body.sampling_rate : body.sample_rate;
  var media = {
    url: String(body.url),
    mimeType: body.mime_type || body.mimeType || mimeForFormat(isMp3 ? 'mp3' : 'flac'),
    format: isMp3 ? 'mp3' : 'flac',
    bitDepth: bitDepth,
    sampleRate: sampleRateHz(rate),
    kbps: isMp3 ? 320 : undefined,
    durationMs: body.duration ? normalizeDurationMs(body.duration, 's') : (trackDurMs || undefined),
    provider: baseProvider,
    isrcMatched: !!isrcMatched
  };
  if (isHiResMedia(media)) media.provider = baseProvider + ' Hi-Res';
  return media;
}

function extractQobuzArtistCredits(rawPerformers) {
  var s = String(rawPerformers || '');
  if (!s) return '';
  var segs = s.split(/\s+[\-\u2013\u2014]\s+/);
  var kept = [];
  for (var i = 0; i < segs.length; i++) {
    var seg = segs[i].trim();
    if (!seg) continue;
    if (/\b(?:main\s*artist|featured\s*artist|primary\s*artist)\b/i.test(seg) &&
        !/\bre[\s\-]?mixer\b/i.test(seg)) {
      var namePart = seg.split(',')[0].trim();
      if (namePart) kept.push(namePart);
    }
  }
  return kept.join(', ');
}

function parseQobuzSearchItems(body, isDirect, allowUnstreamable) {
  var list = (body && body.tracks && Array.isArray(body.tracks.items)) ? body.tracks.items : [];
  var items = [];
  for (var i = 0; i < list.length; i++) {
    var raw = list[i];
    if (!raw || !raw.id) continue;
    if (raw.streamable === false && !allowUnstreamable) continue;
    var it = isDirect ? directTrackItem(raw, allowUnstreamable) : {};
    if (!it) continue;
    if (!isDirect) {
      for (var k in raw) {
        if (Object.prototype.hasOwnProperty.call(raw, k)) it[k] = raw[k];
      }
      it.id = String(raw.id);
    }
    if (raw.streamable === false) it.catalogUnstreamable = true;
    var rawPerf = String(raw.performers || '');
    it.artistCredits = rawPerf ? extractQobuzArtistCredits(rawPerf) : '';
    it.isRemixer = /\bre[\s\-]?mixer\b/i.test(rawPerf);
    var maxBd = Number(raw.maximum_bit_depth) || 0;
    var maxSr = sampleRateHz(raw.maximum_sampling_rate) || 0;
    var hires = !!(raw.hires_streamable || raw.hires);
    it.maxBitDepth = maxBd;
    it.maxSampleRate = maxSr;
    it.hiResTier = (hires && maxBd >= 24) ? 3 : ((maxBd >= 16 || !maxBd) ? 1 : 0);
    it.metaBitrate = maxBd >= 24 ? (maxSr || 44100) * 24 : 0;
    items.push(it);
  }
  return items;
}

function fetchReqBodies(reqs) {
  var responses = httpAll(reqs);
  var bodies = [];
  for (var j = 0; j < responses.length; j++) {
    bodies.push(safeJson(responses[j]));
  }
  return bodies;
}

function runQobuzQueries(queries, timeoutMs, seen, pool, allowProxyFallback, allowUnstreamable, stats) {
  if (!queries.length) return false;
  var anyOk = false;
  var directOk = false;
  var directRaw = 0;
  var directUnstr = 0;
  var directInvalid = false;
  var directErrorJson = false;
  var proxyOk = false;
  var proxyRaw = 0;
  var i, b, j, r, items, bodies, rawList;

  if (canUseDirectCatalog()) {
    var directReqs = [];
    for (i = 0; i < queries.length; i++) {
      directReqs.push(qobuzCatalogReq('/track/search?' +
        myspoti.query({ query: queries[i], limit: TRACK_LIMIT }), timeoutMs));
    }
    var directResps = httpAll(directReqs);
    for (b = 0; b < directResps.length; b++) {
      var dr = directResps[b];
      var db = safeJson(dr);
      if (!isValidQobuzTracksBody(db)) {
        if (dr && dr.ok && !dr.error) {
          directInvalid = true;
          if (db && db.status === 'error') directErrorJson = true;
        }
        continue;
      }
      rawList = db.tracks.items;
      directRaw += rawList.length;
      for (r = 0; r < rawList.length; r++) {
        if (rawList[r] && rawList[r].streamable === false) directUnstr++;
      }
      if (rawList.length > 0) {
        directOk = true;
        anyOk = true;
      }
      items = parseQobuzSearchItems(db, true, allowUnstreamable);
      for (j = 0; j < items.length; j++) {
        if (seen[items[j].id]) continue;
        seen[items[j].id] = true;
        pool.push(items[j]);
      }
    }
    if (directInvalid) {
      markDirectBad('invalid-json', directErrorJson);
    }
  }

  // Fall back to qbz-api search if www.qobuz.com was bypassed, errored, returned invalid/error JSON,
  // or yielded zero usable items (e.g. geo-filtered Indian IP).
  var forceProxy = allowProxyFallback === 'force';
  if (!pool.length && allowProxyFallback !== false &&
      !isHostCoolingDown(QOBUZ_API_BASE) && (forceProxy || !isHostUnreachable(QOBUZ_API_BASE))) {
    var proxyUrls = [];
    var cap = Math.min(2, queries.length);
    for (i = 0; i < cap; i++) {
      proxyUrls.push(QOBUZ_API_BASE + '/qobuz/search/tracks?' +
                     myspoti.query({ q: queries[i], limit: TRACK_LIMIT }));
    }
    bodies = fetchBodies(proxyUrls, timeoutMs);
    for (b = 0; b < bodies.length; b++) {
      if (!isValidQobuzTracksBody(bodies[b])) continue;
      proxyOk = true;
      anyOk = true;
      rawList = bodies[b].tracks.items;
      proxyRaw += rawList.length;
      items = parseQobuzSearchItems(bodies[b], false, false);
      for (j = 0; j < items.length; j++) {
        if (seen[items[j].id]) continue;
        seen[items[j].id] = true;
        pool.push(items[j]);
      }
    }
    if (directRaw === 0 && proxyRaw > 0) {
      markDirectBad('direct-empty', false);
    }
  }
  if (stats) {
    stats.directOk = stats.directOk || directOk;
    stats.directRaw = (stats.directRaw || 0) + directRaw;
    stats.directUnstr = (stats.directUnstr || 0) + directUnstr;
    stats.directInvalid = stats.directInvalid || directInvalid;
    stats.directErrorJson = stats.directErrorJson || directErrorJson;
    stats.proxyOk = stats.proxyOk || proxyOk;
    stats.proxyRaw = (stats.proxyRaw || 0) + proxyRaw;
  }
  return anyOk;
}

function albumSimilarity(wanted, album) {
  var found = normText(album && album.title);
  if (!wanted || !found) return 0;
  if (wanted === found) return 2;
  if (wanted.length >= 3 && found.length >= 3 &&
      (wanted.indexOf(found) >= 0 || found.indexOf(wanted) >= 0)) return 1;
  return 0;
}

function qobuzAlbumFallback(track, deadline, excludeIds, allowProxyFallback, allowUnstreamable) {
  var album = String(track.album || '').trim();
  var artist = primaryArtistName(track);
  if (!album) return null;
  var queries = [];
  if (artist) queries.push((album + ' ' + artist).replace(/\s+/g, ' ').trim());
  queries.push(album);

  var albums = [], seenAlbum = {};
  var useDirectCatalog = canUseDirectCatalog();
  var canProxy = allowProxyFallback !== false &&
                 !isHostCoolingDown(QOBUZ_API_BASE) &&
                 (allowProxyFallback === 'force' || !isHostUnreachable(QOBUZ_API_BASE));
  if (!useDirectCatalog && !canProxy) return null;

  function collectAlbums(bodies, isDirect) {
    var gotItems = 0;
    for (var b = 0; b < bodies.length; b++) {
      var body = bodies[b];
      if (!isValidQobuzAlbumsBody(body)) {
        if (isDirect && body && body.status === 'error') {
          markDirectBad('album-error-json', true);
        }
        continue;
      }
      var list = body.albums.items;
      gotItems += list.length;
      for (var j = 0; j < list.length; j++) {
        var a = list[j];
        if (!a || !a.id || seenAlbum[a.id]) continue;
        seenAlbum[a.id] = true;
        albums.push(a);
      }
    }
    return gotItems;
  }

  function searchAlbumsOnce(q, timeoutMs) {
    var directCount = 0;
    if (canUseDirectCatalog()) {
      directCount = collectAlbums(fetchReqBodies([
        qobuzCatalogReq('/album/search?' + myspoti.query({ query: q, limit: ALBUM_LIMIT }), timeoutMs)
      ]), true);
    }
    if (!directCount && canProxy) {
      collectAlbums(fetchBodies([
        QOBUZ_API_BASE + '/qobuz/search/albums?' + myspoti.query({ q: q, limit: ALBUM_LIMIT })
      ], timeoutMs), false);
    }
  }

  var left1 = deadline - Date.now();
  if (left1 < 900) return null;
  searchAlbumsOnce(queries[0], Math.min(1800, left1 - 350));
  if (!albums.length && queries.length > 1) {
    var left2 = deadline - Date.now();
    if (left2 < 850) return null;
    searchAlbumsOnce(queries[1], Math.min(1600, left2 - 350));
  }
  if (!albums.length) return null;
  var wantedAlbum = normText(album);
  albums.sort(function (a, b) {
    var byTitle = albumSimilarity(wantedAlbum, b) - albumSimilarity(wantedAlbum, a);
    if (byTitle) return byTitle;
    return (Number(b.tracks_count) || 0) - (Number(a.tracks_count) || 0);
  });
  var chosen = albums.slice(0, 3);
  var left3 = deadline - Date.now();
  if (left3 < 650) return null;
  var detailTimeout = Math.min(1800, left3 - 200);
  var details = [];
  var validDetailRows = 0;
  var d;

  if (canUseDirectCatalog()) {
    var directAlbumReqs = [];
    for (var c = 0; c < chosen.length; c++) {
      directAlbumReqs.push(qobuzCatalogReq('/album/get?' + myspoti.query({ album_id: chosen[c].id }), detailTimeout));
    }
    details = fetchReqBodies(directAlbumReqs);
    for (d = 0; d < details.length; d++) {
      if (isValidQobuzAlbumDetail(details[d])) {
        validDetailRows += details[d].tracks.items.length;
      } else if (details[d] && details[d].status === 'error') {
        markDirectBad('album-get-error-json', true);
      }
    }
  }
  if (!validDetailRows && canProxy && deadline - Date.now() >= 650) {
    var albumUrls = [];
    for (var p = 0; p < chosen.length; p++) {
      albumUrls.push(QOBUZ_API_BASE + '/qobuz/albums/' + encodeURIComponent(chosen[p].id));
    }
    details = fetchBodies(albumUrls, Math.min(1800, deadline - Date.now() - 200));
  }

  var pool = [];
  for (d = 0; d < details.length; d++) {
    var detail = details[d];
    if (!isValidQobuzAlbumDetail(detail)) continue;
    var rows = detail.tracks.items;
    var albumArtist = (detail.artist && detail.artist.name) ||
      (chosen[d] && chosen[d].artist && chosen[d].artist.name) || '';
    var albMaxBd = Number(detail.maximum_bit_depth) || 0;
    var albMaxSr = sampleRateHz(detail.maximum_sampling_rate) || 0;
    var albHires = !!(detail.hires_streamable || detail.hires);
    for (var r = 0; r < rows.length; r++) {
      var t = rows[r];
      if (!t || !t.id) continue;
      if (t.streamable === false && !allowUnstreamable) continue;
      if (excludeIds && excludeIds[String(t.id)]) continue;
      var maxBd = Number(t.maximum_bit_depth) || albMaxBd;
      var maxSr = sampleRateHz(t.maximum_sampling_rate) || albMaxSr;
      var hires = !!(t.hires_streamable || t.hires || albHires);
      var rawPerf = String(t.performers || '');
      var rowTitle = String(t.title || '');
      if (t.version) {
        var tv = String(t.version).trim();
        if (tv && normText(rowTitle).indexOf(normText(tv)) < 0) {
          rowTitle = rowTitle + ' (' + tv + ')';
        }
      }
      pool.push({
        id: String(t.id),
        title: rowTitle,
        duration: t.duration,
        isrc: t.isrc,
        performer: t.performer || { name: albumArtist },
        performers: rawPerf,
        artistCredits: rawPerf ? extractQobuzArtistCredits(rawPerf) : '',
        isRemixer: /\bre[\s\-]?mixer\b/i.test(rawPerf),
        album: { title: detail.title },
        catalogUnstreamable: (t.streamable === false),
        maxBitDepth: maxBd,
        maxSampleRate: maxSr,
        hiResTier: (hires && maxBd >= 24) ? 3 : ((maxBd >= 16 || !maxBd) ? 1 : 0),
        metaBitrate: maxBd >= 24 ? (maxSr || 44100) * 24 : 0
      });
    }
  }
  return pickBestTracks(track, pool, true).primary;
}

function findQobuzTrack(track, budgetMs, allowProxyFallback) {
  var key = 'q|' + findCacheKey(track);
  var hit = cacheGet(findCache, key);
  if (hit) return hit.miss ? null : hit.track;

  var deadline = Date.now() + (budgetMs || 10000);
  var queries = queriesFor(track);
  var seen = {}, pool = [];
  var confirmedMiss = true;
  var allowUnstr = allowProxyFallback !== false;
  var stats = { directOk: false, directRaw: 0, directUnstr: 0, directInvalid: false, directErrorJson: false, proxyOk: false, proxyRaw: 0 };
  var found = null;

  if (queries.length) {
    var left0 = deadline - Date.now();
    if (left0 < 1000) return null;
    if (!runQobuzQueries([queries[0]], Math.min(3500, left0 - 250), seen, pool, allowProxyFallback, allowUnstr, stats)) {
      confirmedMiss = false;
    }
    var found0 = pickBestTracks(track, pool, true);
    if (found0.primary) {
      cachePut(findCache, FIND_CACHE_MAX, key, { track: found0.primary, alt: found0.alt, alts: found0.alts });
      return found0.primary;
    }
  }
  var rest = queries.slice(1);
  if (rest.length) {
    var left = deadline - Date.now();
    if (left > 1600) {
      if (!runQobuzQueries(rest, Math.min(3000, left - 350), seen, pool, allowProxyFallback, allowUnstr, stats)) {
        confirmedMiss = false;
      }
    } else {
      confirmedMiss = false;
    }
    var found1 = pickBestTracks(track, pool, true);
    if (found1.primary) {
      cachePut(findCache, FIND_CACHE_MAX, key, { track: found1.primary, alt: found1.alt, alts: found1.alts });
      return found1.primary;
    }
  }
  if (String(track.album || '').trim()) {
    if (deadline - Date.now() > 2200) {
      found = qobuzAlbumFallback(track, deadline, null, allowProxyFallback, allowUnstr);
      if (found) {
        cachePut(findCache, FIND_CACHE_MAX, key, { track: found });
        return found;
      }
    } else {
      confirmedMiss = false;
    }
  }
  if (confirmedMiss && stats.proxyOk && queries.length) {
    cachePut(findCache, FIND_CACHE_MAX, key, { miss: true, expires: Date.now() + MISS_TTL_MS });
  }
  return null;
}

function resolveQobuzFormats(qt, isDirect, cred, prefFmt, intent, track, deadline, skipFmt) {
  var order = directFormatOrder(prefFmt);
  var durMs = trackDurationMs(track);
  var sawSample = false;
  var sawFull = false;
  for (var i = 0; i < order.length; i++) {
    if (skipFmt && order[i] === String(skipFmt)) continue;
    var left = deadline - Date.now();
    if (left < 800) break;
    var r;
    if (isDirect) {
      var req = buildDirectFileUrlReq(qt, cred, order[i], intent, Math.min(3500, left - 150));
      if (!req) return null;
      r = extGet(req.url, req.headers, req.timeout);
      if (r.status === 401 || r.status === 403) { directBlock(cred); return null; }
    } else {
      r = qbzCall('/qobuz/tracks/' + encodeURIComponent(qt.id) +
                  '/file-url?format_id=' + order[i],
                  { timeout: Math.min(3800, left - 150) });
    }
    var body = safeJson(r);
    if (!body || !isHttpUrl(body.url)) continue;
    if (isSampleResponse(body, durMs)) { sawSample = true; continue; }
    sawFull = true;
    var media = formatQobuzMedia(
      body, order[i], durMs,
      isDirect ? 'Qobuz Account' : 'Qobuz',
      sameIsrc(track.isrc, qt.isrc)
    );
    if (media) return media;
  }
  if (isDirect && sawSample && !sawFull) directBlock(cred);
  return null;
}

// ---------------------------------------------------------------------
// NetEase (zero-config search + Range-safe Meting instances)
// ---------------------------------------------------------------------
function mapNeteaseItem(it) {
  if (!it || !it.id) return null;
  var artists = '';
  if (Array.isArray(it.ar)) {
    artists = it.ar.map(function (a) { return a && a.name; }).filter(Boolean).join(', ');
  } else if (Array.isArray(it.artists)) {
    artists = it.artists.map(function (a) { return typeof a === 'string' ? a : (a && a.name); }).filter(Boolean).join(', ');
  } else if (typeof it.artist === 'string') {
    artists = it.artist;
  }
  var durSec = 0;
  if (it.dt != null && Number(it.dt) > 0) {
    durSec = Math.round(Number(it.dt) / 1000);
  } else if (it.duration != null && Number(it.duration) > 0) {
    var d = Number(it.duration);
    durSec = d >= 1000 ? Math.round(d / 1000) : Math.round(d);
  }

  var hr = it.hr || null;
  var sq = it.sq || null;
  var h = it.h || null;
  var priv = it.privilege || null;
  var maxLevel = String((priv && (priv.maxBrLevel || priv.playMaxBrLevel)) || '').toLowerCase();
  var sqBr = Number(sq && sq.br) || 0;
  var hrBr = Number(hr && hr.br) || 0;
  var hiResTier = 0;
  var metaSr = 44100;
  var metaBr = hrBr || sqBr || Number(h && h.br) || 0;

  if (hr || maxLevel === 'hires' || maxLevel === 'jymaster' || maxLevel === 'sky') {
    hiResTier = 3;
    metaSr = sampleRateHz(hr && hr.sr) || 48000;
  } else if (sqBr >= 1250000) {
    // Verified live: NetEase stores 24-bit/44.1 kHz FLACs in sq with br ~1.5-1.7 Mbps
    hiResTier = 2;
    metaSr = sampleRateHz(sq && sq.sr) || 44100;
  } else if (sq || maxLevel === 'lossless') {
    hiResTier = 1;
    metaSr = sampleRateHz(sq && sq.sr) || 44100;
  }

  return {
    id: String(it.id),
    title: String(it.name || it.title || ''),
    isrc: '',
    duration: durSec,
    performer: { name: artists },
    performers: artists,
    album: { title: (it.al && it.al.name) ? String(it.al.name) : String(it.album || '') },
    hiResTier: hiResTier,
    metaSampleRate: metaSr,
    metaBitrate: metaBr
  };
}

function parseNeteaseSearchResp(r) {
  if (!r || r.error || !r.ok) return { ok: false, items: [] };
  var body = null;
  try { body = r.json(); } catch (e) { return { ok: false, items: [] }; }
  if (!body || (body.code !== undefined && body.code !== 200)) return { ok: false, items: [] };
  var list = body.result && body.result.songs;
  var items = [];
  if (Array.isArray(list)) {
    for (var i = 0; i < list.length; i++) {
      var mapped = mapNeteaseItem(list[i]);
      if (mapped) items.push(mapped);
    }
  }
  return { ok: true, items: items };
}

function neteaseLosslessBr(instanceUrl) {
  return instanceUrl.indexOf('qijieya') >= 0 ? '2000' : '999';
}

function neteaseUrlFor(instanceUrl, songId, br) {
  return instanceUrl + '?' + myspoti.query({
    server: 'netease', type: 'url', id: songId, br: br, r: Date.now()
  });
}

function buildNeteaseMedia(url, probe, durMs, nItem) {
  var fmt = probe.format;
  var bitDepth;
  var sampleRate = probe.sampleRate || 44100;
  if (fmt === 'flac') {
    if (probe.bitDepth) {
      bitDepth = probe.bitDepth;
      sampleRate = probe.sampleRate || (nItem && nItem.metaSampleRate) || 44100;
    } else if (nItem && nItem.hiResTier === 3 && (!probe.kbps || probe.kbps >= 1100)) {
      bitDepth = 24;
      sampleRate = nItem.metaSampleRate || 48000;
    } else if (nItem && nItem.hiResTier === 2 && (!probe.kbps || probe.kbps >= 1200)) {
      bitDepth = 24;
      sampleRate = nItem.metaSampleRate || 44100;
    } else {
      bitDepth = 16;
      sampleRate = (nItem && nItem.hiResTier === 1 && nItem.metaSampleRate) ? nItem.metaSampleRate : 44100;
    }
  }
  var media = {
    url: url,
    mimeType: mimeForFormat(fmt),
    format: fmt,
    bitDepth: bitDepth,
    sampleRate: sampleRate,
    kbps: fmt === 'flac' ? undefined : (probe.kbps || 320),
    durationMs: durMs || undefined,
    provider: 'NetEase',
    isrcMatched: false
  };
  if (isHiResMedia(media)) media.provider = 'NetEase Hi-Res';
  else if (fmt === 'flac') media.provider = 'NetEase Lossless';
  else if (fmt === 'm4a') media.provider = 'NetEase AAC';
  else media.provider = (probe.kbps && probe.kbps < 256) ? 'NetEase MP3' : 'NetEase 320';
  return media;
}

// Inspects a Meting type=url response sent with Range: bytes=0-2047.
// Returns { media, pendingUrl }:
//   - If the runtime followed the 302 redirect (e.g. Android OkHttp), we already
//     have the 2 KB audio slice right here -> media is returned in 1 round-trip!
//   - If the runtime returned 302 + Location (or JSON/text URL), pendingUrl is
//     returned so we can probe it with a single 2 KB Range request.
function parseNeteaseStreamResp(r, reqUrl, durMs, nItem) {
  if (!r || r.error) return { media: null, pendingUrl: '' };

  var loc = normalizeLocationUrl(headerValue(r.headers, 'location'));
  if (loc) return { media: null, pendingUrl: loc };
  if (!r.ok) return { media: null, pendingUrl: '' };

  var ct = headerValue(r.headers, 'content-type').toLowerCase();
  var looksLikeAudio = r.status === 206 ||
                       ct.indexOf('audio/') === 0 ||
                       ct.indexOf('octet-stream') >= 0;
  if (looksLikeAudio) {
    var finalUrl = (r.url && isHttpUrl(r.url) && String(r.url).indexOf('/meting') < 0)
      ? upgradeCdnUrl(String(r.url))
      : reqUrl;
    var probe = parseProbeResponse(r, finalUrl, durMs);
    if (probe) return { media: buildNeteaseMedia(finalUrl, probe, durMs, nItem), pendingUrl: '' };
    return { media: null, pendingUrl: '' };
  }

  var text = String(r.body || '').trim();
  if (isHttpUrl(text)) return { media: null, pendingUrl: text };
  if (text.indexOf('fLaC') === 0 || text.indexOf('ID3') === 0) {
    var directProbe = parseProbeResponse(r, reqUrl, durMs);
    if (directProbe) return { media: buildNeteaseMedia(reqUrl, directProbe, durMs, nItem), pendingUrl: '' };
    return { media: null, pendingUrl: '' };
  }
  if (reqUrl.indexOf('qijieya') >= 0 && /<b>\s*(?:Deprecated|Warning|Notice|Fatal error)\s*<\/b>/i.test(text)) {
    if (qijieyaBadUntil <= Date.now()) {
      myspoti.log('[Aster] api.qijieya.cn PHP error HTML — bypassed 120s');
    }
    qijieyaBadUntil = Date.now() + 120000;
    return { media: null, pendingUrl: '' };
  }
  try {
    var body = r.json();
    var u = body && body.url;
    if (u && isHttpUrl(u)) return { media: null, pendingUrl: String(u) };
  } catch (e) {}
  return { media: null, pendingUrl: '' };
}

function probePendingNetease(rawUrl, durMs, timeoutMs, nItem) {
  if (!rawUrl || timeoutMs < 600) return null;
  var httpsUrl = upgradeCdnUrl(rawUrl);
  var candidates = httpsUrl !== rawUrl ? [httpsUrl, rawUrl] : [rawUrl];
  for (var i = 0; i < candidates.length; i++) {
    var probe = probeMediaUrl(candidates[i], timeoutMs, durMs);
    if (probe) return buildNeteaseMedia(candidates[i], probe, durMs, nItem);
  }
  return null;
}

// ---------------------------------------------------------------------
// Enhanced NetEase backend via ncm.squid.wtf/api (zero-config FLAC + 24-bit)
// ---------------------------------------------------------------------
function isNcmHealthy() {
  return ncmBadUntil <= Date.now() && !isHostCoolingDown(NCM_API_BASE);
}

function isNcmSearchHealthy() {
  return ncmSearchBadUntil <= Date.now() && !isHostCoolingDown(NCM_API_BASE);
}

function markNcmBad(reason, ms) {
  var dur = ms || 60000;
  var until = Date.now() + dur;
  if (until > ncmBadUntil) {
    ncmBadUntil = until;
    myspoti.log('[Aster] ncm.squid.wtf stream bypassed ' + Math.round(dur / 1000) + 's (' + reason + ')');
  }
}

function markNcmSearchBad(reason, ms) {
  var dur = ms || 30000;
  var until = Date.now() + dur;
  if (until > ncmSearchBadUntil) {
    ncmSearchBadUntil = until;
    myspoti.log('[Aster] ncm.squid.wtf search bypassed ' + Math.round(dur / 1000) + 's (' + reason + ')');
  }
}

function ncmSearchReq(q, limit, timeoutMs) {
  return {
    url: NCM_API_BASE + '/cloudsearch?' + myspoti.query({
      keywords: q, type: 1, limit: limit || NETEASE_LIMIT
    }),
    headers: { 'Accept': 'application/json' },
    timeout: clampTimeout(timeoutMs, 2200)
  };
}

function ncmUrlReq(songId, br, timeoutMs) {
  return {
    url: NCM_API_BASE + '/song/url?' + myspoti.query({
      id: songId, br: br || 999000
    }),
    headers: { 'Accept': 'application/json' },
    timeout: clampTimeout(timeoutMs, 2200)
  };
}

function parseNcmSongUrlResp(r) {
  if (!r || r.error) return null;
  if (r.status === 429 || r.status === 503) {
    markNcmBad('http-' + r.status, retryAfterMs(r, 30000));
    return null;
  }
  if (r.status === 403 || r.status === 401) {
    markNcmBad('http-' + r.status, 60000);
    return null;
  }
  if (r.status !== 200) return null;
  var body = null;
  try { body = r.json(); } catch (e) { return null; }
  if (!body) return null;
  if (body.code === -460 || body.code === -462) {
    markNcmBad('code-' + body.code, 60000);
    return null;
  }
  var arr = body.data;
  if (!Array.isArray(arr) || !arr.length) return null;
  var it = arr[0];
  if (!it || (it.code !== undefined && it.code !== 200)) return null;
  if (it.freeTrialInfo) return null;
  var rawUrl = String(it.url || '').trim();
  if (!isHttpUrl(rawUrl)) return null;
  var size = Number(it.size) || 0;
  if (size > 0 && size < 250000) return null;
  return {
    url: upgradeCdnUrl(rawUrl),
    rawUrl: rawUrl,
    type: String(it.type || '').toLowerCase(),
    level: String(it.level || '').toLowerCase(),
    br: Number(it.br) || 0,
    sr: sampleRateHz(it.sr) || 0,
    size: size,
    timeMs: Number(it.time) || 0
  };
}

function buildNcmStreamMedia(entry, durMs, nItem, deadline) {
  if (!entry || !entry.url) return null;
  var effectiveDurMs = durMs || entry.timeMs || (nItem && nItem.duration ? nItem.duration * 1000 : 0);
  var isFlac = entry.type === 'flac' || entry.level === 'lossless' || entry.level === 'hires' ||
               entry.level === 'jymaster' || entry.level === 'sky' || /\.flac(?:\?|$)/i.test(entry.url);
  var estKbps = (entry.size > 0 && effectiveDurMs > 0) ? Math.round((entry.size * 8) / (effectiveDurMs / 1000) / 1000) : Math.round(entry.br / 1000);
  if (isFlac && effectiveDurMs >= 60000 && estKbps > 0 && estKbps < 320) return null;

  var probe = null;
  if (isFlac && deadline - Date.now() >= 650) {
    var pTo = Math.min(1100, deadline - Date.now() - 120);
    var pr = extGet(entry.url, { 'Range': 'bytes=0-2047', 'Accept': '*/*' }, pTo);
    if (pr && (pr.status === 401 || pr.status === 403 || pr.status === 404 || pr.status >= 500)) {
      if (entry.rawUrl && entry.rawUrl !== entry.url && deadline - Date.now() >= 650) {
        pr = extGet(entry.rawUrl, { 'Range': 'bytes=0-2047', 'Accept': '*/*' }, Math.min(1000, deadline - Date.now() - 120));
        if (pr && (pr.status === 200 || pr.status === 206)) {
          entry = { url: entry.rawUrl, rawUrl: entry.rawUrl, type: entry.type, level: entry.level, br: entry.br, sr: entry.sr, size: entry.size, timeMs: entry.timeMs };
        } else {
          return null;
        }
      } else {
        return null;
      }
    }
    if (pr && (pr.status === 200 || pr.status === 206)) {
      probe = parseProbeResponse(pr, entry.url, effectiveDurMs);
      if (!probe) {
        var pCt = headerValue(pr.headers, 'content-type').toLowerCase();
        if (pCt.indexOf('text/') === 0 || pCt.indexOf('json') >= 0 || pCt.indexOf('html') >= 0) return null;
      }
    }
  }

  if (probe) {
    return buildNeteaseMedia(entry.url, probe, effectiveDurMs, nItem);
  }
  // Fallback metadata if 2 KB CDN probe timed out (still using verified API JSON).
  var fmt = isFlac ? 'flac' : ((entry.type === 'm4a' || entry.type === 'aac') ? 'm4a' : 'mp3');
  var synthProbe = {
    format: fmt,
    kbps: isFlac ? (estKbps || Math.round(entry.br / 1000)) : (estKbps || 320),
    sampleRate: entry.sr || (nItem && nItem.metaSampleRate) || 44100,
    bitDepth: isFlac ? (entry.br >= 1250000 ? 24 : 16) : undefined
  };
  return buildNeteaseMedia(entry.url, synthProbe, effectiveDurMs, nItem);
}

function fetchNcmOnce(item, br, durMs, deadline) {
  var left = deadline - Date.now();
  if (!item || !item.id || !isNcmHealthy() || left < 650) return null;
  var req = ncmUrlReq(item.id, br, Math.min(2000, left - 150));
  var r = extGet(req.url, req.headers, req.timeout);
  var entry = parseNcmSongUrlResp(r);
  if (!entry) return null;
  return buildNcmStreamMedia(entry, durMs, item, deadline);
}

function fetchNcmBatch(items, br, durMs, deadline) {
  if (!items || !items.length || !isNcmHealthy()) return null;
  var left = deadline - Date.now();
  if (left < 650) return null;
  var sorted = items.slice().sort(function (a, b) {
    var td = (Number(b.hiResTier) || 0) - (Number(a.hiResTier) || 0);
    if (td) return td;
    var sd = maxSampleRateOf(b) - maxSampleRateOf(a);
    if (sd) return sd;
    return (Number(b.metaBitrate) || 0) - (Number(a.metaBitrate) || 0);
  });
  var reqs = [];
  var timeout = Math.min(2000, left - 150);
  for (var i = 0; i < sorted.length; i++) {
    reqs.push(ncmUrlReq(sorted[i].id, br, timeout));
  }
  var resps = httpAll(reqs);
  var medias = [];
  for (var k = 0; k < sorted.length; k++) {
    var entry = parseNcmSongUrlResp(resps[k]);
    if (!entry) continue;
    var itDur = durMs || (sorted[k].duration ? sorted[k].duration * 1000 : 0);
    var m = buildNcmStreamMedia(entry, itDur, sorted[k], deadline);
    if (m) {
      medias.push(m);
      var remMaxSr = 0;
      for (var n = k + 1; n < sorted.length; n++) {
        var nSr = maxSampleRateOf(sorted[n]);
        if ((Number(sorted[n].hiResTier) || 0) >= 2 && nSr > remMaxSr) remMaxSr = nSr;
      }
      if (isHiResMedia(m) && (Number(m.sampleRate) || 0) >= remMaxSr) return m;
    }
  }
  return bestMediaOf(medias);
}

function neteaseFindFallback(track, deadline, cloudHadError, preferHiRes) {
  var key = 'n|' + findCacheKey(track);
  var queries = queriesFor(track);
  var items = [], seen = {};
  var left = deadline - Date.now();
  if (left < 1000) return null;

  var reqs = [];
  if (isNcmSearchHealthy() && queries.length > 0 && cloudHadError) {
    reqs.push(ncmSearchReq(queries[0], NETEASE_LIMIT, Math.min(2000, left - 200)));
  }
  if (queries.length > 1) {
    if (isNcmSearchHealthy()) {
      reqs.push(ncmSearchReq(queries[1], NETEASE_LIMIT, Math.min(2000, left - 200)));
    }
    if (!isHostUnreachable(NETEASE_SEARCH_URL)) {
      reqs.push({
        url: NETEASE_SEARCH_URL + '?' + myspoti.query({ s: queries[1], type: 1, limit: NETEASE_LIMIT, offset: 0 }),
        headers: { 'Accept': 'application/json', 'Referer': 'https://music.163.com/' },
        timeout: Math.min(2200, left - 200)
      });
    }
  }
  if (cloudHadError && queries.length && !isHostUnreachable(NETEASE_SEARCH_URL)) {
    reqs.push({
      url: NETEASE_SEARCH_URL + '?' + myspoti.query({ s: queries[0], type: 1, limit: NETEASE_LIMIT, offset: 0 }),
      headers: { 'Accept': 'application/json', 'Referer': 'https://music.163.com/' },
      timeout: Math.min(2200, left - 200)
    });
    reqs.push({
      url: NETEASE_ALT_SEARCH_URL + '?' + myspoti.query({ s: queries[0], type: 1, limit: NETEASE_LIMIT, offset: 0 }),
      headers: { 'Accept': 'application/json', 'Referer': 'https://music.163.com/' },
      timeout: Math.min(2200, left - 200)
    });
  }
  if (!reqs.length) return null;

  var resps = httpAll(reqs);
  for (var r = 0; r < resps.length; r++) {
    var parsed = parseNeteaseSearchResp(resps[r]);
    for (var i = 0; i < parsed.items.length; i++) {
      var it = parsed.items[i];
      if (!seen[it.id]) {
        seen[it.id] = true;
        items.push(it);
      }
    }
  }
  var best = pickBestTracks(track, items, preferHiRes !== false);
  if (best.primary) {
    cachePut(neteaseCache, NETEASE_CACHE_MAX, key, { track: best.primary, alt: best.alt, alts: best.alts });
    return best;
  }
  return null;
}

function neteaseFindTrackForLyrics(track, deadline) {
  var key = 'n|' + findCacheKey(track);
  var hit = cacheGet(neteaseCache, key);
  if (hit) return hit.miss ? null : hit.track;
  var queries = queriesFor(track);
  if (!queries.length) return null;
  var left = deadline - Date.now();
  if (left < 800) return null;
  var parsed = { ok: false, items: [] };
  if (isNcmSearchHealthy()) {
    var nReq = ncmSearchReq(queries[0], 15, Math.min(1800, left - 150));
    parsed = parseNeteaseSearchResp(extGet(nReq.url, nReq.headers, nReq.timeout));
  }
  if ((!parsed.ok || !parsed.items.length) && !isHostUnreachable(NETEASE_SEARCH_URL) && deadline - Date.now() >= 700) {
    var r = extGet(NETEASE_SEARCH_URL + '?' + myspoti.query({
      s: queries[0], type: 1, limit: 15, offset: 0
    }), { 'Accept': 'application/json', 'Referer': 'https://music.163.com/' },
      Math.min(1600, deadline - Date.now() - 150));
    parsed = parseNeteaseSearchResp(r);
  }
  var found = pickTrack(track, parsed.items);
  if (found) {
    cachePut(neteaseCache, NETEASE_CACHE_MAX, key, { track: found });
    return found;
  }
  return null;
}

// ---------------------------------------------------------------------
// Source order & winner selection
// ---------------------------------------------------------------------
function sourceOrder() {
  var rawSetting = myspoti.settings.get('sourcePriority');
  var raw = String((rawSetting === undefined || rawSetting === null || String(rawSetting).trim() === '')
    ? 'netease,arcod,qobuz' : rawSetting).toLowerCase();
  var parts = raw.split(','), out = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].replace(/\s+/g, '');
    if ((p === 'arcod' || p === 'netease' || p === 'qobuz') && out.indexOf(p) < 0) out.push(p);
  }
  if (!out.length) out = ['netease', 'arcod', 'qobuz'];
  // Seamlessly activate ARCOD for users upgrading from saved "netease,qobuz" settings.
  if (arcodEnabled() && out.indexOf('arcod') < 0 && out.indexOf('qobuz') >= 0) {
    out.splice(out.indexOf('qobuz'), 0, 'arcod');
  }
  return out;
}

function chooseBestMedia(bySource, order, prefFmt) {
  var list = [];
  for (var i = 0; i < order.length; i++) {
    var m = bySource[order[i]];
    if (m) list.push(m);
  }
  if (!list.length) return null;
  var best = list[0];
  var wantLossless = String(prefFmt) !== '5';
  var want24Bit = String(prefFmt) === '27' || String(prefFmt) === '7';
  var cross24Bit = want24Bit && boolSetting('prefer24Bit', true);
  for (var j = 1; j < list.length; j++) {
    if (isBetterMedia(list[j], best, wantLossless, cross24Bit)) {
      best = list[j];
    }
  }
  return best;
}

function chooseWinner(nMedia, qMedia, order, prefFmt) {
  return chooseBestMedia({ netease: nMedia, qobuz: qMedia }, order, prefFmt);
}

function fetchQobuzOnce(item, isDirect, cred, fmt, intent, track, durMs, timeoutMs) {
  var r;
  if (isDirect && cred) {
    var dReq = buildDirectFileUrlReq(item, cred, fmt, intent, timeoutMs);
    if (!dReq) return null;
    r = extGet(dReq.url, dReq.headers, dReq.timeout);
    if (r && (r.status === 401 || r.status === 403)) {
      directBlock(cred);
      return null;
    }
    var db = safeJson(r);
    if (!db) return null;
    if (isSampleResponse(db, durMs)) {
      if (String(fmt) === '6' || String(fmt) === '5') directBlock(cred);
      return null;
    }
    return formatQobuzMedia(db, fmt, durMs, 'Qobuz Account', sameIsrc(track.isrc, item.isrc));
  }
  r = qbzCall('/qobuz/tracks/' + encodeURIComponent(item.id) +
              '/file-url?format_id=' + fmt, { timeout: timeoutMs });
  var rb = safeJson(r);
  var qm = rb ? formatQobuzMedia(rb, fmt, durMs, 'Qobuz', sameIsrc(track.isrc, item.isrc)) : null;
  if (!qm) logFileUrlFailure(item.id, r, rb);
  return qm;
}

function fetchNeteaseOnce(item, instUrl, br, durMs, deadline) {
  var left = deadline - Date.now();
  if (!item || left < 800) return null;
  var reqUrl = neteaseUrlFor(instUrl, item.id, br);
  var hostCap = instUrl === METING_INSTANCES[0] ? 3200 : 1800;
  var resp = extGet(reqUrl, { 'Range': 'bytes=0-2047', 'Accept': '*/*' }, Math.min(hostCap, left - 180));
  var parsed = parseNeteaseStreamResp(resp, reqUrl, durMs, item);
  if (parsed.media) return parsed.media;
  if (parsed.pendingUrl && deadline - Date.now() >= 700) {
    return probePendingNetease(parsed.pendingUrl, durMs, Math.min(2200, deadline - Date.now() - 180), item);
  }
  return null;
}

function fetchQobuzBatch(items, isDirect, cred, fmt, intent, track, durMs, timeoutMs) {
  if (!items || !items.length) return [];
  var reqs = [];
  var validItems = [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (!it || !it.id) continue;
    if (isDirect && cred) {
      var dReq = buildDirectFileUrlReq(it, cred, fmt, intent, timeoutMs);
      if (dReq) {
        reqs.push(dReq);
        validItems.push(it);
      }
    } else {
      reqs.push({
        url: QOBUZ_API_BASE + '/qobuz/tracks/' + encodeURIComponent(it.id) +
             '/file-url?format_id=' + fmt,
        timeout: timeoutMs
      });
      validItems.push(it);
    }
  }
  if (!reqs.length) return [];
  var resps = httpAll(reqs);
  var medias = [];
  for (var k = 0; k < validItems.length; k++) {
    var r = resps[k];
    if (isDirect && cred) {
      if (r && (r.status === 401 || r.status === 403)) {
        directBlock(cred);
        break;
      }
      var db = safeJson(r);
      if (db && !isSampleResponse(db, durMs)) {
        var dm = formatQobuzMedia(db, fmt, durMs, 'Qobuz Account', sameIsrc(track.isrc, validItems[k].isrc));
        if (dm) medias.push(dm);
      }
    } else {
      var rb = safeJson(r);
      var m = rb ? formatQobuzMedia(rb, fmt, durMs, 'Qobuz', sameIsrc(track.isrc, validItems[k].isrc)) : null;
      if (m) medias.push(m);
      else logFileUrlFailure(validItems[k].id, r, rb);
    }
  }
  return medias;
}

function bestMediaOf(list) {
  var best = null;
  for (var i = 0; i < (list || []).length; i++) {
    var m = list[i];
    if (m && isBetterMedia(m, best, true, true)) {
      best = m;
    }
  }
  return best;
}

function fetchNeteaseBatch(items, instUrl, br, durMs, deadline) {
  var left = deadline - Date.now();
  if (!items || !items.length || left < 800) return null;
  var reqs = [];
  var urls = [];
  var validItems = [];
  var hostCap = instUrl === METING_INSTANCES[0] ? 3200 : 1800;
  var timeout = Math.min(hostCap, left - 180);
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (!it || !it.id) continue;
    var u = neteaseUrlFor(instUrl, it.id, br);
    urls.push(u);
    validItems.push(it);
    reqs.push({
      url: u,
      headers: { 'Range': 'bytes=0-2047', 'Accept': '*/*' },
      timeout: timeout
    });
  }
  if (!reqs.length) return null;
  var resps = httpAll(reqs);
  var medias = [];
  var pending = [];
  for (var k = 0; k < validItems.length; k++) {
    var itDur = durMs || (validItems[k].duration ? validItems[k].duration * 1000 : 0);
    var parsed = parseNeteaseStreamResp(resps[k], urls[k], itDur, validItems[k]);
    if (parsed.media) medias.push(parsed.media);
    else if (parsed.pendingUrl) pending.push({ url: parsed.pendingUrl, dur: itDur, item: validItems[k] });
  }
  var best = bestMediaOf(medias);
  var pendingMaxSr = 0;
  for (var pm = 0; pm < pending.length; pm++) {
    var pIt = pending[pm].item;
    if ((Number(pIt && pIt.hiResTier) || 0) >= 2) {
      var pSr = maxSampleRateOf(pIt);
      if (pSr > pendingMaxSr) pendingMaxSr = pSr;
    }
  }
  if (best && isHiResMedia(best) && (Number(best.sampleRate) || 0) >= pendingMaxSr) return best;
  if (pending.length && deadline - Date.now() >= 700) {
    var pReqs = [];
    var pTimeout = Math.min(2200, deadline - Date.now() - 180);
    for (var p = 0; p < pending.length; p++) {
      pReqs.push({
        url: upgradeCdnUrl(pending[p].url),
        headers: { 'Range': 'bytes=0-2047', 'Accept': '*/*' },
        timeout: pTimeout
      });
    }
    var pResps = httpAll(pReqs);
    for (var j = 0; j < pending.length; j++) {
      var pUrl = pReqs[j].url;
      var probe = parseProbeResponse(pResps[j], pUrl, pending[j].dur);
      if (probe) medias.push(buildNeteaseMedia(pUrl, probe, pending[j].dur, pending[j].item));
    }
  }
  return bestMediaOf(medias);
}

// Fast parallel resolver:
//   - Short 90s resolved-stream cache absorbs duplicate ahead/interactive/tap-retry calls
//   - Interactive budget strictly capped at 4600ms (never trips Revera's 5000ms hook kill)
//   - Ahead (prefetch) budget capped at 6000ms so it never queue-blocks tapped searches
//   - Separate Qobuz catalog host (www.qobuz.com) vs stream host (qbz-api or direct token)
//   - Single-source unreachable bypass ONLY activates when the other source is reachable
//   - Round 1: parallel search (www.qobuz.com limit 25, NetEase limit 20)
//   - Broad niche search: fast 4-wide parallel www.qobuz.com retry on both taps & ahead
//   - Round 2: smart stream resolve (gives solo Qobuz /file-url up to 4.2s)
//   - Round 2b: up to 3 Qobuz Hi-Res alternates in ONE parallel http.all batch
//   - Round 3: lossless NetEase alternates, format fallback, album fallback, alt queries
function resolveMedia(track, prefFmt, intent, budgetMs) {
  var isAhead = track.ahead === true;
  var totalBudget = budgetMs || (isAhead ? 6000 : 4600);
  var deadline = Date.now() + totalBudget;
  var order = sourceOrder();
  var useArcod = order.indexOf('arcod') >= 0 && arcodEnabled();
  var useNetease = order.indexOf('netease') >= 0 && neteaseEnabled();
  var useQobuz = order.indexOf('qobuz') >= 0 && qobuzEnabled();
  if (!useArcod && !useNetease && !useQobuz) return null;

  var wantLossless = String(prefFmt) !== '5';
  var want24Bit = String(prefFmt) === '27' || String(prefFmt) === '7';
  var preferHiRes = want24Bit && boolSetting('prefer24Bit', true);
  var queries = queriesFor(track);
  if (!queries.length) return null;

  var baseKey = findCacheKey(track);
  var mKey = baseKey + '|' + String(prefFmt) + '|' + (preferHiRes ? 'hr' : 'std') + '|' + order.join(',');
  var mHit = cacheGet(mediaCache, mKey);
  if (mHit && mHit.media) return mHit.media;

  var aKey = 'a|' + baseKey;
  var nKey = 'n|' + baseKey;
  var qKey = 'q|' + baseKey;
  var dKey = 'd|' + baseKey;
  var durMs = trackDurationMs(track);

  var aItem = null, aAlts = [], aMissCached = false, aSearchOk = false, aBroadTried = false;
  var nItem = null, nAlts = [], nMissCached = false, nCloudError = false, nSearchOk = false;
  var qItem = null, qAlts = [], qMissCached = false, qIsDirect = false;
  var qSearchOk = false, qProxySearchOk = false;
  var dqValid = false, dqInvalid = false;
  var dqRawCount = 0, dqUnstrCount = 0;
  var cred = useQobuz ? qobuzDirectCreds() : null;
  var qSearchHost = QOBUZ_DIRECT_BASE;
  var qStreamHost = cred ? QOBUZ_DIRECT_BASE : QOBUZ_API_BASE;
  var aSearchDegraded = isHostDegraded(ARCOD_API_BASE);
  var nSearchDegraded = isHostDegraded(NETEASE_SEARCH_URL);
  var qSearchDegraded = isHostDegraded(qSearchHost);
  var qStreamDegraded = isHostDegraded(qStreamHost);
  var nStreamDegraded = isHostDegraded(METING_INSTANCES[0]);

  if (useArcod) {
    var aHit = cacheGet(arcodCache, aKey);
    if (aHit) {
      if (aHit.miss) aMissCached = true;
      else {
        aItem = aHit.track;
        aAlts = aHit.alts || (aHit.alt ? [aHit.alt] : []);
      }
    }
  }
  if (useNetease) {
    var nHit = cacheGet(neteaseCache, nKey);
    if (nHit) {
      if (nHit.miss) nMissCached = true;
      else {
        nItem = nHit.track;
        nAlts = nHit.alts || (nHit.alt ? [nHit.alt] : []);
      }
    }
  }
  if (useQobuz) {
    if (cred) {
      var dHit = cacheGet(directCache, dKey);
      if (dHit && !dHit.miss) {
        qItem = dHit.track;
        qAlts = dHit.alts || (dHit.alt ? [dHit.alt] : []);
        qIsDirect = true;
      }
    }
    if (!qItem) {
      var qHit = cacheGet(findCache, qKey);
      if (qHit) {
        if (qHit.miss) qMissCached = true;
        else {
          qItem = qHit.track;
          qAlts = qHit.alts || (qHit.alt ? [qHit.alt] : []);
          if (cred) qIsDirect = true;
        }
      }
    }
  }

  // Anti-deadlock bypass: only skip an unreachable source when another source is reachable.
  var qUnauth = !cred && isProxyUnauth();
  if (qUnauth && !qIsDirect) {
    qItem = null;
    qAlts = [];
  }
  var aHealthy = useArcod && isArcodHealthy() &&
    !isHostCoolingDown(ARCOD_STREAM_BASE) && !isHostUnreachable(ARCOD_API_BASE);
  var nCanCover = useNetease &&
    ((isNcmSearchHealthy() && isNcmHealthy()) ||
     (!isHostCoolingDown(NETEASE_SEARCH_URL) && !isHostUnreachable(NETEASE_SEARCH_URL) &&
      !isHostCoolingDown(METING_INSTANCES[0]) && !isHostUnreachable(METING_INSTANCES[0])));
  var qSearchCanDirect = !qUnauth && canUseDirectCatalog();
  var qProxyBlocked = qUnauth || isHostCoolingDown(QOBUZ_API_BASE) || (isHostUnreachable(QOBUZ_API_BASE) && (nCanCover || aHealthy));
  var qSearchCanProxy = !cred && !qProxyBlocked;
  var qSearchReachable = qSearchCanDirect || qSearchCanProxy;
  var qCanCover = useQobuz && !qUnauth && (qSearchCanDirect || (!cred && !isHostCoolingDown(QOBUZ_API_BASE) && !isHostUnreachable(QOBUZ_API_BASE))) &&
    !isHostCoolingDown(qStreamHost) && !isHostUnreachable(qStreamHost);
  var otherCanCoverN = aHealthy || qCanCover;
  var otherCanCoverQ = aHealthy || nCanCover;
  var bypassArcodSearch = !isArcodHealthy() || (isHostUnreachable(ARCOD_API_BASE) && (nCanCover || qCanCover));
  var bypassNeteaseSearch = !isNcmSearchHealthy() && isHostUnreachable(NETEASE_SEARCH_URL) && otherCanCoverN;
  var bypassQobuzSearch = qUnauth || ((!qSearchReachable || (isHostUnreachable(qStreamHost) && otherCanCoverQ)) && otherCanCoverQ);

  // Round 1: parallel search for any uncached, non-bypassed source
  var searchReqs = [];
  var searchKinds = [];
  var needASearch = useArcod && !aItem && !aMissCached && !bypassArcodSearch;
  var needNSearch = useNetease && !nItem && !nMissCached && !bypassNeteaseSearch;
  var needQSearch = useQobuz && !qItem && !qMissCached && !bypassQobuzSearch;
  var multiR1 = (needASearch ? 1 : 0) + (needNSearch ? 1 : 0) + (needQSearch ? 1 : 0) >= 2;
  var qProxyR1 = needQSearch && !qSearchCanDirect && qSearchCanProxy;
  var qProxyTried = false;
  var r1Cap = qProxyR1 ? (isAhead ? 3400 : (multiR1 ? 2600 : 2800)) : (isAhead ? 2400 : (multiR1 ? 1850 : 1800));
  var r1Reserve = qProxyR1 ? (isAhead ? 2200 : 1600) : (isAhead ? 2000 : (multiR1 ? 2200 : 2400));
  var r1Timeout = Math.min(r1Cap, Math.max(800, deadline - Date.now() - r1Reserve));

  if (needASearch) {
    searchReqs.push(arcodSearchReq(queries[0], aSearchDegraded ? Math.min(1400, r1Timeout) : r1Timeout));
    searchKinds.push('arcod');
  }
  if (needNSearch) {
    if (isNcmSearchHealthy() && !isHostUnreachable(NCM_API_BASE)) {
      searchReqs.push(ncmSearchReq(queries[0], NETEASE_LIMIT, r1Timeout));
      searchKinds.push('ncm-search');
    } else {
      searchReqs.push({
        url: NETEASE_SEARCH_URL + '?' + myspoti.query({
          s: queries[0], type: 1, limit: NETEASE_LIMIT, offset: 0
        }),
        headers: { 'Accept': 'application/json', 'Referer': 'https://music.163.com/' },
        timeout: nSearchDegraded ? Math.min(1400, r1Timeout) : r1Timeout
      });
      searchKinds.push('netease');
    }
  }
  if (needQSearch) {
    if (qSearchCanDirect) {
      searchReqs.push(qobuzCatalogReq(
        '/track/search?' + myspoti.query({ query: queries[0], limit: TRACK_LIMIT }),
        qSearchDegraded ? Math.min(1600, r1Timeout) : r1Timeout
      ));
      searchKinds.push('qobuz-catalog');
    } else if (qSearchCanProxy) {
      qProxyTried = true;
      searchReqs.push({
        url: QOBUZ_API_BASE + '/qobuz/search/tracks?' + myspoti.query({ q: queries[0], limit: TRACK_LIMIT }),
        timeout: qStreamDegraded ? Math.min(2400, r1Timeout) : r1Timeout
      });
      searchKinds.push('qobuz');
    }
  }

  if (searchReqs.length) {
    var searchResps = httpAll(searchReqs);
    for (var s = 0; s < searchKinds.length; s++) {
      var sr = searchResps[s];
      if (searchKinds[s] === 'arcod') {
        if (sr && (sr.status === 429 || sr.status === 503)) {
          markArcodBad('http-' + sr.status, retryAfterMs(sr, 30000));
        } else if (sr && (sr.status === 401 || sr.status === 403)) {
          markArcodBad('http-' + sr.status, 60000);
        } else {
          var aBody = safeJson(sr);
          if (isValidArcodTracksBody(aBody)) {
            aSearchOk = true;
            var aItems = parseArcodSearchItems(aBody, false);
            var aBest = pickBestTracks(track, aItems, preferHiRes);
            aItem = aBest.primary;
            aAlts = aBest.alts;
            if (aItem) {
              cachePut(arcodCache, ARCOD_CACHE_MAX, aKey, { track: aItem, alt: aBest.alt, alts: aAlts });
            } else if (aBody.data.tracks.items.length > 0) {
              myspoti.log('[Aster] ARCOD search miss raw=' + aBody.data.tracks.items.length + ' q=' + queries[0]);
            }
          } else if (sr && !sr.error) {
            myspoti.log('[Aster] ARCOD search invalid st=' + sr.status + ' q=' + queries[0]);
          }
        }
      } else if (searchKinds[s] === 'ncm-search') {
        if (sr && (sr.status === 429 || sr.status === 503)) {
          markNcmSearchBad('http-' + sr.status, retryAfterMs(sr, 30000));
        } else if (sr && (sr.status === 401 || sr.status === 403)) {
          markNcmSearchBad('http-' + sr.status, 60000);
        }
        var ncp = parseNeteaseSearchResp(sr);
        if (ncp.ok) {
          nSearchOk = true;
          var ncBest = pickBestTracks(track, ncp.items, preferHiRes);
          nItem = ncBest.primary;
          nAlts = ncBest.alts;
          if (nItem) cachePut(neteaseCache, NETEASE_CACHE_MAX, nKey, { track: nItem, alt: ncBest.alt, alts: nAlts });
        } else {
          nCloudError = true;
          if (sr && (sr.status === 404 || sr.status === 400 || sr.status >= 500)) {
            markNcmSearchBad('http-' + sr.status, 30000);
          }
        }
      } else if (searchKinds[s] === 'netease') {
        var np = parseNeteaseSearchResp(sr);
        if (np.ok) nSearchOk = true;
        else nCloudError = true;
        var nBest = pickBestTracks(track, np.items, preferHiRes);
        nItem = nBest.primary;
        nAlts = nBest.alts;
        if (nItem) cachePut(neteaseCache, NETEASE_CACHE_MAX, nKey, { track: nItem, alt: nBest.alt, alts: nAlts });
      } else if (searchKinds[s] === 'qobuz-catalog') {
        var dqBody = safeJson(sr);
        if (!isValidQobuzTracksBody(dqBody)) {
          if (sr && sr.ok && !sr.error) {
            dqInvalid = true;
            var dqCode = dqBody && (dqBody.code || dqBody.status || 'bad-shape');
            myspoti.log('[Aster] qobuz-catalog invalid st=' + sr.status + ' code=' + dqCode + ' q=' + queries[0]);
            markDirectBad('invalid-json', !!(dqBody && dqBody.status === 'error'));
          }
        } else {
          dqValid = true;
          var dqRawList = dqBody.tracks.items;
          dqRawCount += dqRawList.length;
          for (var di = 0; di < dqRawList.length; di++) {
            if (dqRawList[di] && dqRawList[di].streamable === false) dqUnstrCount++;
          }
          var dqItems = parseQobuzSearchItems(dqBody, true, !cred);
          if (dqRawList.length > 0) qSearchOk = true;
          var dqBest = pickBestTracks(track, dqItems, preferHiRes);
          qItem = dqBest.primary;
          qAlts = dqBest.alts;
          if (qItem) {
            qDirectBadCount = 0;
            cachePut(findCache, FIND_CACHE_MAX, qKey, { track: qItem, alt: dqBest.alt, alts: qAlts });
            if (cred) {
              qIsDirect = true;
              cachePut(directCache, DIRECT_CACHE_MAX, dKey, { track: qItem, alt: dqBest.alt, alts: qAlts });
            }
          } else if (dqRawList.length > 0) {
            myspoti.log('[Aster] qobuz-catalog miss raw=' + dqRawList.length + ' parsed=' + dqItems.length + ' unstr=' + dqUnstrCount + ' q=' + queries[0]);
          }
        }
      } else if (searchKinds[s] === 'qobuz') {
        var qBody = safeJson(sr);
        if (isValidQobuzTracksBody(qBody)) {
          qSearchOk = true;
          qProxySearchOk = true;
          var qItems = parseQobuzSearchItems(qBody, false, false);
          var qBest = pickBestTracks(track, qItems, preferHiRes);
          qItem = qBest.primary;
          qAlts = qBest.alts;
          if (qItem) cachePut(findCache, FIND_CACHE_MAX, qKey, { track: qItem, alt: qBest.alt, alts: qAlts });
          else myspoti.log('[Aster] qbz-api search miss raw=' + qBody.tracks.items.length + ' q=' + queries[0]);
        } else if (sr && !sr.error) {
          myspoti.log('[Aster] qbz-api search invalid st=' + sr.status + ' q=' + queries[0]);
        }
      }
    }
  }

  // ARCOD fast parallel niche + ISRC retry when Round 1 missed (limit max 20).
  var preNTier = nItem ? (Number(nItem.hiResTier) || 0) : 0;
  var preNSr = maxSampleRateOf(nItem);
  var aNeedBroad = useArcod && !aItem && !aMissCached && !bypassArcodSearch && isArcodHealthy() &&
    (!nItem || (preferHiRes && (preNTier < 2 || preNSr < 192000)));
  if (aNeedBroad && deadline - Date.now() >= (isAhead ? 2000 : 2100)) {
    var aBroadQs = arcodNicheQueries(track, queries, aSearchOk);
    if (aBroadQs.length) {
      aBroadTried = true;
      var aBroadPool = [], aBroadSeen = {};
      var aBroadStats = { ok: false, raw: 0 };
      var aBroadTo = Math.min(isAhead ? 2000 : 1400, Math.max(600, deadline - Date.now() - (isAhead ? 1600 : 1700)));
      runArcodQueries(aBroadQs, aBroadTo, aBroadSeen, aBroadPool, aBroadStats);
      if (aBroadStats.ok) aSearchOk = true;
      var abBest = pickBestTracks(track, aBroadPool, preferHiRes);
      if (abBest.primary) {
        aItem = abBest.primary;
        aAlts = abBest.alts;
        cachePut(arcodCache, ARCOD_CACHE_MAX, aKey, { track: aItem, alt: abBest.alt, alts: aAlts });
      }
    }
  }

  // Because www.qobuz.com answers in ~350-650ms with zero load on qbz-api, run a 4-wide
  // parallel niche search right after Round 1 on BOTH tapped searches and ahead prefetches
  // whenever queries[0] missed and NetEase isn't already 24-bit / 192 kHz Hi-Res.
  var broadReserve = isAhead ? 1800 : 1900;
  var canBroadNow = (dqValid || !isHostDegraded(qSearchHost)) && canUseDirectCatalog();
  if (useQobuz && !qItem && !qMissCached && !bypassQobuzSearch && canBroadNow &&
      (!nItem || (preferHiRes && (preNTier < 2 || preNSr < 192000))) &&
      deadline - Date.now() >= (isAhead ? 2200 : 2400)) {
    var broadPool = [], broadSeen = {};
    var broadQs = dqValid ? queries.slice(1, 5) : queries.slice(0, 2);
    var broadStats = { directOk: false, directRaw: 0, directUnstr: 0, directInvalid: false, directErrorJson: false, proxyOk: false, proxyRaw: 0 };
    if (broadQs.length) {
      var broadTo = Math.min(isAhead ? 2200 : 1200, Math.max(600, deadline - Date.now() - broadReserve));
      runQobuzQueries(broadQs, broadTo, broadSeen, broadPool, false, !cred, broadStats);
      dqRawCount += broadStats.directRaw;
      dqUnstrCount += broadStats.directUnstr;
      if (broadStats.directInvalid) dqInvalid = true;
      if (broadStats.directOk && broadStats.directRaw > 0) {
        qSearchOk = true;
        dqValid = true;
      }
      var bqBest = pickBestTracks(track, broadPool, preferHiRes);
      qItem = bqBest.primary;
      qAlts = bqBest.alts;
      if (qItem) {
        qDirectBadCount = 0;
        cachePut(findCache, FIND_CACHE_MAX, qKey, { track: qItem, alt: bqBest.alt, alts: qAlts });
        if (cred) {
          qIsDirect = true;
          cachePut(directCache, DIRECT_CACHE_MAX, dKey, { track: qItem, alt: bqBest.alt, alts: qAlts });
        }
      }
    }
  }

  // Immediate 1-query qbz-api fallback when direct www.qobuz.com returned empty/invalid JSON
  // (e.g. geo-filtered Indian IP) or errored with no NetEase match.
  var qWantProxyFallback = useQobuz && !qItem && !qMissCached && !cred &&
    !qProxySearchOk && !qProxyTried && !qProxyBlocked &&
    ((dqValid && dqRawCount === 0) || dqInvalid || (!qSearchOk && !nItem));
  if (qWantProxyFallback && deadline - Date.now() >= 1900) {
    if (dqValid && dqRawCount === 0) {
      myspoti.log('[Aster] qobuz-catalog empty -> qbz-api fallback q=' + queries[0]);
    }
    var pFallbackTo = Math.min(isAhead ? 3400 : 2800, Math.max(800, deadline - Date.now() - 1000));
    var pFallbackResp = extGet(
      QOBUZ_API_BASE + '/qobuz/search/tracks?' + myspoti.query({ q: queries[0], limit: TRACK_LIMIT }),
      {},
      pFallbackTo
    );
    var pfBody = safeJson(pFallbackResp);
    if (isValidQobuzTracksBody(pfBody)) {
      qSearchOk = true;
      qProxySearchOk = true;
      var pfRaw = pfBody.tracks.items;
      if (dqRawCount === 0 && pfRaw.length > 0) {
        markDirectBad('direct-empty', false);
      }
      var pfItems = parseQobuzSearchItems(pfBody, false, false);
      var pfBest = pickBestTracks(track, pfItems, preferHiRes);
      qItem = pfBest.primary;
      qAlts = pfBest.alts;
      if (qItem) {
        cachePut(findCache, FIND_CACHE_MAX, qKey, { track: qItem, alt: pfBest.alt, alts: qAlts });
      } else {
        myspoti.log('[Aster] qbz-api fallback miss raw=' + pfRaw.length + ' q=' + queries[0]);
      }
    } else if (pFallbackResp && !pFallbackResp.error) {
      myspoti.log('[Aster] qbz-api fallback invalid st=' + pFallbackResp.status + ' q=' + queries[0]);
    }
  }

  // Refresh health status after Round 1 (a recovered host un-degrades immediately)
  qStreamHost = (qIsDirect && cred) ? QOBUZ_DIRECT_BASE : QOBUZ_API_BASE;
  qStreamDegraded = isHostDegraded(qStreamHost);
  nStreamDegraded = isHostDegraded(METING_INSTANCES[0]);

  // Round 2: smart parallel stream resolution (NetEase sends Range: bytes=0-2047 so
  // auto-followed 302 redirects fetch only 2 KB instead of a 50 MB FLAC!)
  var aMedia = null, aTriedFmt = '';
  var nMedia = null, pendingNeteaseUrl = '';
  var qMedia = null, qTriedFmt = '', qSawSample = false;
  var aTier = aItem ? (Number(aItem.hiResTier) || 0) : 0;
  var nTier = nItem ? (Number(nItem.hiResTier) || 0) : 0;
  var qTier = qItem ? (Number(qItem.hiResTier) || 0) : 0;
  var aSr = maxSampleRateOf(aItem);
  var nSr = maxSampleRateOf(nItem);
  var qSr = maxSampleRateOf(qItem);
  var aStreamDegraded = isHostDegraded(ARCOD_API_BASE);
  var nDurMs = durMs || (nItem && nItem.duration ? nItem.duration * 1000 : 0);
  var resolveReqs = [];
  var resolveKinds = [];
  var neteaseReqUrl = '';
  var r2Left = deadline - Date.now();
  var callArcodR2 = !!(aItem && isArcodHealthy());
  var callNeteaseR2 = !!nItem;
  var callQobuzR2 = !!qItem;
  var triedArcodR2 = false;
  var triedNeteaseR2 = false;
  var triedQobuzR2 = false;
  var br1 = wantLossless ? neteaseLosslessBr(METING_INSTANCES[0]) : '320';

  // Skip the lower-tier source ONLY when the Hi-Res source's host is currently healthy.
  // Note: Do NOT skip ARCOD based on NetEase hr metadata alone, since ncm.squid.wtf serves
  // 16-bit/48 kHz or 24-bit/44.1 kHz FLAC while ARCOD serves up to 24-bit/192 kHz Hi-Res.
  if (preferHiRes) {
    if (aItem && callArcodR2 && aTier >= 2 && !aStreamDegraded) {
      if (nItem && nTier < 2) callNeteaseR2 = false;
      if (qItem && qTier < 2) callQobuzR2 = false;
    } else if (nItem && nTier >= 2 && order[0] === 'netease' && !nStreamDegraded) {
      if (qItem && qTier < 2) callQobuzR2 = false;
    } else if (qItem && qTier >= 2 && !qStreamDegraded) {
      if (aItem && aTier < 2) callArcodR2 = false;
      if (nItem && nTier < 2) callNeteaseR2 = false;
    }
  }

  var multiR2 = (callArcodR2 ? 1 : 0) + (callNeteaseR2 ? 1 : 0) + (callQobuzR2 ? 1 : 0) >= 2;
  var r2Cap = isAhead ? 4600 : (multiR2 ? 2200 : 4200);
  var r2Timeout = Math.min(r2Cap, Math.max(600, r2Left - 250));
  var neteaseUsedNcmR2 = false;

  if (callArcodR2 && r2Left >= 700) {
    triedArcodR2 = true;
    aTriedFmt = String(prefFmt);
    resolveReqs.push(arcodStreamReq(aItem.id, prefFmt, r2Timeout));
    resolveKinds.push('arcod');
  }
  if (callNeteaseR2 && r2Left >= 700) {
    triedNeteaseR2 = true;
    if (isNcmHealthy() && !isHostUnreachable(NCM_API_BASE)) {
      neteaseUsedNcmR2 = true;
      resolveReqs.push(ncmUrlReq(nItem.id, wantLossless ? 999000 : 320000, r2Timeout));
      resolveKinds.push('ncm-stream');
    } else {
      neteaseReqUrl = neteaseUrlFor(METING_INSTANCES[0], nItem.id, br1);
      resolveReqs.push({
        url: neteaseReqUrl,
        headers: { 'Range': 'bytes=0-2047', 'Accept': '*/*' },
        timeout: r2Timeout
      });
      resolveKinds.push('netease');
    }
  }
  if (callQobuzR2 && r2Left >= 700) {
    qTriedFmt = String(prefFmt);
    if (qIsDirect && cred) {
      var dReq = buildDirectFileUrlReq(qItem, cred, prefFmt, intent, r2Timeout);
      if (dReq) {
        triedQobuzR2 = true;
        resolveReqs.push(dReq);
        resolveKinds.push('qobuz-direct');
      }
    } else {
      triedQobuzR2 = true;
      resolveReqs.push({
        url: QOBUZ_API_BASE + '/qobuz/tracks/' + encodeURIComponent(qItem.id) +
             '/file-url?format_id=' + prefFmt,
        timeout: r2Timeout
      });
      resolveKinds.push('qobuz');
    }
  }

  if (resolveReqs.length) {
    var resolveResps = httpAll(resolveReqs);
    for (var k = 0; k < resolveKinds.length; k++) {
      var rr = resolveResps[k];
      if (resolveKinds[k] === 'arcod') {
        aMedia = buildArcodMedia(
          rr, safeJson(rr), aItem, prefFmt, durMs,
          sameIsrc(track.isrc, aItem.isrc), deadline, false
        );
      } else if (resolveKinds[k] === 'ncm-stream') {
        var ncmEntry = parseNcmSongUrlResp(rr);
        if (ncmEntry) {
          nMedia = buildNcmStreamMedia(ncmEntry, nDurMs, nItem, deadline);
        } else if (rr && (rr.status === 404 || rr.status === 400 || rr.status >= 500)) {
          markNcmBad('http-' + rr.status, 30000);
        }
      } else if (resolveKinds[k] === 'netease') {
        var nr = parseNeteaseStreamResp(rr, neteaseReqUrl, nDurMs, nItem);
        nMedia = nr.media;
        pendingNeteaseUrl = nr.pendingUrl;
      } else if (resolveKinds[k] === 'qobuz-direct') {
        if (rr && (rr.status === 401 || rr.status === 403)) {
          directBlock(cred);
        } else {
          var db = safeJson(rr);
          if (db && isSampleResponse(db, durMs)) {
            qSawSample = true;
            if (String(prefFmt) === '6' || String(prefFmt) === '5') directBlock(cred);
          } else if (db) {
            qMedia = formatQobuzMedia(db, prefFmt, durMs, 'Qobuz Account', sameIsrc(track.isrc, qItem.isrc));
          }
        }
      } else if (resolveKinds[k] === 'qobuz') {
        var rb = safeJson(rr);
        if (rb && rb.sample === true) qSawSample = true;
        if (rb) {
          qMedia = formatQobuzMedia(rb, prefFmt, durMs, 'Qobuz', sameIsrc(track.isrc, qItem.isrc));
        }
        if (!qMedia) logFileUrlFailure(qItem.id, rr, rb);
      }
    }
  }

  // If NetEase answered with a 302 Location (runtime didn't follow redirects), probe it now (2 KB).
  if (pendingNeteaseUrl && !nMedia) {
    var bestOtherP = chooseBestMedia({ arcod: aMedia, qobuz: qMedia }, order, prefFmt);
    var otherAlreadyBest = !!(bestOtherP && (isHiResMedia(bestOtherP) || (!want24Bit && bestOtherP.format === 'flac')));
    var otherPSr = Number(bestOtherP && bestOtherP.sampleRate) || 0;
    var nCanBeatOther = !bestOtherP ||
      (nTier >= 2 && !isHiResMedia(bestOtherP)) ||
      (nTier >= 2 && nSr > otherPSr) ||
      (nTier >= 2 && isHiResMedia(bestOtherP) && nSr === otherPSr && order[0] === 'netease') ||
      (!isHiResMedia(bestOtherP) && wantLossless && bestOtherP.format === 'flac' && nTier >= 1 && nSr > otherPSr) ||
      (wantLossless && bestOtherP.format !== 'flac');
    var skipProbe = otherAlreadyBest && !nCanBeatOther;
    var pLeft = deadline - Date.now() - 180;
    if (!skipProbe && pLeft >= 600) {
      var pTimeout = otherAlreadyBest ? Math.min(1500, pLeft) : Math.min(2200, pLeft);
      nMedia = probePendingNetease(pendingNeteaseUrl, nDurMs, pTimeout, nItem);
    }
  }

  // Smart fallback if Round 2 skipped ARCOD and other sources missed, downgraded, or have a lower sample rate.
  if (!triedArcodR2 && aItem && isArcodHealthy() && deadline - Date.now() >= 700) {
    var bestSoFar = chooseBestMedia({ netease: nMedia, qobuz: qMedia }, order, prefFmt);
    var bestSoFarSr = Number(bestSoFar && bestSoFar.sampleRate) || 0;
    var needArcod = !bestSoFar ||
      (preferHiRes && aTier >= 2 && (!isHiResMedia(bestSoFar) || aSr > bestSoFarSr)) ||
      (wantLossless && bestSoFar.format !== 'flac' && aTier >= 1) ||
      (wantLossless && bestSoFar.format === 'flac' && aSr > bestSoFarSr);
    if (needArcod) {
      triedArcodR2 = true;
      aTriedFmt = String(prefFmt);
      aMedia = fetchArcodOnce(aItem, prefFmt, track, durMs, deadline);
    }
  }

  // Parallel retry of up to 3 alternate ARCOD Hi-Res editions if primary failed, downgraded,
  // or an alternate advertises a higher sample rate than the current best stream.
  if (triedArcodR2 && aAlts.length && isArcodHealthy() && deadline - Date.now() >= 700) {
    var curBestBeforeAAlt = chooseBestMedia({ arcod: aMedia, netease: nMedia, qobuz: qMedia }, order, prefFmt);
    var aHiResAlts = preferHiRes
      ? altCandidatesBetterThan(aAlts, curBestBeforeAAlt, true, 3)
      : (!aMedia && !nMedia && !qMedia ? aAlts.slice(0, 3) : []);
    if (aHiResAlts.length) {
      var aAltMedias = fetchArcodBatch(aHiResAlts, prefFmt, track, durMs, deadline);
      var bestAAlt = bestMediaOf(aAltMedias);
      if (bestAAlt && isBetterMedia(bestAAlt, aMedia, wantLossless, preferHiRes)) {
        aMedia = bestAAlt;
      }
    }
  }

  // Smart fallback if Round 2 skipped Qobuz and other sources missed, downgraded, or have a lower sample rate.
  qStreamHost = (qIsDirect && cred) ? QOBUZ_DIRECT_BASE : QOBUZ_API_BASE;
  qStreamDegraded = isHostDegraded(qStreamHost);
  if (!triedQobuzR2 && qItem && deadline - Date.now() >= 700) {
    var bestBeforeQ = chooseBestMedia({ arcod: aMedia, netease: nMedia }, order, prefFmt);
    var bestBeforeQSr = Number(bestBeforeQ && bestBeforeQ.sampleRate) || 0;
    var needQobuz = !bestBeforeQ ||
      (preferHiRes && qTier >= 2 && (!isHiResMedia(bestBeforeQ) || qSr > bestBeforeQSr)) ||
      (wantLossless && bestBeforeQ.format !== 'flac' && qTier >= 1) ||
      (wantLossless && bestBeforeQ.format === 'flac' && qSr > bestBeforeQSr);
    if (needQobuz) {
      triedQobuzR2 = true;
      qTriedFmt = String(prefFmt);
      qMedia = fetchQobuzOnce(
        qItem, qIsDirect, cred, prefFmt, intent, track, durMs,
        Math.min(qStreamDegraded ? 2200 : 3000, deadline - Date.now() - 180)
      );
    }
  }

  // Parallel retry of up to 3 alternate Qobuz Hi-Res editions if primary failed, downgraded,
  // or an alternate advertises a higher sample rate than the current best stream.
  var qUnauthNow = !qIsDirect && isProxyUnauth();
  if (preferHiRes && triedQobuzR2 && qAlts.length && !qUnauthNow &&
      !isHostCoolingDown(qStreamHost) && deadline - Date.now() >= 650) {
    var curBestBeforeQAlt = chooseBestMedia({ arcod: aMedia, netease: nMedia, qobuz: qMedia }, order, prefFmt);
    var hiResAlts = altCandidatesBetterThan(qAlts, curBestBeforeQAlt, true, 3);
    if (hiResAlts.length) {
      var altMedias = fetchQobuzBatch(
        hiResAlts, qIsDirect, cred, prefFmt, intent, track, durMs,
        Math.min(2600, deadline - Date.now() - 150)
      );
      var bestAlt = bestMediaOf(altMedias);
      if (bestAlt && isBetterMedia(bestAlt, qMedia, wantLossless, preferHiRes)) {
        qMedia = bestAlt;
      }
      if (!qIsDirect && isProxyUnauth()) qUnauthNow = true;
    }
  }

  // Smart fallback if Round 2 skipped NetEase and ARCOD/Qobuz missed, returned lossy, or have a lower sample rate.
  if (!triedNeteaseR2 && nItem && deadline - Date.now() >= 800) {
    var bestBeforeN = chooseBestMedia({ arcod: aMedia, qobuz: qMedia }, order, prefFmt);
    var bestBeforeNSr = Number(bestBeforeN && bestBeforeN.sampleRate) || 0;
    var needNetease = !bestBeforeN ||
      (preferHiRes && nTier >= 2 && (!isHiResMedia(bestBeforeN) || nSr > bestBeforeNSr)) ||
      (wantLossless && bestBeforeN.format !== 'flac') ||
      (wantLossless && bestBeforeN.format === 'flac' && nSr > bestBeforeNSr);
    if (needNetease) {
      triedNeteaseR2 = true;
      if (isNcmHealthy() && !isHostUnreachable(NCM_API_BASE)) {
        neteaseUsedNcmR2 = true;
        nMedia = fetchNcmOnce(nItem, wantLossless ? 999000 : 320000, nDurMs, deadline);
      }
      if (!nMedia && deadline - Date.now() >= 800) {
        nMedia = fetchNeteaseOnce(nItem, METING_INSTANCES[0], br1, nDurMs, deadline);
      }
    }
  }

  // Upgrade NetEase to 24-bit or higher sample rate via alternate editions on ncm.squid.wtf
  // whenever an alternate can beat the current best stream.
  if (preferHiRes && isNcmHealthy() && !isHostUnreachable(NCM_API_BASE) &&
      nAlts.length && deadline - Date.now() >= 750) {
    var curBestBeforeNAlt = chooseBestMedia({ arcod: aMedia, netease: nMedia, qobuz: qMedia }, order, prefFmt);
    var nHrAlts = altCandidatesBetterThan(nAlts, curBestBeforeNAlt, true, 2);
    if (nHrAlts.length) {
      var nHrRes = fetchNcmBatch(nHrAlts, 999000, nDurMs, deadline);
      if (nHrRes && isBetterMedia(nHrRes, nMedia, wantLossless, preferHiRes)) {
        nMedia = nHrRes;
      }
    }
  }

  function finish(media) {
    if (media) {
      var partial = (useArcod && !aItem && !aSearchOk && !aMissCached) ||
                    (useQobuz && !qItem && !qSearchOk && !qMissCached) ||
                    (useNetease && !nItem && !nSearchOk && !nMissCached);
      if (isHiResMedia(media) || !partial) {
        cachePut(mediaCache, MEDIA_CACHE_MAX, mKey, { media: media, expires: Date.now() + MEDIA_CACHE_TTL_MS });
      }
    }
    return media;
  }

  var winner = chooseBestMedia({ arcod: aMedia, netease: nMedia, qobuz: qMedia }, order, prefFmt);
  if (winner) return finish(winner);

  // Round 3 (fallback only — runs ONLY when no source returned a playable stream yet)
  if (aItem && !aMedia && isArcodHealthy() && String(prefFmt) === '27' && deadline - Date.now() >= 850) {
    aMedia = fetchArcodOnce(aItem, '6', track, durMs, deadline);
    if (aMedia) return finish(aMedia);
  }
  if (useArcod && !aItem && !aMissCached && isArcodHealthy() && !aBroadTried && deadline - Date.now() >= 1300) {
    var aR3Qs = arcodNicheQueries(track, queries, aSearchOk);
    if (aR3Qs.length) {
      aBroadTried = true;
      var aR3Pool = [], aR3Seen = {}, aR3Stats = { ok: false, raw: 0 };
      runArcodQueries(aR3Qs, Math.min(1800, deadline - Date.now() - 400), aR3Seen, aR3Pool, aR3Stats);
      if (aR3Stats.ok) aSearchOk = true;
      var aR3Best = pickBestTracks(track, aR3Pool, preferHiRes);
      if (aR3Best.primary) {
        aItem = aR3Best.primary;
        aAlts = aR3Best.alts;
        cachePut(arcodCache, ARCOD_CACHE_MAX, aKey, { track: aItem, alt: aR3Best.alt, alts: aAlts });
        aMedia = fetchArcodOnce(aItem, prefFmt, track, durMs, deadline);
        if (aMedia) return finish(aMedia);
      }
    }
  }
  if (useArcod && !aItem && !aMissCached && aSearchOk && aBroadTried) {
    cachePut(arcodCache, ARCOD_CACHE_MAX, aKey, { miss: true, expires: Date.now() + MISS_TTL_MS });
  }
  // On qbz-mirror, format_id=27 already auto-downgrades to 7/6, so only retry sequential formats
  // when using a direct account token, when a sample was returned, or when no format was tried yet.
  if (qItem && !qMedia && !qUnauthNow && (qIsDirect || qSawSample || !qTriedFmt) &&
      deadline - Date.now() >= 800 && !isHostCoolingDown(qStreamHost)) {
    qMedia = resolveQobuzFormats(qItem, qIsDirect, cred, prefFmt, intent, track, deadline, qTriedFmt);
    if (qIsDirect && !qMedia && !isProxyUnauth() && deadline - Date.now() >= 1800) {
      var qServerItem = findQobuzTrack(track, Math.max(1200, deadline - Date.now() - 800), !isAhead);
      if (qServerItem) {
        qMedia = resolveQobuzFormats(qServerItem, false, null, prefFmt, intent, track, deadline, '');
      }
    }
    if (qMedia) return finish(qMedia);
  }

  if (nItem && !nMedia && deadline - Date.now() >= 900) {
    // 1. Try alternate NetEase lossless editions via ncm.squid.wtf first, then primary Meting!
    if (wantLossless && nAlts.length && isNcmHealthy() && !isHostUnreachable(NCM_API_BASE)) {
      var nNcmAlts = [];
      for (var nna = 0; nna < nAlts.length && nNcmAlts.length < 2; nna++) {
        if ((Number(nAlts[nna].hiResTier) || 0) >= 1) nNcmAlts.push(nAlts[nna]);
      }
      if (nNcmAlts.length) {
        var nNcmAltMedia = fetchNcmBatch(nNcmAlts, 999000, nDurMs, deadline);
        if (nNcmAltMedia) return finish(nNcmAltMedia);
      }
    }
    if (wantLossless && nAlts.length && !isHostCoolingDown(METING_INSTANCES[0])) {
      var nLosslessAlts = [];
      for (var na = 0; na < nAlts.length && nLosslessAlts.length < 2; na++) {
        if ((Number(nAlts[na].hiResTier) || 0) >= 1) nLosslessAlts.push(nAlts[na]);
      }
      if (nLosslessAlts.length) {
        var nAltMedia = fetchNeteaseBatch(
          nLosslessAlts, METING_INSTANCES[0], neteaseLosslessBr(METING_INSTANCES[0]),
          durMs, deadline
        );
        if (nAltMedia) return finish(nAltMedia);
      }
    }
    // 2. Fallback: lossless on primary Meting (if R2 used ncm), then explicit 320, then secondary
    var fallbacks = [];
    if (neteaseUsedNcmR2 && wantLossless) {
      fallbacks.push({ item: nItem, inst: METING_INSTANCES[0], br: neteaseLosslessBr(METING_INSTANCES[0]) });
    }
    if (wantLossless) {
      fallbacks.push({ item: nItem, inst: METING_INSTANCES[0], br: '320' });
    }
    if ((isAhead || deadline - Date.now() >= 1400) && qijieyaBadUntil <= Date.now()) {
      fallbacks.push({ item: nItem, inst: METING_INSTANCES[1], br: wantLossless ? neteaseLosslessBr(METING_INSTANCES[1]) : '320' });
      if (wantLossless) {
        fallbacks.push({ item: nItem, inst: METING_INSTANCES[1], br: '320' });
      }
    }
    for (var fi = 0; fi < fallbacks.length; fi++) {
      var fb = fallbacks[fi];
      if (fb.inst.indexOf('qijieya') >= 0 && qijieyaBadUntil > Date.now()) continue;
      var fbDurMs = durMs || (fb.item.duration ? fb.item.duration * 1000 : 0);
      var fbMedia = fetchNeteaseOnce(fb.item, fb.inst, fb.br, fbDurMs, deadline);
      if (fbMedia) return finish(fbMedia);
    }
  }

  // Last resort: broad-spectrum parallel search + album fallback for niche tracks
  qUnauthNow = !qIsDirect && isProxyUnauth();
  var canSearchR3 = !qUnauthNow && (canUseDirectCatalog() || (!cred && !qProxyBlocked));
  if (useQobuz && !qItem && !qMissCached && !qUnauthNow && deadline - Date.now() >= 1000 &&
      canSearchR3 && !isHostCoolingDown(qStreamHost)) {
    var broad;
    if (qProxySearchOk) {
      broad = queries.slice(1, isAhead ? 2 : 3);
    } else if (!canUseDirectCatalog()) {
      broad = queries.slice(0, isAhead ? 1 : 2);
    } else if (qSearchOk) {
      broad = queries.slice(1, 5);
    } else {
      broad = queries.slice(0, 4);
    }
    var seenQ = {}, poolQ = [];
    var confirmedQMiss = qSearchOk || qProxySearchOk;
    var r3Stats = { directOk: false, directRaw: 0, directUnstr: 0, directInvalid: false, directErrorJson: false, proxyOk: false, proxyRaw: 0 };
    var r3AllowProxy = (!isAhead || (!cred && !canUseDirectCatalog())) ? ((!nCanCover && !cred) ? 'force' : true) : false;
    if (broad.length) {
      if (!runQobuzQueries(broad, Math.min(2200, Math.max(600, deadline - Date.now() - 450)), seenQ, poolQ, r3AllowProxy, !cred, r3Stats)) {
        confirmedQMiss = false;
      }
      if (r3Stats.proxyOk) {
        qProxySearchOk = true;
        qSearchOk = true;
      }
      var qLastBest = pickBestTracks(track, poolQ, preferHiRes);
      qItem = qLastBest.primary;
      qAlts = qLastBest.alts;
      if (qItem) {
        if (!r3Stats.proxyRaw) qDirectBadCount = 0;
        cachePut(findCache, FIND_CACHE_MAX, qKey, { track: qItem, alt: qLastBest.alt, alts: qAlts });
        if (cred) {
          qIsDirect = true;
          cachePut(directCache, DIRECT_CACHE_MAX, dKey, { track: qItem, alt: qLastBest.alt, alts: qAlts });
        }
      }
    }
    if (!qItem && String(track.album || '').trim() && deadline - Date.now() >= 1400 &&
        (canUseDirectCatalog() || (!isAhead && !cred && !qProxyBlocked))) {
      var albProxyMode = !isAhead ? ((!nCanCover && !cred) ? 'force' : true) : false;
      qItem = qobuzAlbumFallback(track, deadline - 450, null, albProxyMode, !cred);
      if (qItem) {
        cachePut(findCache, FIND_CACHE_MAX, qKey, { track: qItem, alt: null, alts: [] });
        if (cred) {
          qIsDirect = true;
          cachePut(directCache, DIRECT_CACHE_MAX, dKey, { track: qItem, alt: null, alts: [] });
        }
      }
    } else if (!qItem && String(track.album || '').trim()) {
      confirmedQMiss = false;
    }
    if (qItem && deadline - Date.now() >= 600) {
      var batchItems = [qItem].concat(qAlts.slice(0, 2));
      var r3Medias = fetchQobuzBatch(
        batchItems, qIsDirect, cred, prefFmt, intent, track, durMs,
        Math.min(2000, deadline - Date.now() - 150)
      );
      qMedia = bestMediaOf(r3Medias);
      if (qMedia) return finish(qMedia);
    } else if (!qItem && confirmedQMiss && !qMissCached && (qProxySearchOk || (cred && qSearchOk))) {
      cachePut(findCache, FIND_CACHE_MAX, qKey, { miss: true, expires: Date.now() + MISS_TTL_MS });
      myspoti.log('[Aster] miss-cached ' + Math.round(MISS_TTL_MS / 1000) + 's q=' + queries[0]);
    }
  } else if (useQobuz && qItem && !qMedia && !qIsDirect && !qUnauthNow &&
             String(track.album || '').trim() && deadline - Date.now() >= 1400 &&
             !isHostCoolingDown(QOBUZ_API_BASE) && !isHostUnreachable(QOBUZ_API_BASE)) {
    // Primary Qobuz track & alts were restricted (e.g. 505 SampleRestrictedByRightHolders);
    // look up alternate album releases via www.qobuz.com excluding already-tried IDs.
    var excludeQ = {};
    excludeQ[String(qItem.id)] = true;
    for (var eq = 0; eq < qAlts.length; eq++) excludeQ[String(qAlts[eq].id)] = true;
    var qAltAlb = qobuzAlbumFallback(track, deadline - 450, excludeQ, !isAhead, true);
    if (qAltAlb && deadline - Date.now() >= 600) {
      var albMedia = fetchQobuzOnce(
        qAltAlb, false, null, prefFmt, intent, track, durMs,
        Math.min(1800, deadline - Date.now() - 150)
      );
      if (albMedia) {
        cachePut(findCache, FIND_CACHE_MAX, qKey, { track: qAltAlb, alt: qItem, alts: [qItem] });
        return finish(albMedia);
      }
    }
  }

  if (useNetease && !nItem && !nMissCached && !bypassNeteaseSearch && deadline - Date.now() >= 1200) {
    var nfBest = neteaseFindFallback(track, deadline - 500, nCloudError, preferHiRes);
    if (nfBest && nfBest.primary) {
      nItem = nfBest.primary;
      var nfDurMs = durMs || (nItem.duration ? nItem.duration * 1000 : 0);
      var nfBatch = wantLossless && nfBest.alts && nfBest.alts.length
        ? [nItem].concat(nfBest.alts.slice(0, 1))
        : [nItem];
      if (isNcmHealthy() && !isHostUnreachable(NCM_API_BASE)) {
        var nfNcmMedia = fetchNcmBatch(nfBatch, wantLossless ? 999000 : 320000, nfDurMs, deadline);
        if (nfNcmMedia) return finish(nfNcmMedia);
      }
      var nfMedia = fetchNeteaseBatch(
        nfBatch, METING_INSTANCES[0],
        wantLossless ? neteaseLosslessBr(METING_INSTANCES[0]) : '320',
        nfDurMs, deadline
      );
      if (nfMedia) return finish(nfMedia);
      if ((isAhead || deadline - Date.now() >= 1400) && deadline - Date.now() >= 900 && qijieyaBadUntil <= Date.now()) {
        var nfFb = fetchNeteaseOnce(
          nItem, METING_INSTANCES[1],
          wantLossless ? neteaseLosslessBr(METING_INSTANCES[1]) : '320',
          nfDurMs, deadline
        );
        if (nfFb) return finish(nfFb);
      }
    }
  }

  return null;
}

// ---------------------------------------------------------------------
// Lyrics (NetEase + Qobuz) — fast & non-blocking
// ---------------------------------------------------------------------
function qobuzLyrics(track, deadline) {
  if (!qobuzEnabled()) return null;
  // Never steal qbz-api slots or stall audio-source when qbz-api is degraded/unreachable.
  if (!isHostHealthy(QOBUZ_API_BASE)) return null;
  var left = deadline - Date.now();
  if (left < 900) return null;
  var hit = cacheGet(findCache, 'q|' + findCacheKey(track));
  var qt = (hit && !hit.miss) ? hit.track : findQobuzTrack(track, Math.min(1200, left - 400), false);
  if (!qt) return null;
  var rem = deadline - Date.now() - 150;
  if (rem < 500) return null;
  var r = qbzCall('/qobuz/tracks/' + encodeURIComponent(qt.id) + '/lyrics',
                  { timeout: Math.min(1400, rem) });
  var body = safeJson(r);
  if (!body) return null;
  if (body.subtitles) {
    var lines = parseLrc(body.subtitles);
    if (lines.length) return { provider: 'Qobuz', synced: true, lines: lines };
  }
  if (body.lyrics) return { provider: 'Qobuz', plain: String(body.lyrics).trim() };
  return null;
}

function neteaseLyrics(track, deadline) {
  if (!neteaseEnabled()) return null;
  if (!isNcmSearchHealthy() && isHostUnreachable(NETEASE_SEARCH_URL)) return null;
  var left = deadline - Date.now();
  if (left < 1000) return null;
  var nt = neteaseFindTrackForLyrics(track, deadline - 350);
  if (!nt) return null;
  var body = null;
  if (isNcmSearchHealthy() && !isHostUnreachable(NCM_API_BASE) && deadline - Date.now() >= 650) {
    var nr = extGet(NCM_API_BASE + '/lyric?' + myspoti.query({ id: nt.id }),
                    { 'Accept': 'application/json' },
                    Math.min(1500, deadline - Date.now() - 150));
    body = safeJson(nr);
  }
  if ((!body || !body.lrc || !body.lrc.lyric) && !isHostUnreachable(NETEASE_SEARCH_URL) && deadline - Date.now() >= 650) {
    var r = extGet(NETEASE_LYRIC_URL + '?' + myspoti.query({ id: nt.id, lv: 1, tv: 1 }),
                   { 'Accept': 'application/json', 'Referer': 'https://music.163.com/' },
                   Math.min(1600, deadline - Date.now() - 150));
    body = safeJson(r);
  }
  var raw = body && body.lrc && body.lrc.lyric;
  if (!raw) return null;
  var lines = parseLrc(raw);
  if (lines.length) return { provider: 'NetEase', synced: true, lines: lines };
  var plain = stripLrcTags(raw);
  if (plain) return { provider: 'NetEase', plain: plain };
  return null;
}

// ---------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------
myspoti.provide('status', function () {
  var aOn = arcodEnabled();
  var nOn = neteaseEnabled();
  var qOn = qobuzEnabled();
  if (nOn && (isNcmHealthy() || !isHostUnreachable(METING_INSTANCES[0]))) return { live: true };
  if (aOn && isArcodHealthy()) return { live: true };
  if (aOn && !qOn) {
    return { live: false, detail: 'ARCOD temporarily bypassed (rate limit or error)' };
  }
  if (qOn) {
    if (qobuzDirectCreds()) return { live: true };
    if (isProxyUnauth()) {
      return { live: false, detail: 'qbz-mirror Qobuz session expired (UserUnauthenticated)' };
    }
    try {
      var r = qbzCall('/health', { timeout: 3000 });
      if (r && r.status === 200) {
        var body = r.json();
        if (body && body.status === 'ok' && body.qobuzStatus !== 'error' &&
            (!body.qobuz || body.qobuz.status !== 'error')) {
          return { live: true };
        }
        return { live: false, detail: 'qbz-mirror is up but Qobuz is not' };
      }
      return { live: false, detail: 'qbz-mirror is down (HTTP ' + (r ? r.status : 0) + ')' };
    } catch (e) {
      if (e && e.rateLimitedMs) return { live: true };
      return { live: false, detail: 'qbz-mirror is unreachable' };
    }
  }
  return { live: false, detail: 'No audio source enabled' };
});

myspoti.provide('lyrics', function (track) {
  if (!track) return null;
  try {
    var deadline = Date.now() + 2500;
    var order = sourceOrder();
    for (var i = 0; i < order.length; i++) {
      if (order[i] === 'arcod') continue;
      var res = order[i] === 'netease'
        ? neteaseLyrics(track, deadline)
        : qobuzLyrics(track, deadline);
      if (res) return res;
    }
    return null;
  } catch (e) {
    var o = rateLimitOutcome(e);
    if (o) return o;
    throw e;
  }
});

myspoti.provide('audio-source', function (track) {
  if (!track) return null;
  try {
    var fmt = formatId(myspoti.settings.get('quality'), '27');
    var budget = track.ahead === true ? 6000 : 4600;
    var media = resolveMedia(track, fmt, 'stream', budget);
    if (!media) return null;

    var answer = {
      url: media.url,
      mimeType: media.mimeType || undefined,
      durationMs: media.durationMs,
      codec: media.format,
      bitDepth: media.bitDepth,
      sampleRate: media.sampleRate,
      source: media.provider + ' · ' + mediaLabel(media)
    };
    if (myspoti.features && myspoti.features.indexOf('audio.expires') >= 0) {
      answer.expiresInMs = 4 * 60 * 1000;
    }
    return answer;
  } catch (e) {
    var o = rateLimitOutcome(e);
    if (o) return o;
    throw e;
  }
});

myspoti.provide('download-source', function (track) {
  if (!track) return null;
  try {
    var fmt = formatId(myspoti.settings.get('dlQuality'), '27');
    var media = resolveMedia(track, fmt, 'stream', 20000);
    if (!media) return null;

    return [{
      url: media.url,
      format: media.format,
      bitDepth: media.bitDepth,
      sampleRate: media.sampleRate,
      kbps: media.kbps,
      durationMs: media.durationMs,
      provider: media.provider,
      isrcMatched: !!media.isrcMatched
    }];
  } catch (e) {
    var o = rateLimitOutcome(e);
    if (o) return o;
    throw e;
  }
});
