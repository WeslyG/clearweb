import { RuleParser } from '@adguard/agtree';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const scope = (host, domain) => host === domain || host.endsWith('.' + domain);
export const rulesForHost = (rules, host) => rules.filter(r => r.domains.some(d => scope(host,d)));

// Exact allowlist. Extending a selector or adding a second click requires code review.
const closeMusicAd = '[data-floating-ui-portal] [role="dialog"][aria-modal="true"][class*="CommunicationModal_root__"]:has([class*="CommunicationModal_disclaimer__"]) button[aria-label="Закрыть"][class*="CommunicationModal_closeButton__"]';
const musicRule = `music.yandex.ru#%#//scriptlet('trusted-click-element', '${closeMusicAd}', 'clickType:native', '', '', '60')`;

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
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(site.domain) || domains.has(site.domain) ||
        ('manual' in site && typeof site.manual!=='boolean') ||
        (site.manual ? ('pages' in site || 'follow' in site || 'redirects' in site) :
          !Array.isArray(site.pages) || !site.pages.length))
      throw Error('Invalid or repeated site: ' + site.domain);
    domains.add(site.domain);
    for (const page of site.pages || []) publicUrl(page,site);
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
    if (/^!\s*(?:#|redirect\s*:)/i.test(line)) throw Error('filter.txt:'+(i+1)+' No directives or redirects');
    if (!line || line.startsWith('!')) continue;
    const item = RuleParser.parse(line);
    const targets = item.domains?.children?.map(d=>d.value) || [];
    const trusted = item.type === 'ScriptletInjectionRule' && line === musicRule;
    const selector = trusted ? closeMusicAd : item.body?.selectorList?.value;
    const style = item.body?.declarationList?.value;
    const fail = msg => { throw Error('filter.txt:'+(i+1)+' '+msg) };
    if (!targets.length || targets.some(d=>!domains.has(d)) || item.exception ||
        !line.startsWith(targets.join(',')+item.separator.value) || !selector ||
        (!trusted && (!['ElementHidingRule','CssInjectionRule'].includes(item.type) ||
          !['##','#$#'].includes(item.separator.value)))) fail('Unapproved rule or domain');
    if (/[{}]|:remove\(|:has-text\(|:contains\(|url\s*\(/i.test(selector) ||
        /^(?:html|body|main|\*|#indexPageLayout)$/i.test(selector)) fail('Unsafe or non-native selector');
    if (item.type === 'CssInjectionRule' && !['grid-area: auto !important;',
        'overflow-y: auto !important; padding-right: 0 !important;'].includes(style))
      fail('Review new CSS declarations before enabling them');
    for (const domain of targets) {
      const key = domain + '\n' + selector;
      if (seen.has(key)) fail('Duplicate selector');
      seen.add(key);
    }
    const id = createHash('sha256').update(line).digest('hex').slice(0,12);
    const rule = {domains:targets,selector,style,id,line:i+1};
    if (trusted) {
      const [name,...args]=item.body.children[0].children.map(p=>p.value.slice(1,-1));
      rule.scriptlet={name,args};
    } else rule.css=selector+' { '+(style || 'display: none !important;')+' }';
    rules.push(rule);
  }
  if (!rules.length) throw Error('Empty list');
  return {version,sites,rules};
}
