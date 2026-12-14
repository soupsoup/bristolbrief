// Turn nginx access-log lines into daily traffic summaries for the admin Analytics page.
//
// Works from the server's own logs, so there is no tracking script and no cookies. Visitors are
// counted by hashing IP + user agent + day in memory; the hash and the IP are never written
// anywhere. Only the daily counts below are saved.

import { createHash } from 'node:crypto';

const ET = 'America/New_York';
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

// nginx "combined" format: ip - user [time] "METHOD path HTTP/x" status bytes "referrer" "user agent"
// The site's own log_format (deploy/vps/nginx-bristolbrief.conf) adds two quoted fields at the end:
// "host" "content-type". Without them the log may hold other sites on the same server, so lines with
// a host are filtered to this site and lines without one are flagged.
const LINE = /^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) \S+ "([^"]*)" "([^"]*)"(?: "([^"]*)" "([^"]*)")?/;

/** One nginx log line as { ip, time, method, path, status, referrer, ua, host, contentType }, or null. host and contentType are '' when the log does not record them. */
export function parseLine(line) {
  const m = LINE.exec(line);
  if (!m) return null;
  const t = /^(\d{1,2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(m[2]);
  if (!t || !(t[2] in MONTHS)) return null;
  const offset = (t[7] === '-' ? -1 : 1) * (Number(t[8]) * 60 + Number(t[9]));
  const time = new Date(Date.UTC(Number(t[3]), MONTHS[t[2]], Number(t[1]), Number(t[4]), Number(t[5]), Number(t[6])) - offset * 60_000);
  const clean = (v) => (v == null || v === '-' ? '' : v);
  return {
    ip: m[1],
    time,
    method: m[3],
    path: m[4],
    status: Number(m[5]),
    referrer: clean(m[6]),
    ua: clean(m[7]),
    host: clean(m[8]).toLowerCase().replace(/:\d+$/, ''),
    contentType: clean(m[9]).toLowerCase(),
  };
}

/** Crawlers that fetch pages for AI products. `purpose`: train (model training), search (answer-engine index), answer (fetched live for a user's question). */
export const AI_BOTS = [
  { id: 'GPTBot', name: 'GPTBot', operator: 'OpenAI', purpose: 'train', re: /GPTBot/i },
  { id: 'OAI-SearchBot', name: 'OAI-SearchBot', operator: 'OpenAI', purpose: 'search', re: /OAI-SearchBot/i },
  { id: 'ChatGPT-User', name: 'ChatGPT-User', operator: 'OpenAI', purpose: 'answer', re: /ChatGPT-User/i },
  { id: 'ClaudeBot', name: 'ClaudeBot', operator: 'Anthropic', purpose: 'train', re: /ClaudeBot|anthropic-ai/i },
  { id: 'Claude-SearchBot', name: 'Claude-SearchBot', operator: 'Anthropic', purpose: 'search', re: /Claude-SearchBot/i },
  { id: 'Claude-User', name: 'Claude-User', operator: 'Anthropic', purpose: 'answer', re: /Claude-User/i },
  { id: 'PerplexityBot', name: 'PerplexityBot', operator: 'Perplexity', purpose: 'search', re: /PerplexityBot/i },
  { id: 'Perplexity-User', name: 'Perplexity-User', operator: 'Perplexity', purpose: 'answer', re: /Perplexity-User/i },
  { id: 'Google-Extended', name: 'Google-Extended', operator: 'Google', purpose: 'train', re: /Google-Extended/i },
  { id: 'Google-CloudVertexBot', name: 'Google-CloudVertexBot', operator: 'Google', purpose: 'train', re: /Google-CloudVertexBot/i },
  { id: 'Applebot-Extended', name: 'Applebot-Extended', operator: 'Apple', purpose: 'train', re: /Applebot-Extended/i },
  { id: 'Meta-ExternalAgent', name: 'Meta-ExternalAgent', operator: 'Meta', purpose: 'train', re: /meta-externalagent|meta-externalfetcher/i },
  { id: 'Amazonbot', name: 'Amazonbot', operator: 'Amazon', purpose: 'search', re: /Amazonbot/i },
  { id: 'Bytespider', name: 'Bytespider', operator: 'ByteDance', purpose: 'train', re: /Bytespider/i },
  { id: 'CCBot', name: 'CCBot', operator: 'Common Crawl', purpose: 'train', re: /CCBot/i },
  { id: 'DuckAssistBot', name: 'DuckAssistBot', operator: 'DuckDuckGo', purpose: 'answer', re: /DuckAssistBot/i },
  { id: 'MistralAI-User', name: 'MistralAI-User', operator: 'Mistral', purpose: 'answer', re: /MistralAI-User/i },
  { id: 'Cohere', name: 'cohere-ai', operator: 'Cohere', purpose: 'train', re: /cohere-(?:ai|training-data-crawler)/i },
  { id: 'YouBot', name: 'YouBot', operator: 'You.com', purpose: 'search', re: /YouBot/i },
  { id: 'Diffbot', name: 'Diffbot', operator: 'Diffbot', purpose: 'train', re: /Diffbot/i },
];

const SEARCH_BOTS = /Googlebot|Google-InspectionTool|GoogleOther|AdsBot-Google|Bingbot|BingPreview|DuckDuckBot|Applebot|YandexBot|Baiduspider|Slurp|Sogou|SeznamBot|Qwantify/i;
const OTHER_BOTS = /bot\b|crawl|spider|scrape|fetch|monitor|uptime|check|headless|lighthouse|curl\/|wget|python-requests|python-urllib|aiohttp|go-http-client|okhttp|libwww|java\/|node-fetch|axios|postman|facebookexternalhit|slackbot|twitterbot|discordbot|whatsapp|telegrambot|linkedinbot|preview|feedfetcher|feedly|newsblur|inoreader|flipboard|bluesky|mastodon/i;

/** What made a request: a named AI crawler, a search-engine crawler, any other bot, or a person. */
export function classifyAgent(ua = '') {
  if (!ua) return { kind: 'bot' };
  for (const b of AI_BOTS) if (b.re.test(ua)) return { kind: 'ai', bot: b };
  if (SEARCH_BOTS.test(ua)) return { kind: 'searchbot' };
  if (OTHER_BOTS.test(ua)) return { kind: 'bot' };
  return { kind: 'human' };
}

/** AI assistants and answer engines people click through from. */
const AI_REFERRERS = [
  { name: 'ChatGPT', hosts: ['chatgpt.com', 'chat.openai.com', 'openai.com'], utm: /chatgpt|openai/i },
  { name: 'Perplexity', hosts: ['perplexity.ai'], utm: /perplexity/i },
  { name: 'Claude', hosts: ['claude.ai'], utm: /claude/i },
  { name: 'Gemini', hosts: ['gemini.google.com', 'bard.google.com'], utm: /gemini/i },
  { name: 'Microsoft Copilot', hosts: ['copilot.microsoft.com', 'copilot.cloud.microsoft'], utm: /copilot/i },
  { name: 'Meta AI', hosts: ['meta.ai'], utm: /meta\.ai/i },
  { name: 'Grok', hosts: ['grok.com', 'x.ai'], utm: /grok/i },
  { name: 'You.com', hosts: ['you.com'], utm: /you\.com/i },
  { name: 'Phind', hosts: ['phind.com'], utm: /phind/i },
  { name: 'Poe', hosts: ['poe.com'], utm: /poe/i },
  { name: 'DuckDuckGo AI', hosts: ['duck.ai'], utm: /duck\.ai/i },
  { name: 'Brave Leo', hosts: ['search.brave.com'], utm: /^$/ },
];
const SOCIAL = ['facebook.com', 'm.facebook.com', 'l.facebook.com', 'lm.facebook.com', 'instagram.com', 'l.instagram.com', 'x.com', 't.co', 'twitter.com', 'reddit.com', 'old.reddit.com', 'linkedin.com', 'lnkd.in', 'bsky.app', 'threads.net', 'mastodon.social', 'nextdoor.com', 'youtube.com', 'tiktok.com', 'pinterest.com'];
const SEARCH = [
  { name: 'Google', test: (h) => /(^|\.)google\.[a-z.]+$/.test(h) && !/^(gemini|bard|news|mail)\./.test(h) },
  { name: 'Google News / Discover', test: (h) => h === 'news.google.com' || h === 'android-app://com.google.android.googlequicksearchbox' },
  { name: 'Bing', test: (h) => /(^|\.)bing\.com$/.test(h) },
  { name: 'DuckDuckGo', test: (h) => /(^|\.)duckduckgo\.com$/.test(h) },
  { name: 'Yahoo', test: (h) => /(^|\.)yahoo\.com$/.test(h) },
  { name: 'Ecosia', test: (h) => /(^|\.)ecosia\.org$/.test(h) },
];

const hostOf = (referrer) => {
  if (!referrer) return '';
  if (referrer.startsWith('android-app://')) return referrer.split('/')[2] ? `android-app://${referrer.split('/')[2]}` : '';
  try {
    return new URL(referrer).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};

/**
 * Where a person came from: { cls, name }. cls is ai, search, social, internal, direct or other.
 * ChatGPT adds ?utm_source=chatgpt.com to links it shows, so that counts even without a referrer.
 */
export function classifyReferrer(referrer, path = '', ownHosts = ['bristolbrief.com']) {
  const utm = /[?&]utm_source=([^&#]+)/i.exec(path)?.[1];
  const decoded = utm ? decodeURIComponent(utm) : '';
  const host = hostOf(referrer);
  for (const a of AI_REFERRERS) {
    if (a.hosts.includes(host) && !(a.name === 'Brave Leo')) return { cls: 'ai', name: a.name, host };
    if (decoded && a.utm.test(decoded) && a.name !== 'Brave Leo') return { cls: 'ai', name: a.name, host };
  }
  if (!host && !decoded) return { cls: 'direct', name: 'Direct or unknown', host: '' };
  if (ownHosts.includes(host)) return { cls: 'internal', name: 'This site', host };
  for (const s of SEARCH) if (s.test(host)) return { cls: 'search', name: s.name, host };
  if (SOCIAL.includes(host) || SOCIAL.some((d) => host.endsWith(`.${d}`))) return { cls: 'social', name: host, host };
  if (!host) return { cls: 'other', name: decoded, host: decoded };
  return { cls: 'other', name: host, host };
}

const FILE_EXT = /\.[a-z0-9]{2,5}$/i;
const NOT_PAGES = /^\/(?:_astro|_image|api|admin|uploads|_server-islands)(?:\/|$)/;

// Scanners and MCP/API clients probing for endpoints this site does not have. Never real readers.
const PROBES = /^\/(?:\.env|\.git|\.well-known\/(?!acme-challenge)|wp-|wordpress|xmlrpc|phpmyadmin|cgi-bin|vendor\/|mcp(?:\/|$)|api\/mcp|sse(?:\/|$)|submit-tool|rest\/v1|\.netlify|graphql|actuator|server-status|boaform|autodiscover|owa\/)/i;
export const isProbe = (path) => PROBES.test(path.split('?')[0]);

/**
 * A page view is a successful GET of an HTML page, not an asset, API call, feed, admin screen or
 * scanner probe. When the log records the response type, only text/html counts.
 */
export function isPageView(req) {
  if (req.method !== 'GET' || (req.status !== 200 && req.status !== 304)) return false;
  const path = req.path.split('?')[0];
  if (NOT_PAGES.test(path) || FILE_EXT.test(path) || isProbe(path)) return false;
  if (req.contentType && !/text\/html/.test(req.contentType) && req.status === 200) return false;
  return true;
}

const cleanPath = (p) => {
  const path = p.split('?')[0].split('#')[0] || '/';
  try {
    return decodeURIComponent(path).slice(0, 200);
  } catch {
    return path.slice(0, 200);
  }
};
const dayKey = (d) => d.toLocaleDateString('en-CA', { timeZone: ET });
const bump = (obj, key, n = 1) => {
  obj[key] = (obj[key] ?? 0) + n;
};
const top = (obj, n) => Object.fromEntries(Object.entries(obj).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n));

const emptyDay = (date) => ({
  date,
  lines: 0,
  pageviews: 0,
  visitors: 0,
  views: { human: 0, searchbot: 0, bot: 0, ai: 0 },
  pages: {},
  referrers: {},
  refClasses: { ai: 0, search: 0, social: 0, internal: 0, direct: 0, other: 0 },
  aiReferrals: {},
  aiReferralPages: {},
  aiBots: {},
  searchBots: {},
  notFound: {},
  errors: 0,
  probes: 0,
});

/**
 * A summarizer to feed log lines to one at a time (`add(line)`), then `finish()` for the daily summaries.
 * Keeps top lists short so the saved
 * file stays small. Unique visitors are counted from a per-day set of salted hashes that is thrown away.
 */
export function createSummarizer({ ownHosts = ['bristolbrief.com', 'www.bristolbrief.com'], salt = String(Math.random()) } = {}) {
  const days = new Map();
  const seen = new Map();
  // Lines kept, lines for other sites on the server (skipped), and kept lines that have no host field.
  const stats = { lines: 0, foreign: 0, untagged: 0 };
  const add = (line) => {
    const req = parseLine(line);
    if (!req) return;
    if (req.host && !ownHosts.includes(req.host)) {
      stats.foreign++;
      return;
    }
    stats.lines++;
    if (!req.host) stats.untagged++;
    const date = dayKey(req.time);
    let d = days.get(date);
    if (!d) {
      d = emptyDay(date);
      days.set(date, d);
      seen.set(date, new Set());
    }
    d.lines++;
    const path = cleanPath(req.path);
    const agent = classifyAgent(req.ua);
    if (req.status >= 500) d.errors++;

    // Crawler traffic: count every successful or failed fetch of a page-like URL, by crawler.
    if (agent.kind === 'ai' || agent.kind === 'searchbot') {
      if (NOT_PAGES.test(path) && !/^\/(?:robots\.txt|sitemap\.xml|llms\.txt)$/.test(path)) return;
      if (agent.kind === 'ai') {
        const rec = (d.aiBots[agent.bot.id] ??= { hits: 0, paths: {}, status: {} });
        rec.hits++;
        bump(rec.paths, path);
        bump(rec.status, String(req.status));
        d.views.ai++;
      } else {
        bump(d.searchBots, /Googlebot|Google-/i.test(req.ua) ? 'Googlebot' : /bing/i.test(req.ua) ? 'Bingbot' : /Applebot/i.test(req.ua) ? 'Applebot' : 'Other search crawlers');
        d.views.searchbot++;
      }
      return;
    }

    if (isProbe(path)) {
      d.probes++;
      return;
    }
    if (req.status === 404 && req.method === 'GET' && !FILE_EXT.test(path) && agent.kind === 'human') bump(d.notFound, path);
    if (!isPageView(req)) return;
    if (agent.kind === 'bot') {
      d.views.bot++;
      return;
    }

    d.pageviews++;
    d.views.human++;
    bump(d.pages, path);
    const hash = createHash('sha1').update(`${salt}|${date}|${req.ip}|${req.ua}`).digest('base64').slice(0, 12);
    seen.get(date).add(hash);
    const ref = classifyReferrer(req.referrer, req.path, ownHosts);
    d.refClasses[ref.cls]++;
    if (ref.cls !== 'direct' && ref.cls !== 'internal') bump(d.referrers, ref.name);
    if (ref.cls === 'ai') {
      bump(d.aiReferrals, ref.name);
      bump(d.aiReferralPages, path);
    }
  };
  const finish = () => {
    const out = [];
    for (const d of days.values()) {
      d.visitors = seen.get(d.date).size;
      d.pages = top(d.pages, 60);
      d.referrers = top(d.referrers, 40);
      d.aiReferralPages = top(d.aiReferralPages, 30);
      d.notFound = top(d.notFound, 20);
      for (const rec of Object.values(d.aiBots)) rec.paths = top(rec.paths, 15);
      out.push(d);
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  };
  return { add, finish, stats };
}

/** Daily summaries from an array or other iterable of log lines. */
export function summarizeLines(lines, options) {
  const s = createSummarizer(options);
  for (const line of lines) s.add(line);
  return s.finish();
}

/**
 * Merge freshly parsed days into the saved ones. A day is replaced only when the fresh copy saw at
 * least as many log lines, so a rotated log that lost the start of a day never shrinks its numbers.
 * Days older than `keepDays` are dropped.
 */
export function mergeDays(saved = [], fresh = [], { keepDays = 400, now = new Date() } = {}) {
  const byDate = new Map(saved.map((d) => [d.date, d]));
  for (const d of fresh) {
    const old = byDate.get(d.date);
    if (!old || d.lines >= old.lines) byDate.set(d.date, d);
  }
  const cutoff = dayKey(new Date(now.valueOf() - keepDays * 864e5));
  return [...byDate.values()].filter((d) => d.date >= cutoff).sort((a, b) => a.date.localeCompare(b.date));
}

const addMaps = (list, key) => {
  const out = {};
  for (const d of list) for (const [k, v] of Object.entries(d[key] ?? {})) bump(out, k, v);
  return out;
};
const sum = (list, f) => list.reduce((s, d) => s + f(d), 0);
const lastN = (days, n, end) => {
  const to = end.toLocaleDateString('en-CA', { timeZone: ET });
  const from = new Date(end.valueOf() - (n - 1) * 864e5).toLocaleDateString('en-CA', { timeZone: ET });
  return days.filter((d) => d.date >= from && d.date <= to);
};

/** Fill in missing days with zeros so charts have a point for every date. */
export function dailySeries(days, n, end = new Date()) {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const date = new Date(end.valueOf() - i * 864e5).toLocaleDateString('en-CA', { timeZone: ET });
    const d = byDate.get(date);
    out.push({ date, pageviews: d?.pageviews ?? 0, visitors: d?.visitors ?? 0, ai: d?.views.ai ?? 0, aiReferrals: d ? Object.values(d.aiReferrals).reduce((a, b) => a + b, 0) : 0, has: Boolean(d) });
  }
  return out;
}

/** The current (partial) Eastern-time day, or null when nothing has been logged yet today. */
export function todaySummary(days, now = new Date()) {
  const date = now.toLocaleDateString('en-CA', { timeZone: ET });
  const d = days.find((x) => x.date === date);
  if (!d) return null;
  return {
    date,
    pageviews: d.pageviews,
    visitors: d.visitors,
    aiCrawlerHits: d.views.ai,
    aiReferrals: Object.values(d.aiReferrals).reduce((a, b) => a + b, 0),
  };
}

const change = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);

/** Everything the Analytics page shows for the last `windowDays` days, plus the window before it for comparison. */
export function summarize(days, { windowDays = 28, end = new Date() } = {}) {
  const cur = lastN(days, windowDays, end);
  const prev = lastN(days, windowDays, new Date(end.valueOf() - windowDays * 864e5)).slice();
  const topList = (list, key, n) => Object.entries(addMaps(list, key)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n);

  const pv = sum(cur, (d) => d.pageviews);
  const pvPrev = sum(prev, (d) => d.pageviews);
  const vis = sum(cur, (d) => d.visitors); // sum of daily uniques, so "visits" more than "people"
  const visPrev = sum(prev, (d) => d.visitors);
  const refClasses = addMaps(cur, 'refClasses');
  const aiRefs = addMaps(cur, 'aiReferrals');
  const aiRefTotal = Object.values(aiRefs).reduce((a, b) => a + b, 0);
  const aiRefTotalPrev = sum(prev, (d) => Object.values(d.aiReferrals).reduce((a, b) => a + b, 0));

  const bots = {};
  for (const d of cur) {
    for (const [id, rec] of Object.entries(d.aiBots)) {
      const b = (bots[id] ??= { id, hits: 0, paths: {}, status: {}, lastSeen: '' });
      b.hits += rec.hits;
      for (const [p, n] of Object.entries(rec.paths)) bump(b.paths, p, n);
      for (const [s, n] of Object.entries(rec.status)) bump(b.status, s, n);
      if (d.date > b.lastSeen) b.lastSeen = d.date;
    }
  }
  const botRows = Object.values(bots)
    .map((b) => {
      const meta = AI_BOTS.find((x) => x.id === b.id);
      const [topPath] = Object.entries(b.paths).sort((x, y) => y[1] - x[1])[0] ?? [];
      const bad = Object.entries(b.status).filter(([s]) => Number(s) >= 400).reduce((a, [, n]) => a + n, 0);
      return { id: b.id, name: meta?.name ?? b.id, operator: meta?.operator ?? '', purpose: meta?.purpose ?? 'train', hits: b.hits, lastSeen: b.lastSeen, topPath: topPath ?? '', errors: bad, distinctPages: Object.keys(b.paths).length };
    })
    .sort((a, b) => b.hits - a.hits);
  const aiHits = sum(cur, (d) => d.views.ai);
  const aiHitsPrev = sum(prev, (d) => d.views.ai);

  return {
    windowDays,
    from: cur[0]?.date ?? null,
    to: cur.at(-1)?.date ?? null,
    coverageDays: cur.length,
    pageviews: pv,
    pageviewsChange: change(pv, pvPrev),
    visitors: vis,
    visitorsChange: change(vis, visPrev),
    humanShare: (() => {
      const all = sum(cur, (d) => d.views.human + d.views.bot + d.views.ai + d.views.searchbot);
      return all ? Math.round((sum(cur, (d) => d.views.human) / all) * 1000) / 10 : null;
    })(),
    botViews: { ai: aiHits, search: sum(cur, (d) => d.views.searchbot), other: sum(cur, (d) => d.views.bot) },
    series: dailySeries(days, Math.min(windowDays, 90), end),
    topPages: topList(cur, 'pages', 15),
    topReferrers: topList(cur, 'referrers', 12),
    refClasses,
    searchBots: topList(cur, 'searchBots', 6),
    notFound: topList(cur, 'notFound', 10),
    errors: sum(cur, (d) => d.errors),
    ai: {
      crawlerHits: aiHits,
      crawlerHitsChange: change(aiHits, aiHitsPrev),
      crawlers: botRows,
      referrals: Object.entries(aiRefs).sort((a, b) => b[1] - a[1]),
      referralTotal: aiRefTotal,
      referralChange: change(aiRefTotal, aiRefTotalPrev),
      referralPages: topList(cur, 'aiReferralPages', 10),
      referralShare: pv ? Math.round((aiRefTotal / pv) * 1000) / 10 : null,
    },
  };
}
