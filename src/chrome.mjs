import { readFileSync,existsSync,writeFileSync } from 'node:fs';
import { load } from './lists.mjs';
import { chromeQueue } from './coverage.mjs';

// The local agent opens temporary tabs through the normal Chrome interface.
// This helper has no access to profiles, cookies or browser automation ports.
const args=process.argv.slice(2);
const focused=args[0]==='--target';
if (focused) args.shift();
const dir=focused ? 'reports/target' : 'reports/daily';
const report=JSON.parse(readFileSync(dir+'/latest.json','utf8'));
const {sites}=load();
const queue=chromeQueue(sites,report.results);
const file=dir+'/chrome.json';
const run=report.completedAt||report.date;
const saved=existsSync(file) && JSON.parse(readFileSync(file,'utf8'));
const results=saved?.run===run ? saved.results : {};
if (args.length) {
  if (args.length%2) throw Error('Use domain and status pairs');
  for (let i=0;i<args.length;i+=2) {
    const domain=args[i], status=args[i+1];
    if (!queue.some(q=>q.domain===domain) || !['ok','review','regression','partial','unavailable'].includes(status))
      throw Error('Expected a queued public domain and a Chrome status');
    results[domain]=status;
  }
  writeFileSync(file,JSON.stringify({run,results},null,2));
}
for (const {domain,pages} of queue) {
  const site=sites.find(s=>s.domain===domain);
  const urls=pages.map(p=>p==='detail'?'detail via '+site.pages[site.follow.from]:site.pages[p-1]);
  console.log(domain,results[domain]||'pending',...urls);
}
