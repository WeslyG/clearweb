import { readFileSync,existsSync,writeFileSync } from 'node:fs';
import { load,rulesForHost } from './lists.mjs';
import { chromeQueue } from './coverage.mjs';
import { chromeEvidence,manualEvidence } from './release.mjs';

// The local agent opens temporary tabs through the normal Chrome interface.
// This helper has no access to profiles, cookies or browser automation ports.
const args=process.argv.slice(2);
const focused=args[0]==='--target';
if (focused) args.shift();
const dir=focused ? 'reports/target' : 'reports/daily';
const report=JSON.parse(readFileSync(dir+'/latest.json','utf8'));
const {sites,rules}=load();
const queue=chromeQueue(sites,report.results);
const file=dir+'/chrome.json';
const run=report.completedAt||report.date;
const saved=existsSync(file) && JSON.parse(readFileSync(file,'utf8'));
const results=saved?.run===run ? saved.results : {};
const receipt=domain=>dir+'/by-site/'+domain+'.chrome.json';
let confirmation;
const manual=args[0]?.match(/^--verify-(orders|profile|inbox)$/)?.[1];
if (focused && (args[0]==='--verify' || manual)) {
  const [,domain,scroll,...visits]=args;
  const site=sites.find(s=>s.domain===domain);
  if (manual ? !site?.manualChecks?.includes(manual) : !queue.some(q=>q.domain===domain))
    throw Error('Expected a configured domain for this check');
  const proof=JSON.parse(readFileSync(dir+'/by-site/'+domain+'.json','utf8'));
  const css=rulesForHost(rules,domain).filter(r=>r.css || r.extended);
  const samples=visits.map(value=>{
    const [key,...counts]=value.split(':');
    const [visit,late,...extra]=key.split('+');
    if (extra.length || (late!==undefined && (!site.recheckHomeSeconds || !visit.endsWith('/1') ||
        late!==String(site.recheckHomeSeconds)))) throw Error('Invalid delayed check');
    const effects={};
    for (const pair of counts) {
      const match=/^(\d+)=([1-9]\d*)$/.exec(pair);
      const rule=match && css.find(r=>r.line===Number(match[1]));
      if (!rule || Object.hasOwn(effects,rule.id)) throw Error('Expected a distinct CSS line=count');
      effects[rule.id]=Number(match[2]);
    }
    return {visit,scroll,effects,...(late ? {late:Number(late)} : {})};
  });
  confirmation={key:proof.key,run:proof.completedAt,checkedAt:new Date().toISOString(),status:'ok',samples};
  if (manual) {
    if (!manualEvidence(site,rules,{...proof,[manual]:confirmation},manual)) throw Error('Check '+manual+' at both widths');
    writeFileSync(dir+'/by-site/'+domain+'.'+manual+'.json',JSON.stringify(confirmation,null,2));
    console.log(domain,manual,'checked separately');
    args.length=0;
  } else {
    if (!chromeEvidence(site,rules,{...proof,chrome:confirmation}))
      throw Error('Check the candidate, isolated verdict, pages, widths, both scroll directions and any delayed checks');
    args.splice(0,args.length,domain,'ok');
  }
}
if (args.length) {
  if (args.length%2) throw Error('Use domain and status pairs');
  for (let i=0;i<args.length;i+=2) {
    const domain=args[i], status=args[i+1];
    if (!queue.some(q=>q.domain===domain) || !['ok','review','regression','partial','unavailable'].includes(status))
      throw Error('Expected a queued public domain and a Chrome status');
    results[domain]=status;
    if (focused && (confirmation || existsSync(receipt(domain))))
      writeFileSync(receipt(domain),JSON.stringify(confirmation || {status},null,2));
  }
  writeFileSync(file,JSON.stringify({run,results},null,2));
}
for (const {domain,pages} of queue) {
  const site=sites.find(s=>s.domain===domain);
  const urls=pages.map(p=>p==='detail'?'detail via '+site.pages[site.follow.from]:site.pages[p-1]);
  console.log(domain,results[domain]||'pending',...urls);
}
