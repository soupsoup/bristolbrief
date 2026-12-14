// schema.org JSON-LD for search engines and answer engines: the publisher (NewsMediaOrganization),
// the site (WebSite) and, on story pages the site hosts itself, a NewsArticle. Facts only: nothing
// here is guessed (no founding date, no social profiles, no bylines the site does not have).

const abs = (base, path) => new URL(path, base).toString();
const origin = (site) => new URL(site).origin;

/** Escape `<` so a headline can never close the script tag it is printed in. */
export const serializeJsonLd = (value) =>
  JSON.stringify(value)
    .replace(/</g, String.raw`\u003c`)
    .replace(new RegExp(String.fromCharCode(0x2028), 'g'), String.raw`\u2028`)
    .replace(new RegExp(String.fromCharCode(0x2029), 'g'), String.raw`\u2029`);

/** The publisher. `id` values are stable so every page points at the same entity. */
export function organizationNode({ site, name, tagline, description, email, logoPath = '/logo-512.png', areaServed = 'Bristol County, Massachusetts' }) {
  const o = origin(site);
  return {
    '@type': 'NewsMediaOrganization',
    '@id': `${o}/#organization`,
    name,
    url: `${o}/`,
    description,
    slogan: tagline,
    logo: { '@type': 'ImageObject', url: abs(o, logoPath), width: 512, height: 512 },
    areaServed: { '@type': 'AdministrativeArea', name: areaServed },
    contactPoint: { '@type': 'ContactPoint', contactType: 'editorial', email },
    email,
  };
}

export function websiteNode({ site, name, description }) {
  const o = origin(site);
  return { '@type': 'WebSite', '@id': `${o}/#website`, url: `${o}/`, name, description, inLanguage: 'en-US', publisher: { '@id': `${o}/#organization` } };
}

/** The later of datePublished and the last known save (an edit, else the first save), as an ISO string. */
export function modifiedDate(datePublished, updatedAt, createdAt) {
  const saved = updatedAt || createdAt;
  const pub = Date.parse(datePublished);
  const sv = Date.parse(saved);
  if (Number.isNaN(pub)) return undefined;
  if (Number.isNaN(sv) || sv < pub) return datePublished;
  return new Date(sv).toISOString();
}

const clip = (s = '', n) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`);

/**
 * A story the site publishes itself. `towns` are display names. The author is the site unless the
 * story credits another outlet (then an Organization by that name). dateModified is the last admin
 * edit, else when the story was first saved, and never earlier than datePublished (the editor-set date
 * can be later than either).
 */
export function newsArticleNode({ site, siteName, path, headline, description, image, datePublished, updatedAt, createdAt, sourceName, sections = [], towns = [] }) {
  const o = origin(site);
  const url = abs(o, path);
  const ownByline = !sourceName || sourceName === siteName;
  const node = {
    '@type': 'NewsArticle',
    '@id': `${url}#article`,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    url,
    headline: clip(headline, 110),
    description: description ? clip(description, 300) : undefined,
    image: [abs(o, image || '/social-card.png')],
    datePublished,
    dateModified: modifiedDate(datePublished, updatedAt, createdAt),
    author: ownByline ? { '@id': `${o}/#organization` } : { '@type': 'Organization', name: sourceName },
    publisher: { '@id': `${o}/#organization` },
    isPartOf: { '@id': `${o}/#website` },
    inLanguage: 'en-US',
    isAccessibleForFree: true,
    articleSection: sections.length ? sections : undefined,
    contentLocation: towns.length ? towns.map((t) => ({ '@type': 'Place', name: `${t}, Massachusetts` })) : undefined,
  };
  for (const k of Object.keys(node)) if (node[k] === undefined) delete node[k];
  return node;
}

/** One @graph document from nodes, ready for serializeJsonLd. */
export const graph = (...nodes) => ({ '@context': 'https://schema.org', '@graph': nodes.flat().filter(Boolean) });
