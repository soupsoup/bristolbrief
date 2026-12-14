import sourcesData from '../data/sources.json';
import videoChannelsData from '../data/video-channels.json';
import editorialData from '../data/editorial.json';
import { getData, loadData as loadLiveData } from './data-source';
import { applyEditorial, featuredItems } from '../../scripts/lib/editorial.mjs';
import { wireWindow } from '../../scripts/lib/parse.mjs';
import { storyTracker } from '../../scripts/lib/dedupe.mjs';
import { sortByPosted } from '../../scripts/lib/social.mjs';
import { recentVideos, featuredVideo as pickFeaturedVideo } from '../../scripts/lib/videos.mjs';
import { isPublishedAt, timeAgo } from './time.mjs';

export { timeAgo };

export interface WireItem {
  id: string;
  title: string;
  link: string;
  summary: string;
  date: string;
  source: string;
  sourceName: string;
  category: 'news' | 'government' | 'public-safety' | 'meetings' | 'sports';
  /** Boston pro team (Sports only); see TEAMS in site.config. */
  team?: string;
  section: string;
  towns: string[];
  /** Names Bristol County but no specific town. Shown in the wire, not on town pages. */
  countywide?: boolean;
  /** The feed gave no publication date; `date` is when the item was first seen. */
  undated?: boolean;
  /** All sections the item appears in; `section` is the first. Editors can add more. */
  sections: string[];
  /** Photo added in the admin (path under /uploads/). */
  image?: string;
  imageAlt?: string;
  /** Editor's pick: 0 lead, 1 second, 2 third, 3+ top of the rail. */
  featuredRank?: number;
  featuredSlot?: 'lead' | 'second' | 'third' | 'rail';
  /** Story added by hand in the admin rather than pulled from a feed. */
  manual?: boolean;
  /** Manual stories: when first saved and last edited in the admin. */
  createdAt?: string;
  updatedAt?: string;
  /** Manual stories: URL slug and body, when the story has its own page here. */
  slug?: string;
  body?: string;
  external?: boolean;
  /** Admin views only. */
  hidden?: boolean;
  edited?: boolean;
  originalTitle?: string;
}

export interface Alert {
  id: string;
  event: string;
  headline: string;
  severity: string;
  areas: string;
  effective: string;
  expires: string | null;
  description: string;
  instruction: string;
  link: string;
}

export interface Source {
  id: string;
  name: string;
  url: string;
  homepage?: string;
  category: string;
  via?: string;
  note?: string;
  enabled: boolean;
}

export interface SourceStatus {
  id: string;
  ok: boolean;
  entries?: number;
  kept?: number;
  newest?: string | null;
  error?: string;
  checkedAt: string;
}

const aggregatedSources = new Set(
  ((sourcesData.sources ?? []) as { id: string; via?: string }[]).filter((s) => s.via === 'google-news').map((s) => s.id),
);
const ageDays = (iso: string) => (Date.now() - new Date(iso).valueOf()) / 864e5;

/** Every stored feed item, up to six months back (the admin shows these). */
export let allWireItems: Omit<WireItem, 'sections'>[] = [];
export let wireUpdated: string | null = null;

/** Feed items within their public window (45 days for direct feeds, 14 for Google News). */
export let rawWireItems: Omit<WireItem, 'sections'>[] = [];

/** Feed items plus manual stories, with editors' changes applied and hidden items removed. */
export let wireItems: WireItem[] = [];

/** Every story kept (six months of direct feeds, 14 days of Google News), newest first. No meeting agendas. */
export const allStories = () =>
  (applyEditorial(allWireItems, editorialData) as WireItem[]).filter(
    (i) => i.category !== 'meetings' && isLocal(i) && isPublishedAt(i.date),
  );
export const sources = (sourcesData.sources ?? []) as Source[];
export let sourceStatus: SourceStatus[] = [];

/** Alerts that haven't expired yet at build time. */
export function activeAlerts(now = new Date()): Alert[] {
  const alerts = (getData('alerts').alerts ?? []) as Alert[];
  const seen = new Set<string>();
  return alerts
    .filter((a) => !a.expires || new Date(a.expires) > now)
    .filter((a) => (seen.has(a.event) ? false : (seen.add(a.event), true)));
}

/** Property listings live only in the Listings section (and a small box on town pages). */
export const isListing = (i: { sections: string[] }) => i.sections.includes('listings');
/** Pro team coverage (Patriots, Red Sox...) shows only in Sports, not the local news lists. */
export const isTeamStory = (i: { team?: string }) => Boolean(i.team);
const isLocal = (i: { sections: string[]; team?: string }) => !isListing(i) && !isTeamStory(i);
export const teamItems = (team: string) => wireItems.filter((i) => i.team === team);
export const listingItems = () => wireItems.filter(isListing);
export const listingsForTown = (town: string) => listingItems().filter((i) => i.towns.includes(town));

