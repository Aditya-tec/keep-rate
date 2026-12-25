import { reachablePairs } from '@keeprate/protocol';
import type { APIRoute } from 'astro';
import { siteInfo } from '../lib/data';
import { staticSkills } from '../lib/skill-href';

const PAGES = [
  '/',
  '/try/',
  '/r/',
  '/leaderboard/',
  '/leaderboard/stars/',
  '/leaderboard/gap/',
  '/badges/',
  '/s/',
  '/methodology/',
  '/privacy/',
  '/security/',
  '/faq/',
  '/data/',
];

export const GET: APIRoute = () => {
  const { site } = siteInfo();
  const paths = [
    ...PAGES,
    ...reachablePairs().map(({ key, band }) => `/c/${key}/${band}/`),
    ...staticSkills().map((skill) => `/s/${skill.slug}/`),
  ];
  // Slugs and pair names contain only [a-z0-9._/-], so nothing needs XML escaping.
  const urls = paths.map((path) => `<url><loc>${new URL(path, site).href}</loc></url>`).join('\n');
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { 'Content-Type': 'application/xml; charset=utf-8' } },
  );
};
