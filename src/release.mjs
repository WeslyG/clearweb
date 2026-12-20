import {createHash} from 'node:crypto';
import {rulesForHost} from './lists.mjs';
import {siteVerdict} from './coverage.mjs';

export const dailySizes=[{width:1500,height:1000},{width:1120,height:810}];

// Keep a successful check reusable when a different site's edit is dropped.
export function proofKey(site,rules) {
  const ids=rulesForHost(rules,site.domain).map(r=>r.id).sort();
  return createHash('sha256').update(JSON.stringify([site,ids,dailySizes])).digest('hex');
}

export function assessRelease(base,candidate,proofs,now=Date.now()) {
  const added=candidate.rules.filter(r=>!base.rules.some(b=>b.id===r.id));
  const removed=base.rules.filter(r=>!candidate.rules.some(b=>b.id===r.id));
  const affected=new Set([...added,...removed].flatMap(r=>r.domains));
  const ready=[],hold=[];
  for (const domain of affected) {
    const site=candidate.sites.find(s=>s.domain===domain);
    const proof=proofs.get(domain);
    const age=now-Date.parse(proof?.completedAt);
    if (!site || site.manual || !Array.isArray(proof?.rows) || !Number.isFinite(age) || age<0 || age>4*3600000 ||
        proof.key!==proofKey(site,candidate.rules) ||
        siteVerdict(site,proof.rows,dailySizes)!=='ok') {
      hold.push(domain);
      continue;
    }
    ready.push(domain);
  }
  // A hiding rule needs at least one visible target not covered by another rule.
  const unproven=added.filter(r=>{
    const field=r.style || r.scriptlet ? 'hits' : 'unique';
    return !r.domains.some(d=>ready.includes(d) &&
      proofs.get(d).rows.some(row=>row.site===d && row[field]?.[r.id]>0));
  }).map(r=>r.line);
  return {ready,hold,unproven};
}
