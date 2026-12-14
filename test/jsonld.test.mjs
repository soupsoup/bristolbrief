import { test } from 'node:test';
import assert from 'node:assert/strict';
import { organizationNode, websiteNode, newsArticleNode, modifiedDate, graph, serializeJsonLd } from '../scripts/lib/jsonld.mjs';
import { applyEditorial, applyOp } from '../scripts/lib/editorial.mjs';
import { pageSignals, readiness } from '../scripts/lib/aeo.mjs';

const site = 'https://bristolbrief.com/';
const org = organizationNode({ site, name: 'The Bristol Brief', tagline: 'Local news for Bristol County, Massachusetts', description: 'Local headlines.', email: 'tips@example.com' });

test('the publisher is a NewsMediaOrganization with a stable id, a square logo, area served and contact', () => {
  assert.equal(org['@type'], 'NewsMediaOrganization');
  assert.equal(org['@id'], 'https://bristolbrief.com/#organization');
  assert.deepEqual(org.logo, { '@type': 'ImageObject', url: 'https://bristolbrief.com/logo-512.png', width: 512, height: 512 });
  assert.equal(org.areaServed.name, 'Bristol County, Massachusetts');
  assert.equal(org.contactPoint.email, 'tips@example.com');
  assert.equal('sameAs' in org, false, 'no social profiles are claimed');
  assert.equal('foundingDate' in org, false, 'nothing is guessed');
});

test('the WebSite points at the publisher', () => {
  const w = websiteNode({ site, name: 'The Bristol Brief', description: 'x' });
  assert.equal(w['@id'], 'https://bristolbrief.com/#website');
  assert.deepEqual(w.publisher, { '@id': 'https://bristolbrief.com/#organization' });
});

test('a story the site wrote has the site as author and publisher, absolute URLs and places', () => {
  const a = newsArticleNode({
    site, siteName: 'The Bristol Brief', path: '/stories/x/', headline: 'Headline', description: 'Dek', image: '/uploads/a.jpg',
    datePublished: '2026-09-27T18:16:00.000Z', sourceName: 'The Bristol Brief', sections: ['News'], towns: ['Taunton', 'Raynham'],
  });
  assert.equal(a['@type'], 'NewsArticle');
  assert.equal(a.url, 'https://bristolbrief.com/stories/x/');
  assert.deepEqual(a.image, ['https://bristolbrief.com/uploads/a.jpg']);
  assert.deepEqual(a.author, { '@id': 'https://bristolbrief.com/#organization' });
  assert.deepEqual(a.publisher, { '@id': 'https://bristolbrief.com/#organization' });
  assert.deepEqual(a.contentLocation.map((p) => p.name), ['Taunton, Massachusetts', 'Raynham, Massachusetts']);
  assert.equal(a.datePublished, '2026-09-27T18:16:00.000Z');
  assert.equal(a.dateModified, '2026-09-27T18:16:00.000Z', 'never edited and no save time: modified equals published');
  assert.equal(newsArticleNode({ site, siteName: 'x', path: '/s/', headline: 'H', datePublished: '2026-09-27T18:16:00.000Z', updatedAt: '2026-10-01T12:00:00Z' }).dateModified, '2026-10-01T12:00:00.000Z');
  assert.equal(a.isAccessibleForFree, true);
});

test('a story credited to another outlet names it as the author; a missing image falls back to the social card; long headlines are cut at 110', () => {
  const a = newsArticleNode({ site, siteName: 'The Bristol Brief', path: '/stories/y/', headline: 'word '.repeat(40), datePublished: '2026-01-01T00:00:00Z', sourceName: 'WPRI 12' });
  assert.deepEqual(a.author, { '@type': 'Organization', name: 'WPRI 12' });
  assert.deepEqual(a.image, ['https://bristolbrief.com/social-card.png']);
  assert.ok(a.headline.length <= 110);
  assert.equal('articleSection' in a, false);
  assert.equal('contentLocation' in a, false);
});

test('serializeJsonLd cannot close its script tag, and graph drops empty nodes', () => {
  const text = serializeJsonLd(graph(org, null, [{ '@type': 'NewsArticle', headline: '</script><script>alert(1)</script>' }]));
  assert.ok(!text.includes('</script>'));
  assert.ok(!text.includes('<'));
  const parsed = JSON.parse(text);
  assert.equal(parsed['@graph'].length, 2);
  assert.equal(parsed['@graph'][1].headline, '</script><script>alert(1)</script>');
  assert.equal(parsed['@context'], 'https://schema.org');
});

test('the readiness check recognizes the markup this produces', () => {
  const html = (nodes) => `<html><head><link rel="canonical" href="x"><script type="application/ld+json">${serializeJsonLd(graph(...nodes))}</script></head><body><h1>x</h1></body></html>`;
  const a = newsArticleNode({ site, siteName: 'The Bristol Brief', path: '/stories/x/', headline: 'H', datePublished: '2026-01-01T00:00:00Z' });
  const home = html([org, websiteNode({ site, name: 'x', description: 'y' })]);
  assert.deepEqual(pageSignals(home).jsonLdTypes.sort(), ['NewsMediaOrganization', 'WebSite']);
  const checks = readiness({ robots: 'User-agent: *\n', sitemapOk: true, llmsOk: false, homeHtml: home, storyHtml: html([org, a]) });
  assert.equal(checks.find((c) => c.id === 'jsonld').status, 'ok');
  assert.equal(checks.find((c) => c.id === 'article').status, 'ok');
  assert.equal(readiness({ homeHtml: home, storyHtml: home }).find((c) => c.id === 'article').status, 'fail');
});

test('modifiedDate is the last edit, else the first save, and never before the published date', () => {
  const pub = '2026-11-04T20:56:00.000Z';
  assert.equal(modifiedDate(pub, '2026-11-05T10:00:00Z', '2026-11-04T21:00:00Z'), '2026-11-05T10:00:00.000Z');
  assert.equal(modifiedDate(pub, undefined, '2026-11-04T21:00:00Z'), '2026-11-04T21:00:00.000Z');
  assert.equal(modifiedDate(pub, undefined, undefined), pub);
  assert.equal(modifiedDate(pub, '2026-11-01T00:00:00Z', undefined), pub, 'a save before the editor-set date does not go backwards');
  assert.equal(modifiedDate(pub, 'garbage', 'also garbage'), pub);
  assert.equal(modifiedDate('not a date', '2026-11-05T10:00:00Z'), undefined);
});

test('editing a story in the admin stamps updatedAt, and it reaches the story item', () => {
  const t1 = new Date('2026-11-04T21:00:00Z');
  const t2 = new Date('2026-11-06T09:30:00Z');
  let doc = applyOp({}, { type: 'addManual', story: { title: 'A story', sections: ['news'], date: '2026-11-04T20:56:00.000Z' } }, { now: t1 });
  const id = doc.manual[0].id;
  assert.equal(applyEditorial([], doc, { now: t1 }).find((i) => i.id === id).updatedAt, undefined);
  doc = applyOp(doc, { type: 'update', id, fields: { summary: 'Corrected summary' } }, { now: t2 });
  const item = applyEditorial([], doc, { now: t2 }).find((i) => i.id === id);
  assert.equal(item.updatedAt, t2.toISOString());
  assert.equal(item.createdAt, t1.toISOString());
  assert.equal(newsArticleNode({ site, siteName: 'The Bristol Brief', path: '/stories/a/', headline: item.title, datePublished: item.date, updatedAt: item.updatedAt, createdAt: item.createdAt }).dateModified, t2.toISOString());
});
