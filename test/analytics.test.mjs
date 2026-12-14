import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { parseLine, classifyAgent, classifyReferrer, isPageView, isProbe, createSummarizer, summarizeLines, mergeDays, summarize, dailySeries, todaySummary } from '../scripts/lib/logstats.mjs';
import { parseRobots, robotsBlocksAgent, pageSignals, readiness } from '../scripts/lib/aeo.mjs';
import { parseServiceAccount, signJwt, windows, shapeTotals, fetchSearchConsole } from '../scripts/lib/searchconsole.mjs';

const log = (o) =>
  `${o.ip ?? '203.0.113.5'} - - [${o.time ?? '18/Nov/2026:16:27:00 +0000'}] "${o.method ?? 'GET'} ${o.path ?? '/'} HTTP/1.1" ${o.status ?? 200} ${o.bytes ?? 1234} "${o.ref ?? '-'}" "${o.ua ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36'}"${o.host ? ` "${o.host}" "${o.type ?? 'text/html; charset=utf-8'}"` : ''}`;

test('parseLine reads nginx combined lines and converts the time zone offset', () => {
  const r = parseLine(log({ time: '18/Nov/2026:11:27:00 -0500', path: '/news/?x=1', ref: 'https://www.google.com/' }));
  assert.equal(r.method, 'GET');
  assert.equal(r.path, '/news/?x=1');
  assert.equal(r.status, 200);
  assert.equal(r.referrer, 'https://www.google.com/');
  assert.equal(r.time.toISOString(), '2026-11-18T16:27:00.000Z');
  assert.equal(parseLine('not a log line'), null);
  assert.equal(parseLine(log({ ref: '-' })).referrer, '');
});

