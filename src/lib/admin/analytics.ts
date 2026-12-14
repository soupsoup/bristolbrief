// Data for the admin Analytics page: daily traffic summarized from the server logs
// (scripts/traffic-stats.mjs), Google Search Console numbers, and live answer-engine readiness checks.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { summarize, todaySummary } from '../../../scripts/lib/logstats.mjs';
import { fetchSearchConsole, parseServiceAccount } from '../../../scripts/lib/searchconsole.mjs';
import { readiness } from '../../../scripts/lib/aeo.mjs';

const env = (k: string) => (typeof process !== 'undefined' ? process.env[k] : undefined) ?? (import.meta.env[k] as string | undefined);

export const analyticsDir = () => env('ANALYTICS_DIR') || join(process.cwd(), '.analytics');

type Cached<T> = { at: number; value: T };
const cache = new Map<string, Cached<any>>();
async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export type TrafficDoc = { updated: string; source: string; days: any[]; mixedLogs?: boolean; version?: number };

/** The saved daily summaries, or null when the log job has not run yet. */
export async function loadTraffic(): Promise<TrafficDoc | null> {
  return cached('traffic', 60_000, async () => {
    try {
      const doc = JSON.parse(await readFile(join(analyticsDir(), 'traffic.json'), 'utf8')) as TrafficDoc;
      // A file written under older counting rules (it mixed in other sites on the server) is not shown.
      return doc.version === 2 ? doc : null;
    } catch {
      return null;
    }
  });
}

/** Totals for the last `windowDays` complete days: the window ends yesterday so today's partial day never drags a comparison down. */
export const trafficSummary = (doc: TrafficDoc, windowDays: number) => ({
  ...summarize(doc.days, { windowDays, end: new Date(Date.now() - 864e5) }),
  today: todaySummary(doc.days),
});

export type SearchResult =
  | { status: 'unconfigured' }
  | { status: 'error'; error: string }
  | { status: 'ok'; data: Awaited<ReturnType<typeof fetchSearchConsole>> };

export const searchSite = () => env('SEARCH_CONSOLE_SITE') || 'sc-domain:bristolbrief.com';

/** Search Console numbers for the last `days` days, cached for 30 minutes. */
export async function loadSearch(days: number): Promise<SearchResult> {
  const raw = env('GOOGLE_SERVICE_ACCOUNT_JSON');
  if (!raw) return { status: 'unconfigured' };
  const account = parseServiceAccount(raw);
  if (!account) return { status: 'error', error: 'GOOGLE_SERVICE_ACCOUNT_JSON is set but is not a service account key (it needs client_email and private_key).' };
  try {
    const data = await cached(`gsc:${days}`, 30 * 60_000, () => fetchSearchConsole({ account, site: searchSite(), days }));
    return { status: 'ok', data };
  } catch (err) {
    return { status: 'error', error: (err as Error).message };
  }
}

async function get(url: URL, asText = true) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6_000), headers: { 'user-agent': 'BristolBriefAdminCheck/1.0' }, redirect: 'follow' });
    return { ok: res.status === 200, text: asText ? await res.text() : '' };
  } catch {
    return { ok: false, text: null as string | null };
  }
}

/** Live answer-engine readiness checks against the public site, cached for an hour. */
export async function loadReadiness(origin: string, storyPath?: string) {
  return cached(`aeo:${origin}:${storyPath ?? ''}`, 60 * 60_000, async () => {
    const [robots, sitemap, llms, home, story] = await Promise.all([
      get(new URL('/robots.txt', origin)),
      get(new URL('/sitemap.xml', origin), false),
      get(new URL('/llms.txt', origin), false),
      get(new URL('/', origin)),
      storyPath ? get(new URL(storyPath, origin)) : Promise.resolve({ ok: false, text: null as string | null }),
    ]);
    return readiness({
      robots: robots.ok ? robots.text : null,
      sitemapOk: sitemap.text === null ? null : sitemap.ok,
      llmsOk: llms.ok,
      homeHtml: home.ok ? home.text : null,
      storyHtml: story.ok ? story.text : null,
    });
  });
}
