import {createHash} from 'node:crypto';
import {closeMusicOffer,rulesForHost} from './lists.mjs';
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
  if (!Array.isArray(proof?.rows) ||
      proof.rows.some(r=>r.site!==site.domain || (r.status!=='ok' && !needsChrome(r)))) return;
  // An extension can trigger a different creative. Its check is additional,
  // so it cannot replace a missing isolated page on a dual-browser site.
  if (site.requireChrome) {
    if (siteVerdict(site,proof.rows,dailySizes)!=='ok') return;
  } else if (!proof.rows.some(needsChrome)) return;
  return checkVisits(site,rules,proof,now);
}

// A signed-in check supplies evidence only for its own CSS, never for a missed
// public page. Store no private routes, IDs or account details.
const privateViews={orders:['list','order'],profile:['menu','dropdown'],inbox:['inbox']};
export function manualEvidence(site,rules,proof,check,now=Date.now()) {
  if (!site.manualChecks?.includes(check) || !Object.hasOwn(privateViews,check)) return;
  if (check==='inbox' && (!site.manual || !['app.mail.ru','e.mail.ru'].includes(site.domain) ||
      proof.rows?.length!==1 || proof.rows[0]?.site!==site.domain || proof.rows[0].status!=='manual')) return;
  return checkVisits(site,rules,proof,now,check);
}

function checkVisits(site,rules,proof,now,manualCheck) {
  const c=proof?.[manualCheck || 'chrome'];
  if (!c || (site.manual && manualCheck!=='inbox') || c.status!=='ok' || c.run!==proof.completedAt ||
      c.key!==proof.key || proof.key!==proofKey(site,rules) ||
      !Number.isFinite(Date.parse(c.run)) || now-Date.parse(c.run)>4*3600000 ||
      !Number.isFinite(Date.parse(c.checkedAt)) || Date.parse(c.checkedAt)>now ||
      Date.parse(c.checkedAt)<Date.parse(c.run) || !Array.isArray(c.samples)) return;
  const pages=manualCheck ? privateViews[manualCheck] : pageIds(site);
  const pending=new Set(dailySizes.flatMap(({width})=>pages.map(page=>width+'/'+page)));
  const css=rulesForHost(rules,site.domain).filter(r=>(r.css || r.extended) && !r.scriptlet && r.manualCheck===manualCheck);
  const observed=new Set();
  for (const sample of c.samples) {
    if (!sample || !pending.delete(sample.visit) || sample.scroll!=='both' ||
        (site.recheckHomeSeconds && sample.visit.endsWith('/1') && sample.late!==site.recheckHomeSeconds) ||
        !sample.effects || typeof sample.effects!=='object') return;
    for (const [id,count] of Object.entries(sample.effects)) {
      const rule=css.find(r=>r.id===id);
      if (!rule || !Number.isSafeInteger(count) || count<1) return;
      if (rule.manualView && !sample.visit.endsWith('/'+rule.manualView)) return;
      if (manualCheck==='orders' && rule.selector.includes('[data-auto="order-item"] >')!==sample.visit.endsWith('/order')) return;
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

// The public audit leaves dialogs open. A separate opt-in guest test can
// resolve only this exact offer, never a different ad or a layout failure.
function verifiedOffer(site,rule,proof,now) {
  const test=proof.offer;
  if (!test || test.key!==proof.key || test.run!==proof.completedAt || test.rule!==rule.id ||
      !Number.isFinite(Date.parse(test.checkedAt)) || Date.parse(test.checkedAt)<Date.parse(test.run) ||
      Date.parse(test.checkedAt)>now || !Array.isArray(test.samples)) return false;
  const pending=new Set(dailySizes.flatMap(({width})=>pageIds(site).map(page=>width+'/'+page)));
  for (const s of test.samples) {
    if (!s || !pending.delete(s.width+'/'+s.page) || !Number.isInteger(s.closeMs) ||
        s.closeMs<0 || s.closeMs>=10000 || !(s.scroll==='moved' || (s.page===1 && s.scroll==='edge'))) return false;
  }
  if (pending.size) return false;
  const index=site.signals.findIndex(s=>s.includes('PaywallModal_root__'));
  const resolved=proof.rows.map(r=>{
    if (r.status!=='review' || r.hits?.[rule.id]!==1 || r.remaining!==1 || r.signalsAfter!==1 ||
        r.unresolved?.site?.[index]!==1 || r.covered || r.overflow || r.lostControls ||
        r.lostInteraction || r.blockedAfter || r.locked) return r;
    return {...r,status:'ok'};
  });
  return siteVerdict(site,resolved,dailySizes)==='ok';
}

export function assessRelease(base,candidate,proofs,now=Date.now()) {
  const added=candidate.rules.filter(r=>!base.rules.some(b=>b.id===r.id));
  const removed=base.rules.filter(r=>!candidate.rules.some(b=>b.id===r.id));
  const affected=new Set([...added,...removed].flatMap(r=>r.domains));
  const ready=[],hold=[],chrome=new Map(),manual=new Map(),checkedHosts={};
  for (const domain of affected) {
    const site=candidate.sites.find(s=>s.domain===domain);
    const proof=proofs.get(domain);
    const age=now-Date.parse(proof?.completedAt);
    if (!site || !Array.isArray(proof?.rows) || !Number.isFinite(age) || age<0 || age>4*3600000 ||
        proof.key!==proofKey(site,candidate.rules)) {
      hold.push(domain);
      continue;
    }
    if (site.manual) {
      const checked=manualEvidence(site,candidate.rules,proof,'inbox',now);
      const changes=[...added,...removed].filter(r=>r.domains.includes(domain));
      if (!checked || changes.some(r=>r.manualCheck!=='inbox')) { hold.push(domain); continue }
      manual.set(domain,checked);
      (checkedHosts.inbox??=[]).push(domain);
      ready.push(domain);
      continue;
    }
    const offer=domain==='music.yandex.ru' && candidate.rules.find(r=>r.scriptlet && r.selector===closeMusicOffer);
    const verified=offer && verifiedOffer(site,offer,proof,now);
    if (offer && added.includes(offer) && !verified) { hold.push(domain); continue }
    if (verified) checkedHosts.viaMusicOffer=[domain];
    const verdict=verified ? 'ok' : siteVerdict(site,proof.rows,dailySizes);
    if (site.requireChrome || verdict!=='ok') {
      const checked=(site.requireChrome || verdict==='incomplete') && chromeEvidence(site,candidate.rules,proof,now);
      if (!checked) { hold.push(domain); continue }
      chrome.set(domain,checked);
    }
    const check=[...added,...removed].find(r=>r.manualCheck && r.domains.includes(domain))?.manualCheck;
    if (check) {
      const checked=manualEvidence(site,candidate.rules,proof,check,now);
      if (!checked) { hold.push(domain); continue }
      manual.set(domain,checked);
      (checkedHosts[check]??=[]).push(domain);
    }
    ready.push(domain);
  }
  const unproven=added.filter(r=>{
    if (r.manualCheck) return !r.domains.every(d=>manual.get(d)?.has(r.id));
    return !r.domains.some(d=>ready.includes(d) && (chrome.get(d)?.has(r.id) ||
      proofs.get(d).rows.some(row=>row.site===d && evidence(r,row)>0)));
  }).map(r=>r.line);
  return {ready,hold,unproven,...(chrome.size ? {viaChrome:[...chrome.keys()]} : {}),...checkedHosts};
}