test('classifyAgent names AI crawlers and tells search crawlers, other bots and people apart', () => {
  assert.equal(classifyAgent('Mozilla/5.0 AppleWebKit/537.36; compatible; GPTBot/1.2; +https://openai.com/gptbot').bot.id, 'GPTBot');
  assert.equal(classifyAgent('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0').bot.purpose, 'search');
  assert.equal(classifyAgent('Mozilla/5.0 ... ChatGPT-User/1.0').bot.purpose, 'answer');
  assert.equal(classifyAgent('ClaudeBot/1.0').bot.operator, 'Anthropic');
  assert.equal(classifyAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').kind, 'searchbot');
  assert.equal(classifyAgent('curl/8.4.0').kind, 'bot');
  assert.equal(classifyAgent('UptimeRobot/2.0').kind, 'bot');
  assert.equal(classifyAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1').kind, 'human');
  assert.equal(classifyAgent('').kind, 'bot');
});

test('classifyReferrer sorts visits into AI, search, social, internal and direct, including ChatGPT utm links', () => {
  assert.deepEqual(classifyReferrer('https://chatgpt.com/', '/x/').name, 'ChatGPT');
  assert.equal(classifyReferrer('', '/x/?utm_source=chatgpt.com').cls, 'ai');
  assert.equal(classifyReferrer('https://www.perplexity.ai/search/abc', '/').name, 'Perplexity');
  assert.equal(classifyReferrer('https://gemini.google.com/app', '/').name, 'Gemini');
  assert.equal(classifyReferrer('https://www.google.com/', '/').name, 'Google');
  assert.equal(classifyReferrer('https://news.google.com/articles/x', '/').name, 'Google News / Discover');
  assert.equal(classifyReferrer('https://l.facebook.com/l.php?u=x', '/').cls, 'social');
  assert.equal(classifyReferrer('https://bristolbrief.com/news/', '/').cls, 'internal');
  assert.equal(classifyReferrer('', '/').cls, 'direct');
  assert.equal(classifyReferrer('https://example.org/post', '/').cls, 'other');
});

test('isPageView counts page GETs only', () => {
  const v = (o) => isPageView({ method: 'GET', status: 200, path: '/', ...o });
  assert.equal(v({}), true);
  assert.equal(v({ path: '/towns/taunton/' }), true);
  assert.equal(v({ path: '/_astro/app.abc.js' }), false);
  assert.equal(v({ path: '/rss.xml' }), false);
  assert.equal(v({ path: '/api/subscribe' }), false);
  assert.equal(v({ path: '/admin/' }), false);
  assert.equal(v({ status: 404 }), false);
  assert.equal(v({ method: 'POST' }), false);
  assert.equal(v({ status: 304 }), true);
});

test('summarizeLines counts views, visitors, referrers, AI crawlers and AI referrals by Eastern-time day', () => {
  const lines = [
    log({ ip: '1.1.1.1', path: '/', ref: 'https://www.google.com/' }),
    log({ ip: '1.1.1.1', path: '/news/' }),
    log({ ip: '2.2.2.2', path: '/stories/a/', ref: 'https://chatgpt.com/' }),
    log({ ip: '3.3.3.3', path: '/news/', ua: 'Mozilla/5.0 (compatible; GPTBot/1.2)' }),
    log({ ip: '3.3.3.3', path: '/stories/a/', ua: 'Mozilla/5.0 (compatible; GPTBot/1.2)', status: 404 }),
    log({ ip: '4.4.4.4', path: '/', ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }),
    log({ ip: '5.5.5.5', path: '/', ua: 'curl/8.4.0' }),
    log({ ip: '6.6.6.6', path: '/_astro/x.js' }),
    log({ ip: '7.7.7.7', path: '/missing/', status: 404 }),
    log({ time: '19/Nov/2026:03:30:00 +0000', ip: '8.8.8.8', path: '/' }), // 10:30 p.m. Nov. 18 Eastern
    log({ time: '19/Nov/2026:06:00:00 +0000', ip: '9.9.9.9', path: '/' }), // 1 a.m. Nov. 19 Eastern
  ];
  const days = summarizeLines(lines, { salt: 'x' });
  assert.deepEqual(days.map((d) => d.date), ['2026-11-18', '2026-11-19']);
  const d = days[0];
  assert.equal(d.pageviews, 4);
  assert.equal(d.visitors, 3);
  assert.equal(d.pages['/news/'], 1);
  assert.equal(d.refClasses.search, 1);
  assert.equal(d.refClasses.ai, 1);
  assert.deepEqual(d.aiReferrals, { ChatGPT: 1 });
  assert.deepEqual(d.aiReferralPages, { '/stories/a/': 1 });
  assert.equal(d.aiBots.GPTBot.hits, 2);
  assert.deepEqual(d.aiBots.GPTBot.status, { 200: 1, 404: 1 });
  assert.deepEqual(d.searchBots, { Googlebot: 1 });
  assert.equal(d.views.bot, 1);
  assert.deepEqual(d.notFound, { '/missing/': 1 });
  assert.equal(days[1].pageviews, 1);
  assert.ok(!JSON.stringify(days).includes('1.1.1.1'), 'IP addresses are never saved');
});

test('mergeDays keeps the fuller copy of a day and drops days past the retention window', () => {
  const day = (date, lines, pageviews) => ({ date, lines, pageviews });
  const merged = mergeDays([day('2026-11-17', 100, 90), day('2026-01-01', 5, 5)], [day('2026-11-17', 60, 50), day('2026-11-18', 10, 8)], { keepDays: 100, now: new Date('2026-11-19T12:00:00Z') });
  assert.deepEqual(merged.map((d) => [d.date, d.pageviews]), [['2026-11-17', 90], ['2026-11-18', 8]]);
  const replaced = mergeDays([day('2026-11-17', 60, 50)], [day('2026-11-17', 100, 90)], { now: new Date('2026-11-19T12:00:00Z') });
  assert.equal(replaced[0].pageviews, 90);
});

test('summarize totals a window, compares it with the one before and ranks AI crawlers and referrals', () => {
  const mk = (date, pv, vis, ai = {}, refs = {}) => ({
    date, lines: 10, pageviews: pv, visitors: vis, views: { human: pv, searchbot: 1, bot: 2, ai: Object.values(ai).reduce((a, r) => a + r.hits, 0) },
    pages: { '/': pv }, referrers: { Google: 2, ...refs }, refClasses: { ai: Object.values(refs).reduce((a, b) => a + b, 0), search: 2, social: 0, internal: 0, direct: pv, other: 0 },
    aiReferrals: refs, aiReferralPages: Object.keys(refs).length ? { '/stories/a/': 1 } : {}, aiBots: ai, searchBots: { Googlebot: 1 }, notFound: {}, errors: 0,
  });
  const days = [
    mk('2026-11-05', 50, 40), mk('2026-11-06', 50, 40),
    mk('2026-11-18', 100, 80, { GPTBot: { hits: 6, paths: { '/news/': 4, '/': 2 }, status: { 200: 5, 404: 1 } } }, { ChatGPT: 3 }),
    mk('2026-11-19', 120, 90, { ClaudeBot: { hits: 2, paths: { '/': 2 }, status: { 200: 2 } } }),
  ];
  const s = summarize(days, { windowDays: 7, end: new Date('2026-11-19T15:00:00Z') });
  assert.equal(s.pageviews, 220);
  assert.equal(s.pageviewsChange, 340); // 220 now against 50 in the week before
  assert.equal(s.ai.crawlerHits, 8);
  assert.deepEqual(s.ai.crawlers.map((c) => [c.id, c.hits]), [['GPTBot', 6], ['ClaudeBot', 2]]);
  assert.equal(s.ai.crawlers[0].topPath, '/news/');
  assert.equal(s.ai.crawlers[0].errors, 1);
  assert.deepEqual(s.ai.referrals, [['ChatGPT', 3]]);
  assert.equal(s.ai.referralShare, 1.4);
  assert.equal(s.series.length, 7);
  assert.equal(s.series.at(-1).pageviews, 120);
  assert.equal(dailySeries(days, 3, new Date('2026-11-19T15:00:00Z')).filter((x) => x.has).length, 2);
});

test('robots.txt parsing finds blocked AI crawlers', () => {
  const open = parseRobots('User-agent: *\nDisallow: /admin/\nDisallow: /api/\n');
  assert.equal(robotsBlocksAgent(open, 'GPTBot'), false);
  const blocked = parseRobots('User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin/\n');
  assert.equal(robotsBlocksAgent(blocked, 'GPTBot'), true);
  assert.equal(robotsBlocksAgent(blocked, 'ClaudeBot'), false);
  const all = parseRobots('User-agent: *\nDisallow: /\n');
  assert.equal(robotsBlocksAgent(all, 'PerplexityBot'), true);
  const allowedOwn = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /\n');
  assert.equal(robotsBlocksAgent(allowedOwn, 'GPTBot'), false);
  const multi = parseRobots('User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n');
  assert.equal(robotsBlocksAgent(multi, 'ClaudeBot'), true);
});

test('pageSignals and readiness report what a page gives answer engines', () => {
  const bare = '<html><head><title>x</title></head><body><h1>Hi</h1></body></html>';
  assert.equal(pageSignals(bare).jsonLd, false);
  const rich = `<html><head><link rel="canonical" href="https://x/"><meta name="description" content="${'A real description of the site. '.repeat(3)}"><meta property="og:title" content="x"><link rel="alternate" type="application/rss+xml" href="/rss.xml"><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"NewsMediaOrganization"},{"@type":"WebSite"}]}</script></head><body><h1>x</h1></body></html>`;
  const s = pageSignals(rich);
  assert.deepEqual(s.jsonLdTypes.sort(), ['NewsMediaOrganization', 'WebSite']);
  assert.equal(s.canonical && s.description && s.openGraph && s.feedLink, true);
  const bad = readiness({ robots: 'User-agent: *\nDisallow: /\n', sitemapOk: true, llmsOk: false, homeHtml: bare });
  assert.equal(bad.find((c) => c.id === 'robots').status, 'fail');
  assert.equal(bad.find((c) => c.id === 'jsonld').status, 'fail');
  const good = readiness({ robots: 'User-agent: *\nDisallow: /admin/\n', sitemapOk: true, llmsOk: true, homeHtml: rich, storyHtml: rich.replace('NewsMediaOrganization', 'NewsArticle') });
  assert.equal(good.every((c) => c.status === 'ok'), true);
  assert.equal(readiness({}).find((c) => c.id === 'robots').status, 'warn');
});

test('service account parsing accepts raw or base64 JSON, and the JWT verifies against the public key', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const json = JSON.stringify({ client_email: 'sa@proj.iam.gserviceaccount.com', private_key: privateKey });
  for (const v of [json, Buffer.from(json).toString('base64'), json.replace(/\n/g, '\\n')]) {
    assert.equal(parseServiceAccount(v)?.email, 'sa@proj.iam.gserviceaccount.com');
  }
  assert.equal(parseServiceAccount(''), null);
  assert.equal(parseServiceAccount('{"nope":1}'), null);
  const account = parseServiceAccount(json);
  const jwt = signJwt(account, new Date('2026-11-19T12:00:00Z'));
  const [h, c, sig] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
  assert.equal(claims.iss, account.email);
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/webmasters.readonly');
  assert.equal(claims.exp - claims.iat, 3000);
  assert.equal(createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, 'base64url')), true);
});

