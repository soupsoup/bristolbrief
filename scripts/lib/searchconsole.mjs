// Google Search Console numbers for the admin Analytics page, read with a service account
// (no extra packages: the JWT is signed with node:crypto). Search Console data lags about two days.

import { createSign } from 'node:crypto';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/webmasters/v3/sites';
const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** Parse GOOGLE_SERVICE_ACCOUNT_JSON (raw JSON or base64 of it). Returns { email, key } or null. */
export function parseServiceAccount(value) {
  if (!value || !String(value).trim()) return null;
  const text = String(value).trim();
  for (const candidate of [text, safe(() => Buffer.from(text, 'base64').toString('utf8'))]) {
    if (!candidate) continue;
    try {
      const j = JSON.parse(candidate);
      if (j.client_email && j.private_key) return { email: j.client_email, key: String(j.private_key).replace(/\\n/g, '\n') };
    } catch {
      /* try the next form */
    }
  }
  return null;
}
const safe = (f) => {
  try {
    return f();
  } catch {
    return null;
  }
};

/** The signed JWT Google exchanges for an access token. */
export function signJwt({ email, key }, now = new Date()) {
  const iat = Math.floor(now.valueOf() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3000 }));
  const signature = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(key);
  return `${head}.${claims}.${b64url(signature)}`;
}

export async function getAccessToken(account, { fetchImpl = fetch, now = new Date() } = {}) {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(account, now) }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`Google sign-in failed (${res.status}): ${body.error_description ?? body.error ?? 'no token'}`);
  return body.access_token;
}

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.valueOf() + n * 864e5);

/** The date windows to ask for: `days` ending 2 days ago, and the `days` before that. */
export function windows(days = 28, now = new Date()) {
  const end = addDays(now, -2);
  const start = addDays(end, -(days - 1));
  const prevEnd = addDays(start, -1);
  const prevStart = addDays(prevEnd, -(days - 1));
  return { current: { startDate: ymd(start), endDate: ymd(end) }, previous: { startDate: ymd(prevStart), endDate: ymd(prevEnd) } };
}

export async function query(token, site, body, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${API}/${encodeURIComponent(site)}/searchAnalytics/query`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json?.error?.message ?? `HTTP ${res.status}`;
    const hint = res.status === 403 ? ' Add the service account as a user of this property in Search Console.' : '';
    throw new Error(`Search Console: ${msg}${hint}`);
  }
  return json.rows ?? [];
}

const round = (n, p = 1) => Math.round(n * 10 ** p) / 10 ** p;
const totalOf = (rows) => {
  const clicks = rows.reduce((s, r) => s + r.clicks, 0);
  const impressions = rows.reduce((s, r) => s + r.impressions, 0);
  const weighted = rows.reduce((s, r) => s + r.position * r.impressions, 0);
  return { clicks, impressions, ctr: impressions ? round((clicks / impressions) * 100, 2) : 0, position: impressions ? round(weighted / impressions) : null };
};
const pct = (now, before) => (before > 0 ? round(((now - before) / before) * 100) : null);

/** Shape raw rows from the date query into totals, change and a daily series. */
export function shapeTotals(currentRows, previousRows) {
  const cur = totalOf(currentRows);
  const prev = totalOf(previousRows);
  return {
    ...cur,
    clicksChange: pct(cur.clicks, prev.clicks),
    impressionsChange: pct(cur.impressions, prev.impressions),
    positionChange: cur.position != null && prev.position != null ? round(cur.position - prev.position) : null,
    series: currentRows.map((r) => ({ date: r.keys[0], clicks: r.clicks, impressions: r.impressions })).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

const shapeRow = (r) => ({ key: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: round(r.ctr * 100, 2), position: round(r.position) });

/**
 * All the Search Console numbers in one object: totals for Google web search, plus Discover and
 * Google News when the property has them, the top queries and pages, and devices. Each part that
 * fails is reported in `errors` instead of failing the whole page.
 */
export async function fetchSearchConsole({ account, site, days = 28, now = new Date(), fetchImpl = fetch }) {
  const w = windows(days, now);
  const token = await getAccessToken(account, { fetchImpl, now });
  const q = (body) => query(token, site, body, { fetchImpl });
  const errors = [];
  const attempt = async (label, p, fallback = []) => {
    try {
      return await p;
    } catch (err) {
      errors.push(`${label}: ${err.message}`);
      return fallback;
    }
  };
  const [curDates, prevDates, queries, pages, devices, discover, googleNews] = await Promise.all([
    attempt('daily', q({ ...w.current, dimensions: ['date'], type: 'web', rowLimit: 100 })),
    attempt('previous period', q({ ...w.previous, dimensions: ['date'], type: 'web', rowLimit: 100 })),
    attempt('queries', q({ ...w.current, dimensions: ['query'], type: 'web', rowLimit: 25 })),
    attempt('pages', q({ ...w.current, dimensions: ['page'], type: 'web', rowLimit: 25 })),
    attempt('devices', q({ ...w.current, dimensions: ['device'], type: 'web', rowLimit: 5 })),
    attempt('Discover', q({ ...w.current, dimensions: ['date'], type: 'discover', rowLimit: 100 })),
    attempt('Google News', q({ ...w.current, dimensions: ['date'], type: 'googleNews', rowLimit: 100 })),
  ]);
  // A failure on the main daily query means the property is not reachable: say so plainly.
  const reachable = !errors.some((e) => e.startsWith('daily'));
  return {
    site,
    range: w.current,
    previousRange: w.previous,
    fetchedAt: now.toISOString(),
    reachable,
    web: shapeTotals(curDates, prevDates),
    discover: discover.length ? totalOf(discover) : null,
    googleNews: googleNews.length ? totalOf(googleNews) : null,
    queries: queries.map(shapeRow),
    pages: pages.map(shapeRow),
    devices: devices.map(shapeRow),
    errors,
  };
}
