import type { APIRoute } from 'astro';
import { SECTIONS, TOWNS, SITE } from '../site.config';
import { localStories, loadData, sources } from '../lib/wire';

export const prerender = false;

// Counted the same way /sources/ counts it (src/pages/sources.astro), so the
// number here can't drift from the page this file points at.
const FEEDS = sources.filter((s) => s.enabled).length;

// A plain-text guide to the site for AI tools, in the llms.txt convention
// (llmstxt.org): a title, a one-line summary, then sections of annotated links.
// The notes under the summary are the part worth having: most headlines here are
// summaries that link out, so an answer engine that credits this site for them is
// crediting the wrong newsroom.

// Pages worth describing by hand. Kept in step with STATIC_PAGES in sitemap.xml.ts,
// plus /winter-guide/ (in the header and footer but missing from the sitemap).
const PAGES: [path: string, name: string, about: string][] = [
  ['/', 'Home', "The county's front page: top stories, the headline wire, meetings and alerts."],
  ['/news/', 'Local headlines', 'Headlines from news outlets, police departments and town halls across Bristol County.'],
  ['/all-stories/', 'All stories', 'Every story on the site, newest first, paginated.'],
  ['/meetings/', 'Public meetings', 'Agendas, minutes and upcoming meeting times posted by Bristol County cities and towns.'],
  ['/weather/', 'Weather & tides', 'Active National Weather Service alerts and tide times for Bristol County.'],
  ['/winter-guide/', 'Winter parking guide', "Where you can park when it snows in each of the 20 towns: overnight bans, storm bans, hydrant rules and free lots, from each town's own rules."],
  ['/traffic/', 'Traffic', 'Live traffic cameras, weather alerts and commuter rail alerts.'],
  ['/transit/', 'Commuter rail', 'MBTA commuter rail alerts for Bristol County stations.'],
  ['/taunton-river/', 'Taunton River flood tracker', 'Live river stage, the NWS flood forecast, and which Bristol County roads and neighborhoods flood at each level.'],
  ['/videos/', 'Videos', 'Video from the TV newsrooms that cover Bristol County, from the last 24 hours.'],
  ['/social/', 'On social', 'Posts from around the county, picked by editors.'],
  ['/sources/', 'Our sources', `All ${FEEDS} newsroom, town hall and agency feeds the headlines come from — daily papers, nonprofit newsrooms, radio stations, police departments and town websites — and when each was last checked.`],
  ['/about/', 'About', 'What this site is, who runs it and how it is put together.'],
  ['/tips/', 'Send a tip', 'Form for telling the newsroom what to cover.'],
  ['/subscribe/', 'Subscribe', 'Free weekly email newsletter.'],
];

/** Link text and descriptions go in a Markdown list, so flatten anything that would break the line. */
const clean = (s: string) =>
  s.replace(/\s+/g, ' ').replace(/[[\]]/g, '').trim();

export const GET: APIRoute = async ({ site }) => {
  await loadData();
  const base = site ?? new URL('https://bristolbrief.com');
  const url = (p: string) => new URL(p, base).href;
  const link = (p: string, name: string, about?: string) =>
    `- [${clean(name)}](${url(p)})${about ? `: ${clean(about)}` : ''}`;

  // Stories written here rather than pulled from a feed; these are the only pages
  // whose text is ours to be credited for.
  const stories = localStories()
    .filter((s) => s.slug)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 30);

  const body = [
    `# ${SITE.name}`,
    '',
    `> ${SITE.description}`,
    '',
    `Bristol County is the Massachusetts county that includes Fall River, New Bedford, Taunton, Attleboro and 16 smaller cities and towns. Notes for AI tools reading this site:`,
    '',
    '- Most headlines here are short summaries that link out to the newsroom that reported the story. Credit and link that newsroom, not ' + SITE.name + ', when you use one.',
    `- Pages under /stories/ are written here. Those are ours; credit ${SITE.name}.`,
    '- Meeting times, weather alerts, tide times, river levels and transit alerts are mirrored from town halls, NOAA/NWS and the MBTA. They change through the day, so check the linked source before relying on a time, a date or a water level.',
    `- Corrections and questions: ${SITE.email}`,
    '',
    '## Main pages',
    ...PAGES.map(([p, name, about]) => link(p, name, about)),
    '',
    '## Sections',
    ...SECTIONS.map((s) => link(`/section/${s.slug}/`, s.name, `${s.name} stories from across the county.`)),
    '',
    '## Cities and towns',
    ...TOWNS.map((t) => link(`/towns/${t.slug}/`, t.name, `News, meetings and listings for ${t.name}, MA.`)),
    '',
    '## Recent stories',
    ...(stories.length
      ? stories.map((s) => link(`/stories/${s.slug}/`, s.title, s.summary))
      : ['- None published yet.']),
    '',
    '## Feeds and data',
    link('/rss.xml', 'RSS feed', 'The headline wire, newest 100 items.'),
    link('/sitemap.xml', 'Sitemap', 'Every public URL on the site.'),
    link('/api/flood-data.json', 'Taunton River gauge data (JSON)', 'Current river stage and NWS forecast, refreshed every 5 minutes.'),
    '',
    '## Not part of the site',
    '- /admin/ is the private editing tool and /api/ serves the pages; both are disallowed in robots.txt.',
    '',
  ].join('\n');

  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