test('windows ends two days back and the comparison window is the same length just before it', () => {
  const w = windows(28, new Date('2026-11-30T12:00:00Z'));
  assert.deepEqual(w.current, { startDate: '2026-11-01', endDate: '2026-11-28' });
  assert.equal(w.previous.endDate, '2026-10-31');
  assert.equal(w.previous.startDate, '2026-10-04');
});

test('shapeTotals computes clicks, CTR, weighted position and change', () => {
  const rows = (c, i, p, date) => ({ keys: [date], clicks: c, impressions: i, ctr: c / i, position: p });
  const t = shapeTotals([rows(10, 100, 5, '2026-11-02'), rows(30, 300, 3, '2026-11-01')], [rows(20, 400, 6, '2026-10-01')]);
  assert.equal(t.clicks, 40);
  assert.equal(t.ctr, 10);
  assert.equal(t.position, 3.5);
  assert.equal(t.clicksChange, 100);
  assert.equal(t.positionChange, -2.5);
  assert.deepEqual(t.series.map((s) => s.date), ['2026-11-01', '2026-11-02']);
});

test('fetchSearchConsole survives one failing report and flags an unreachable property', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const account = { email: 'sa@x.iam.gserviceaccount.com', key: privateKey };
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 't' }), { status: 200 });
    const body = JSON.parse(init.body);
    calls.push(`${body.type}:${body.dimensions[0]}`);
    if (body.type === 'discover') return new Response(JSON.stringify({ error: { message: 'no data' } }), { status: 400 });
    const rows = [{ keys: [body.dimensions[0] === 'date' ? '2026-11-01' : 'q'], clicks: 5, impressions: 50, ctr: 0.1, position: 4 }];
    return new Response(JSON.stringify({ rows }), { status: 200 });
  };
  const r = await fetchSearchConsole({ account, site: 'sc-domain:bristolbrief.com', fetchImpl, now: new Date('2026-11-30T12:00:00Z') });
  assert.equal(r.reachable, true);
  assert.equal(r.web.clicks, 5);
  assert.equal(r.discover, null);
  assert.ok(r.errors.some((e) => e.startsWith('Discover')));
  assert.ok(calls.includes('web:query') && calls.includes('googleNews:date'));

  const denied = async (url) => (String(url).includes('oauth2') ? new Response(JSON.stringify({ access_token: 't' }), { status: 200 }) : new Response(JSON.stringify({ error: { message: 'User does not have sufficient permission' } }), { status: 403 }));
  const d = await fetchSearchConsole({ account, site: 'sc-domain:bristolbrief.com', fetchImpl: denied, now: new Date('2026-11-30T12:00:00Z') });
  assert.equal(d.reachable, false);
  assert.match(d.errors[0], /Add the service account as a user/);
});

