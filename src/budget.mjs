import { rulesForHost } from './lists.mjs';

// Rule counts are informational. Only selector complexity is limited.
export const limits=Object.freeze({length:800,has:3,commas:8});

export function checkBudget({rules,sites},selectors=rules.map(r=>r.selector)) {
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
  return ruleCounts({rules,sites});
}

export function ruleCounts({rules,sites}) {
  const counts={total:rules.length,max:0,host:null};
  for (const {domain} of sites) {
    const count=rulesForHost(rules,domain).length;
    if (count>counts.max) Object.assign(counts,{max:count,host:domain});
  }
  return counts;
}
