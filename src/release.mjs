import {createHash} from 'node:crypto';
import {rulesForHost} from './lists.mjs';
import {needsChrome,pageIds,siteVerdict} from './coverage.mjs';

export const dailySizes=[{width:1500,height:1000},{width:1120,height:810}];

// Keep a successful check reusable when a different site's edit is dropped.
export function proofKey(site,rules) {
  const ids=rulesForHost(rules,site.domain).map(r=>r.id).sort();
  return createHash('sha256').update(JSON.stringify([site,ids,dailySizes])).digest('hex');
}

// A Chrome visit alone says nothing about an unpublished change. Require a separate
// confirmation of the candidate on every page and width, bound to the isolated run.
export function chromeEvidence(site,rules,proof,now=Date.now()) {
  if (!Array.isArray(proof?.rows) || !proof.rows.some(needsChrome) ||
      proof.rows.some(r=>r.site!==site.domain || (r.status!=='ok' && !needsChrome(r)))) return;
  return checkVisits(site,rules,proof,now);
}

// A signed-in check supplies evidence only for its own CSS, never for a missed
// public page. Store no private routes, order IDs or account details.
export function orderEvidence(site,rules,proof,now=Date.now()) {
  if (!site.manualChecks?.includes('orders')) return;
  return checkVisits(site,rules,proof,now,'orders');
}

function checkVisits(site,rules,proof,now,manualCheck) {
  const c=manualCheck ? proof?.orders : proof?.chrome;
  if (!c || site.manual || c.status!=='ok' || c.run!==proof.completedAt ||
      c.key!==proof.key || proof.key!==proofKey(site,rules) ||
      !Number.isFinite(Date.parse(c.run)) || now-Date.parse(c.run)>4*3600000 ||
      !Number.isFinite(Date.parse(c.checkedAt)) || Date.parse(c.checkedAt)>now ||
      Date.parse(c.checkedAt)<Date.parse(c.run) || !Array.isArray(c.samples)) return;
  const pages=manualCheck ? ['list','order'] : pageIds(site);
  const pending=new Set(dailySizes.flatMap(({width})=>pages.map(page=>width+'/'+page)));
  const css=rulesForHost(rules,site.domain).filter(r=>r.css && !r.scriptlet && r.manualCheck===manualCheck);
  const observed=new Set();
  for (const sample of c.samples) {
    if (!sample || !pending.delete(sample.visit) || sample.scroll!=='both' ||
        (site.recheckHomeSeconds && sample.visit.endsWith('/1') && sample.late!==site.recheckHomeSeconds) ||
        !sample.effects || typeof sample.effects!=='object') return;
    for (const [id,count] of Object.entries(sample.effects)) {
      const rule=css.find(r=>r.id===id);
      if (!rule || !Number.isSafeInteger(count) || count<1) return;
      if (manualCheck && rule.selector.includes('[data-auto="order-item"] >')!==sample.visit.endsWith('/order')) return;
      observed.add(id);
    }
  }
  if (!pending.size) return observed;
}

const evidence=(rule,row)=>rule.style ? row.styleEffects?.[rule.id] :
  rule.scriptlet ? row.hits?.[rule.id] : row.unique?.[rule.id];

// Existing rules can be seasonal or depend on the viewport. Flag candidates
// for review only when all their domains were sampled successfully.
export function linesWithoutEffect(rules,rows,verdicts) {
  return rules.filter(rule=>{
    if (rule.scriptlet || rule.manualCheck || !rule.domains.every(d=>verdicts[d]==='ok')) return false;
    const own=rows.filter(row=>rule.domains.includes(row.site));
    return own.some(row=>row.hits?.[rule.id]>0) && own.every(row=>evidence(rule,row)===0);
  }).map(rule=>rule.line);
}

export function assessRelease(base,candidate,proofs,now=Date.now()) {
  const added=candidate.rules.filter(r=>!base.rules.some(b=>b.id===r.id));
  const removed=base.rules.filter(r=>!candidate.rules.some(b=>b.id===r.id));
  const affected=new Set([...added,...removed].flatMap(r=>r.domains));
  const ready=[],hold=[],chrome=new Map(),orders=new Map();
  for (const domain of affected) {
    const site=candidate.sites.find(s=>s.domain===domain);
    const proof=proofs.get(domain);
    const age=now-Date.parse(proof?.completedAt);
    if (!site || site.manual || !Array.isArray(proof?.rows) || !Number.isFinite(age) || age<0 || age>4*3600000 ||
        proof.key!==proofKey(site,candidate.rules)) {
      hold.push(domain);
      continue;
    }
    const verdict=siteVerdict(site,proof.rows,dailySizes);
    if (verdict!=='ok') {
      const checked=verdict==='incomplete' && chromeEvidence(site,candidate.rules,proof,now);
      if (!checked) { hold.push(domain); continue }
      chrome.set(domain,checked);
    }
    if ([...added,...removed].some(r=>r.manualCheck==='orders' && r.domains.includes(domain))) {
      const checked=orderEvidence(site,candidate.rules,proof,now);
      if (!checked) { hold.push(domain); continue }
      orders.set(domain,checked);
    }
    ready.push(domain);
  }
  const unproven=added.filter(r=>{
    if (r.manualCheck) return !r.domains.every(d=>orders.get(d)?.has(r.id));
    return !r.domains.some(d=>ready.includes(d) && (chrome.get(d)?.has(r.id) ||
      proofs.get(d).rows.some(row=>row.site===d && evidence(r,row)>0)));
  }).map(r=>r.line);
  return {ready,hold,unproven,...(chrome.size ? {viaChrome:[...chrome.keys()]} : {}),
    ...(orders.size ? {orders:[...orders.keys()]} : {})};
}