export const newsItems = () => wireItems.filter((i) => i.category !== 'meetings' && isLocal(i));
export const meetingItems = () => wireItems.filter((i) => i.category === 'meetings');
export const itemsForTown = (town: string) => wireItems.filter((i) => i.towns.includes(town) && !isListing(i));
export const itemsForSection = (section: string) =>
  wireItems.filter(
    (i) =>
      i.category !== 'meetings' &&
      i.sections.includes(section) &&
      (section === 'listings' || !isListing(i)) &&
      (section === 'sports' || !isTeamStory(i)),
  );
/** Stories an editor featured, in priority order (first is the lead). */
export const featuredStories = () => featuredItems(wireItems) as WireItem[];
/** Manual stories that have their own page on this site. */
export const localStories = () => wireItems.filter((i) => i.manual && !i.external);


export interface TransitAlert {
  id: string;
  header: string;
  effect: string;
  severity: number;
  lifecycle: string;
  start: string;
  end: string | null;
  routes: string[];
  stations: string[];
  towns: string[];
  url: string | null;
}

export interface TideStation {
  id: string;
  name: string;
  towns: string[];
  predictions: { time: string; local: string; height: number; type: 'high' | 'low' }[];
  observed: { time: string; height: number } | null;
}

export interface Meeting {
  id: string;
  title: string;
  body: string;
  start: string;
  location: string;
  town: string;
  link: string;
  hasAgenda: boolean;
}

export let transitUpdated: string | null = null;
export let transitStopParents: Record<string, string> = {};
export const transitAlerts = (now = new Date()) =>
  ((getData('transit').alerts ?? []) as TransitAlert[]).filter((a) => !a.end || new Date(a.end) > now);

export let tideStations: TideStation[] = [];
export let tidesUpdated: string | null = null;

/** Upcoming tides from `now`, for one station. */
export const nextTides = (station: TideStation, count = 4, now = new Date()) =>
  station.predictions.filter((p) => new Date(p.time) > now).slice(0, count);

export const upcomingMeetings = (now = new Date()) => {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return ((getData('calendar').meetings ?? []) as Meeting[]).filter((m) => new Date(m.start) >= start);
};

const ET = 'America/New_York';
export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' });
export const fmtDay = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { timeZone: ET, weekday: 'short', month: 'short', day: 'numeric' });

export const todayLine = () =>
  new Date().toLocaleDateString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

/** Stories from newsrooms and police/prosecutors (not town-hall notices or agendas). */
export const storyItems = () =>
  wireItems.filter((i) => (i.category === 'news' || i.category === 'public-safety') && isLocal(i));

/**
 * Pick `n` top stories for the front page: recent items with a real summary,
 * at most one per source so a single outlet can't fill the top of the page, and
 * never two outlets' versions of the same story.
 */
export function pickTopStories(items: WireItem[], n: number, now = new Date(), exclude: WireItem[] = []) {
  const published = items.filter((i) => isPublishedAt(i.date, now));
  const recent = published.filter((i) => now.valueOf() - new Date(i.date).valueOf() < 3 * 864e5);
  // A real summary, not a fragment like "are in full swing."
  const pool = (recent.length >= n ? recent : published).filter((i) => i.summary.length >= 80);
  const picked: WireItem[] = [];
  const skip = new Set(exclude.map((i) => i.id));
  const sources = new Set<string>(exclude.map((i) => i.source));
  // Another outlet's version of a story already placed does not take a second slot.
  const told = storyTracker(exclude);
  for (const item of pool) {
    if (skip.has(item.id) || sources.has(item.source) || told.has(item)) continue;
    picked.push(item);
    told.add(item);
    sources.add(item.source);
    if (picked.length === n) break;
  }
  return picked;
}


export interface SocialPost {
  id: string;
  platform: 'x' | 'bluesky' | 'mastodon' | 'link';
  url: string;
  text: string;
  authorName?: string;
  handle?: string;
  postedLabel?: string;
  uri?: string;
  cid?: string;
  towns?: string[];
  image?: string;
  imageAlt?: string;
  postedAt?: string;
  addedAt: string;
}

/** Social posts editors approved, newest first by when each was posted on its own platform. */
export const socialPosts = () => sortByPosted(((editorialData as { social?: SocialPost[] }).social ?? []) as SocialPost[]) as SocialPost[];
export const socialForTown = (town: string) => socialPosts().filter((p) => p.towns?.includes(town));


export interface PoliceEntry {
  id: string;
  dept: string;
  town: string;
  /** Local wall-clock time, YYYY-MM-DDTHH:MM, as the department printed it. */
  date: string;
  street: string;
  offenses?: string[];
  /** Charges for a call that ended in an arrest (Attleboro). */
  charges?: string[];
  type?: string;
  action?: string;
  domestic?: boolean;
  pdf?: string;
}