test('parseLine reads the host and content type from the site log format and leaves them empty otherwise', () => {
  const tagged = parseLine(log({ host: 'Bristolbrief.com:443', type: 'text/html; charset=utf-8' }));
  assert.equal(tagged.host, 'bristolbrief.com');
  assert.equal(tagged.contentType, 'text/html; charset=utf-8');
  const plain = parseLine(log({}));
  assert.equal(plain.host, '');
  assert.equal(plain.contentType, '');
  assert.equal(parseLine(log({ host: 'x.com', type: '-' })).contentType, '');
});

test('lines for other sites on the server are skipped, and untagged lines are flagged', () => {
  const lines = [
    log({ ip: '1.1.1.1', path: '/', host: 'bristolbrief.com' }),
    log({ ip: '2.2.2.2', path: '/rest/v1/admin_story_edits?select=*', host: 'frontiernewswire.com', type: 'application/json' }),
    log({ ip: '3.3.3.3', path: '/.netlify/functions/fred-proxy', host: 'api.example.org', type: 'application/json' }),
    log({ ip: '4.4.4.4', path: '/news/' }), // no host field: kept, but counted as untagged
  ];
  const s = createSummarizer({ salt: 'x' });
  for (const l of lines) s.add(l);
  const days = s.finish();
  assert.deepEqual(s.stats, { lines: 2, foreign: 2, untagged: 1 });
  assert.equal(days[0].pageviews, 2);
  assert.deepEqual(Object.keys(days[0].pages).sort(), ['/', '/news/']);
});

