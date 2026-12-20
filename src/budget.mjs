import { rulesForHost } from './lists.mjs';

// Clearweb maintenance limits. These are not browser network-rule quotas.
export const limits=Object.freeze({total:64,perHost:16,length:800,has:3,commas:8});

export function checkBudget({rules,sites},selectors=rules.map(r=>r.selector)) {
  if (rules.length>limits.total) throw Error('Clearweb rule budget exceeded: '+rules.length);
  const seen=new Map();
  for (const [i,r] of rules.entries()) {
    const selector=selectors[i];
    if (selector.length>limits.length || (selector.match(/:has\(/gi)||[]).length>limits.has ||
        (selector.match(/,/g)||[]).length>limits.commas)
      throw Error('Simplify selector at filter.txt:'+r.line);
    const key=JSON.stringify([selector,r.style,r.scriptlet]);
    if (seen.has(key)) throw Error('Merge identical rules at lines '+seen.get(key)+' and '+r.line);
    seen.set(key,r.line);
  }
  const counts=sites.map(({domain})=>[domain,rulesForHost(rules,domain).length]);
  const [host,max]=counts.sort((a,b)=>b[1]-a[1])[0];
  if (max>limits.perHost) throw Error('Clearweb host budget exceeded: '+host+' ('+max+')');
  return {total:rules.length,max,host};
}
