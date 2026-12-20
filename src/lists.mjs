import { RuleParser } from '@adguard/agtree';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const scope = (host, domain) => host === domain || host.endsWith('.' + domain);

export function publicUrl(url, site) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hash ||
      !scope(u.hostname, site.domain) ||
      [...u.searchParams.keys()].some(k => k !== 'text')) throw Error('Invalid public URL for ' + site.domain);
  return u;
}

export function load(text = readFileSync('filter.txt','utf8'), sites = JSON.parse(readFileSync('sites.json','utf8'))) {
  const domains = new Set();
  for (const site of sites) {
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(site.domain) || domains.has(site.domain) || !site.pages?.length)
      throw Error('Invalid or repeated site: ' + site.domain);
    domains.add(site.domain);
    for (const page of site.pages) publicUrl(page,site);
    if (site.follow) {
      const {from,link,prefix,pattern} = site.follow;
      if (!site.pages[from] || !link || !prefix?.startsWith('/')) throw Error('Invalid follow: ' + site.domain);
      if (pattern) new RegExp(pattern);
    }
  }
  const version = text.match(/^! Version: (\d+\.\d+\.\d+\.\d+)\s*$/m)?.[1];
  if (!version || !text.startsWith('! Title: Clearweb') || !/^! Expires: 1 day\s*$/m.test(text))
    throw Error('Subscription metadata missing');
  const rules = [], seen = new Set();
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('!')) continue;
    const item = RuleParser.parse(line);
    const domain = item.domains?.children?.[0]?.value;
    const selector = item.body?.selectorList?.value;
    const style = item.body?.declarationList?.value;
    const fail = msg => { throw Error('filter.txt:'+(i+1)+' '+msg) };
    if (!['ElementHidingRule','CssInjectionRule'].includes(item.type) || item.exception ||
        !domains.has(domain) || !selector || !line.startsWith(domain+item.separator.value) ||
        !['##','#$#'].includes(item.separator.value)) fail('Only domain-scoped cosmetic rules allowed');
    if (/[{}]|:remove\(|:has-text\(|:contains\(|url\s*\(/i.test(selector) ||
        /^(?:html|body|main|\*|#indexPageLayout)$/i.test(selector)) fail('Unsafe or non-native selector');
    if (item.type === 'CssInjectionRule' && !['grid-area: auto !important;',
        'overflow-y: auto !important; padding-right: 0 !important;'].includes(style))
      fail('Review new CSS declarations before enabling them');
    const key = domain + '\n' + selector;
    if (seen.has(key)) fail('Duplicate selector');
    seen.add(key);
    const id = createHash('sha256').update(line).digest('hex').slice(0,12);
    rules.push({domain,selector,style,id,line:i+1,css:selector+' { '+(style || 'display: none !important;')+' }'});
  }
  if (!rules.length) throw Error('Empty list');
  return {version,sites,rules};
}
