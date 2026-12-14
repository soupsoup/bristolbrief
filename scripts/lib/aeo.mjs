// Answer-engine (AEO) readiness: can AI crawlers fetch the site, and does it hand them the
// signals answer engines use to cite a source. Pure checks over text the admin page fetches.

import { AI_BOTS } from './logstats.mjs';

/** Groups from a robots.txt: [{ agents: ['gptbot'], rules: [{ allow: false, path: '/' }] }]. */
export function parseRobots(text = '') {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [field, ...rest] = line.split(':');
    const value = rest.join(':').trim();
    const f = field.trim().toLowerCase();
    if (f === 'user-agent') {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((f === 'allow' || f === 'disallow') && cur) {
      cur.rules.push({ allow: f === 'allow', path: value });
      lastWasAgent = false;
    } else lastWasAgent = false;
  }
  return groups;
}

/**
 * True when `agent` may not fetch the home page under these robots rules: its own group if it has
 * one, else the "*" group. Only rules that cover "/" itself matter ("Disallow: /" or "/*"; an
 * "Allow: /" overrides at equal length), which is the question an answer engine asks.
 */
export function robotsBlocksAgent(groups, agent) {
  const name = agent.toLowerCase();
  const own = groups.filter((g) => g.agents.includes(name));
  const rules = (own.length ? own : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  let best = null;
  for (const r of rules) {
    const covers = r.path === '/' || r.path === '/*' || r.path === '/$';
    if (!covers) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return Boolean(best && !best.allow);
}

/** What a page tells crawlers about itself. */
export function pageSignals(html = '') {
  const ld = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  const types = new Set();
  for (const m of ld) {
    try {
      const walk = (v) => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === 'object') {
          if (v['@type']) [].concat(v['@type']).forEach((t) => types.add(String(t)));
          if (v['@graph']) walk(v['@graph']);
        }
      };
      walk(JSON.parse(m[1]));
    } catch {
      /* invalid JSON-LD counts as none */
    }
  }
  const has = (re) => re.test(html);
  return {
    jsonLd: ld.length > 0,
    jsonLdTypes: [...types],
    canonical: has(/<link[^>]+rel=["']canonical["']/i),
    description: has(/<meta[^>]+name=["']description["'][^>]+content=["'][^"']{40,}/i),
    openGraph: has(/<meta[^>]+property=["']og:title["']/i),
    feedLink: has(/<link[^>]+type=["']application\/(?:rss|atom)\+xml["']/i),
    h1: (html.match(/<h1[\s>]/gi) ?? []).length,
    noindex: has(/<meta[^>]+name=["']robots["'][^>]+content=["'][^"']*noindex/i),
  };
}

const NEWS_TYPES = ['NewsArticle', 'Article', 'ReportageNewsArticle', 'NewsMediaOrganization', 'Organization', 'WebSite'];

/**
 * The checklist. `fetched` carries the text of robots.txt, sitemap.xml status, llms.txt status and
 * the home page HTML (any may be null when the fetch failed).
 */
export function readiness({ robots = null, sitemapOk = null, llmsOk = null, homeHtml = null, storyHtml = null } = {}) {
  const out = [];
  const add = (id, label, status, detail) => out.push({ id, label, status, detail });

  if (robots == null) add('robots', 'AI crawlers allowed in robots.txt', 'warn', 'Could not read /robots.txt.');
  else {
    const groups = parseRobots(robots);
    const blocked = AI_BOTS.filter((b) => robotsBlocksAgent(groups, b.name)).map((b) => b.name);
    const searchBlocked = ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot'].filter((n) => blocked.includes(n));
    if (!blocked.length) add('robots', 'AI crawlers allowed in robots.txt', 'ok', 'No AI crawler is blocked. Answer engines can fetch and cite the site.');
    else add('robots', 'AI crawlers allowed in robots.txt', searchBlocked.length ? 'fail' : 'warn', `Blocked: ${blocked.join(', ')}.${searchBlocked.length ? ' Blocking search crawlers keeps the site out of those answers.' : ''}`);
  }
  add('sitemap', 'Sitemap', sitemapOk == null ? 'warn' : sitemapOk ? 'ok' : 'fail', sitemapOk ? '/sitemap.xml responds.' : sitemapOk == null ? 'Could not check /sitemap.xml.' : '/sitemap.xml did not respond with 200.');
  add('llms', 'llms.txt', llmsOk ? 'ok' : 'warn', llmsOk ? '/llms.txt responds.' : 'No /llms.txt. Optional: a plain-text guide to the site for AI tools. Support among answer engines is still limited.');

  if (homeHtml == null) add('home', 'Home page signals', 'warn', 'Could not fetch the home page.');
  else {
    const s = pageSignals(homeHtml);
    const org = s.jsonLdTypes.some((t) => NEWS_TYPES.includes(t));
    add('jsonld', 'Structured data (JSON-LD)', s.jsonLd && org ? 'ok' : 'fail', s.jsonLd ? `Found: ${s.jsonLdTypes.join(', ') || 'unrecognized'}.` : 'None on the home page. NewsMediaOrganization and WebSite markup helps answer engines identify the publisher.');
    add('canonical', 'Canonical link', s.canonical ? 'ok' : 'fail', s.canonical ? 'Present.' : 'Missing <link rel="canonical">.');
    add('description', 'Meta description', s.description ? 'ok' : 'warn', s.description ? 'Present.' : 'Missing or very short.');
    add('og', 'Open Graph tags', s.openGraph ? 'ok' : 'warn', s.openGraph ? 'Present.' : 'Missing og:title.');
    add('feed', 'RSS feed link', s.feedLink ? 'ok' : 'warn', s.feedLink ? 'Advertised in the page head.' : 'No <link rel="alternate"> to the feed.');
    add('noindex', 'Not blocked by noindex', s.noindex ? 'fail' : 'ok', s.noindex ? 'The home page has a noindex tag.' : 'No noindex on the home page.');
  }
  if (storyHtml != null) {
    const s = pageSignals(storyHtml);
    const article = s.jsonLdTypes.some((t) => /Article/.test(t));
    add('article', 'Article markup on story pages', article ? 'ok' : 'fail', article ? `Found: ${s.jsonLdTypes.join(', ')}.` : 'Story pages have no NewsArticle JSON-LD (headline, date, author, publisher). It is the main structured signal for news citations.');
  }
  return out;
}