export interface PoliceDept {
  id: string;
  name: string;
  town: string;
  index: string;
  kind: 'arrests' | 'calls';
  coveredThrough: string | null;
  entries: PoliceEntry[];
}

/**
 * Police log entries per department, newest first, for the `days` of log
 * ending at the department's latest entry. Departments post on their own
 * schedules (New Bedford daily, a few days late; Taunton every few months),
 * so the window runs back from each one's newest entry, not from today.
 */
export function policeLogs(days = 30): PoliceDept[] {
  const police = getData('police-log');
  const all = (police.entries ?? []) as PoliceEntry[];
  const depts = (police.departments ?? {}) as Record<string, Omit<PoliceDept, 'id' | 'entries'>>;
  return Object.entries(depts).map(([id, d]) => {
    const mine = all.filter((e) => e.dept === id);
    const latest = mine[0]?.date;
    const from = latest ? new Date(new Date(latest.slice(0, 10) + 'T00:00Z').valueOf() - (days - 1) * 864e5).toISOString().slice(0, 10) : '';
    return { id, ...d, entries: mine.filter((e) => e.date >= from) };
  });
}

// Police log times carry no zone; format them as printed.
export const fmtLogDay = (d: string) =>
  new Date(d.slice(0, 10) + 'T12:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
export const fmtLogTime = (d: string) => {
  const [h, m] = d.slice(11, 16).split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a.m.' : 'p.m.'}`;
};


export interface Game {
  id: string;
  date: string;
  tbd?: boolean;
  home: boolean;
  opponent: string;
  status: 'final' | 'live' | 'scheduled' | 'postponed';
  us?: number;
  them?: number;
  result?: 'W' | 'L' | 'T' | 'OTL';
  note?: string;
}
export interface TeamSchedule {
  league: string;
  past: Game[];
  next: Game[];
}
/** Results and upcoming games for teams with a schedule feed (Red Sox, Bruins). */
export const teamSchedule = (team: string) =>
  ((getData('schedules').teams ?? {}) as Record<string, TeamSchedule>)[team] ?? null;

export interface Video {
  id: string;
  title: string;
  link: string;
  published: string;
  channel: string;
  channelName: string;
  thumbnail: string;
  towns: string[];
  local?: boolean;
  countywide?: boolean;
  weather?: boolean;
  short?: boolean;
}
export interface VideoChannel {
  id: string;
  name: string;
  handle: string;
  channelId: string;
  scope: 'region' | 'boston';
  enabled: boolean;
}

export const videoChannels = ((videoChannelsData as { channels?: VideoChannel[] }).channels ?? []).filter((c) => c.enabled);
export let videosUpdated: string | null = null;
let storedVideos: Video[] = [];

/** Videos from the last day, newest first. */
export const videosLastDay = (now = new Date()) => recentVideos(storedVideos, { now, hours: 24 });
/** Bristol County videos from earlier in the week (older than a day), newest first. */
export const videosEarlierThisWeek = (now = new Date(), max = 24) =>
  storedVideos.filter((v) => v.local && !recentVideos([v], { now, hours: 24 }).length).slice(0, max);

/** The video featured on the home page: the newest Bristol County video, else the newest of any kind. */
export const featuredVideo = (now = new Date()) => pickFeaturedVideo(storedVideos, { now }) as Video | undefined;

/**
 * Rebuild everything derived from the live data files. Pages are rendered on
 * demand, so this runs again whenever loadData() pulls newer files.
 */
function rebuild() {
  const wire = getData('wire');
  wireUpdated = wire.updated ?? null;
  allWireItems = (wire.items ?? []) as Omit<WireItem, 'sections'>[];
  rawWireItems = allWireItems.filter((i) => ageDays(i.date) <= wireWindow(i, aggregatedSources).show);
  wireItems = (applyEditorial(rawWireItems, editorialData) as WireItem[]).filter((i) => isPublishedAt(i.date));
  sourceStatus = (getData('feed-status').sources ?? []) as SourceStatus[];
  const transit = getData('transit');
  transitUpdated = transit.updated ?? null;
  transitStopParents = (transit.stopParents ?? {}) as Record<string, string>;
  const tides = getData('tides');
  tideStations = (tides.stations ?? []) as TideStation[];
  tidesUpdated = tides.updated ?? null;
  const videos = getData('videos');
  videosUpdated = videos.updated ?? null;
  storedVideos = ((videos.videos ?? []) as Video[]).filter((v) => isPublishedAt(v.published));
}

rebuild();

/** Pull the latest data from the data branch (at most once a minute) and rebuild what depends on it. */
export async function loadData() {
  if (await loadLiveData()) rebuild();
}
