import { chromium } from 'playwright';
import { appendFileSync,existsSync,mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { load,rulesForHost } from './lists.mjs';
import { compare,nextPage,updateHistory,validDestination } from './probe.mjs';

const {rules,sites,version}=load();
const names=process.argv.slice(2);
const targets=sites.filter(s=>!names.length || names.includes(s.domain) || (names.includes('--priority') && s.priority));
if (!targets.length || names.some(k=>k!=='--priority'&&!sites.some(s=>s.domain===k))) throw Error('Use domains from sites.json or --priority');
const results=[];
const browser=targets.some(s=>!s.manual) && await chromium.launch({channel:process.env.CLEARWEB_CHANNEL || undefined});
async function run(site) {
  if (site.manual) {
    results.push({site:site.domain,page:'—',status:'manual'});
    return;
  }
  const ctx=await browser.newContext({locale:'ru-RU',viewport:{width:1500,height:1000},serviceWorkers:'block',acceptDownloads:false});
  try {
    const page=await ctx.newPage();
    page.setDefaultTimeout(10000);
    ctx.on('page',p=>{if(p!==page)void p.close().catch(()=>{})});
    await ctx.route('**/*',route=>{
      const req=route.request();
      if (req.isNavigationRequest() && !req.frame().parentFrame() && !validDestination(site,req.url())) return route.abort();
      return route.continue();
    });
    let detail;
    for (let i=0;i<site.pages.length+Number(!!site.follow);i++) {
      const url=site.pages[i]||detail;
      const key={site:site.domain,page:site.pages[i]?i+1:'detail'};
      if (!url) { results.push({...key,status:'no-detail'});continue }
      try {
        const res=await page.goto(url,{waitUntil:'domcontentloaded',timeout:23000});
        if (!res?.ok() || !validDestination(site,page.url())) {
          results.push({...key,status:'unavailable',http:res?.status()});continue;
        }
        // Sample the initial view and the lazy-loaded feed; do not click or sign in.
        await page.waitForTimeout(2100);
        const active=rulesForHost(rules,new URL(page.url()).hostname);
        const a=await compare(page,site,active);
        if (a.status==='unavailable') { results.push({...key,...a});continue }
        if (site.follow?.from===i) detail=await nextPage(page,site);
        await page.mouse.wheel(0,1650);
        await page.waitForTimeout(1600);
        const b=await compare(page,site,active);
        for (const [pos,x] of [['top',a],['scroll',b]]) results.push({...key,pos,...x});
        if (i===0 && site.recheckHomeSeconds && b.status!=='unavailable') {
          await page.mouse.wheel(0,-1650);
          await page.waitForTimeout(site.recheckHomeSeconds*1000);
          const late=validDestination(site,page.url())
            ? await compare(page,site,rulesForHost(rules,new URL(page.url()).hostname))
            : {status:'unavailable'};
          results.push({...key,pos:'late',...late});
        }
      } catch(e) {
        results.push({...key,status:e.name==='TimeoutError'?'timeout':'unavailable'});
      }
    }
  } finally { await ctx.close() }
}
try {
  for (const site of targets) {
    await run(site);
    console.log(site.domain, results.filter(r=>r.site===site.domain).map(r=>r.status).join(' '));
  }
} finally { if (browser) await browser.close() }

const date=new Date().toISOString().slice(0,10);
mkdirSync('reports',{recursive:true});
const state='reports/history.json';
const history=updateHistory(existsSync(state)?JSON.parse(readFileSync(state,'utf8')):{},results,rules,date);
const stale=rules.filter(r=>targets.some(s=>!s.manual && r.domains.includes(s.domain)) && history[r.id]?.misses>=3).map(r=>r.line);
writeFileSync(state,JSON.stringify(history,null,2));
writeFileSync('reports/latest.json',JSON.stringify({date,version,results,stale},null,2));
const summary=['# Clearweb '+date+' · '+version,'','| Сайт | Страница | Итог | Сигналы до → после | Строки с совпадениями |','|---|---|---|---|---|'];
for (const row of results) {
  const hits=rules.filter(r=>row.hits?.[r.id]).map(r=>r.line);
  summary.push('| '+row.site+' | '+row.page+' '+(row.pos||'')+' | '+row.status+' | '+(row.hits?row.signalsBefore+' → '+row.signalsAfter:'—')+' | '+(hits.join(', ')||'—')+' |');
}
summary.push('','Перепроверить после трёх дней без совпадений — '+(stale.join(', ')||'нет')+'.',
  'review требует ручной оценки. manual означает, что проверка возможна только с входом и не запускалась.',
  'Недоступная страница не подтверждает отсутствие рекламы.');
writeFileSync('reports/latest.md',summary.join('\n')+'\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary.join('\n')+'\n');
if (stale.length || results.some(r=>['regression','review'].includes(r.status)) ||
    (targets.some(s=>!s.manual) && !results.some(r=>r.hits))) process.exitCode=1;