test('only text/html responses and real page paths count as page views; scanner probes are set aside', () => {
  const v = (o) => isPageView({ method: 'GET', status: 200, path: '/', contentType: '', ...o });
  assert.equal(v({ contentType: 'text/html; charset=utf-8' }), true);
  assert.equal(v({ contentType: 'application/json' }), false);
  assert.equal(v({ path: '/rest/v1/events?select=*' }), false);
  assert.equal(v({ path: '/.netlify/functions/fred-proxy' }), false);
  assert.equal(v({ path: '/mcp' }), false);
  assert.equal(v({ path: '/sse' }), false);
  assert.equal(v({ path: '/towns/taunton/', contentType: 'text/html' }), true);
  assert.equal(v({ path: '/news/', status: 304, contentType: 'text/html' }), true);
  assert.equal(isProbe('/wp-login.php'), true);
  assert.equal(isProbe('/.env'), true);
  assert.equal(isProbe('/news/'), false);
  const days = summarizeLines([log({ path: '/mcp', status: 404, host: 'bristolbrief.com' }), log({ path: '/api/mcp', status: 404, host: 'bristolbrief.com' }), log({ path: '/missing/', status: 404, host: 'bristolbrief.com' })], { salt: 'x' });
  assert.deepEqual(days[0].notFound, { '/missing/': 1 });
  assert.equal(days[0].probes, 2);
});

test('todaySummary reports the partial current day, or null before anything is logged', () => {
  const days = summarizeLines([log({ time: '14/Dec/2026:15:00:00 +0000', path: '/', host: 'bristolbrief.com' }), log({ time: '14/Dec/2026:15:05:00 +0000', ip: '9.9.9.9', path: '/news/', host: 'bristolbrief.com', ref: 'https://chatgpt.com/' })], { salt: 'x' });
  const t = todaySummary(days, new Date('2026-12-14T18:00:00Z'));
  assert.deepEqual(t, { date: '2026-12-14', pageviews: 2, visitors: 2, aiCrawlerHits: 0, aiReferrals: 1 });
  assert.equal(todaySummary(days, new Date('2026-12-15T18:00:00Z')), null);
  // With only today's data, a window that ends yesterday has no complete days yet.
  const s = summarize(days, { windowDays: 28, end: new Date('2026-12-13T18:00:00Z') });
  assert.equal(s.coverageDays, 0);
  assert.equal(s.pageviews, 0);
});
