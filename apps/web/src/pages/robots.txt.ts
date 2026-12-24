import type { APIRoute } from 'astro';
import { siteInfo } from '../lib/data';

export const GET: APIRoute = () => {
  const { env, site } = siteInfo();
  const rules =
    env === 'staging'
      ? ['User-agent: *', 'Disallow: /']
      : ['User-agent: *', 'Allow: /', `Sitemap: ${new URL('/sitemap.xml', site).href}`];
  return new Response(`${rules.join('\n')}\n`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
