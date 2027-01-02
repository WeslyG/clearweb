import { chromium } from 'playwright';
import { appendFileSync,existsSync,mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { load,rulesForHost } from './lists.mjs';
import { ruleCounts } from './budget.mjs';
import { allowedNavigation,compare,nextPage,updateHistory,validDestination } from './probe.mjs';
import { closeE1Ad } from './e1.mjs';
import { changesSince,changeSummary,scrollWithRules,withScroll } from './daily.mjs';
import { collectSite,chromeQueue,deepScrollDistance,siteVerdict } from './coverage.mjs';
import { dailySizes,proofKey,linesWithoutEffect } from './release.mjs';

const {rules,sites,version}=load();
const names=process.argv.slice(2);
const daily=names[0]==='--daily';
if (daily) names.shift();
const focused=daily && names.length>0;
const sizes=daily ? dailySizes : dailySizes.slice(0,1);
const targets=sites.filter(s=>!names.length || names.includes(s.domain) || (names.includes('--priority') && s.priority));
if (!targets.length || names.some(k=>k!=='--priority'&&!sites.some(s=>s.domain===k))) throw Error('Use domains from sites.json or --priority');
const results=[];
let pendingBrowser, launchFailures=0;
async function getBrowser() {
  if (!pendingBrowser) {
    pendingBrowser=chromium.launch({channel:process.env.CLEARWEB_CHANNEL || undefined,timeout:20000})
      .then(browser=>{
        browser.once('disconnected',()=>{pendingBrowser=undefined});
        return browser;
      }).catch(error=>{
        if (++launchFailures<2) pendingBrowser=undefined;
        throw error;
      });
  }
  return pendingBrowser;
}
async function run(site,viewport,rows,signal) {
  const browser=await getBrowser();
  signal.throwIfAborted();
  const ctx=await browser.newContext({locale:'ru-RU',viewport,serviceWorkers:'block',acceptDownloads:false});
  const stop=()=>{void ctx.close().catch(()=>{})};
  signal.addEventListener('abort',stop,{once:true});
  try {
    signal.throwIfAborted();
    const page=await ctx.newPage();
    page.setDefaultTimeout(10000);
    ctx.on('page',p=>{if(p!==page)void p.close().catch(()=>{})});
    await ctx.route('**/*',async route=>{
      try {
        const req=route.request();
        if (req.isNavigationRequest() && !req.frame().parentFrame() && !allowedNavigation(site,req.url(),req.method()))
          await route.abort();
        else await route.continue();
      } catch { await route.abort().catch(()=>{}) }
    });
    let detail;
    for (let i=0;i<site.pages.length+Number(!!site.follow);i++) {
      signal.throwIfAborted();
      const url=site.pages[i]||detail;
      const key={site:site.domain,page:site.pages[i]?i+1:'detail',width:viewport.width};
      if (!url) { rows.push({...key,status:'no-detail'});continue }
      try {
        const res=await page.goto(url,{waitUntil:'domcontentloaded',timeout:23000});
        if (!res?.ok() || !validDestination(site,page.url())) {
          rows.push({...key,status:'unavailable',http:res?.status()});continue;
        }
        const e1=site.domain==='e1.ru';
        const wb=site.domain==='wildberries.ru';
        const ozon=site.domain==='ozon.ru';
        const distance=deepScrollDistance(site,key.page);
        const checkFeed=distance>0;
        const e1Article=e1 && key.page==='detail';
        const visitUrl=page.url();
        // Food can render a skeleton and a temporary footer before loading the carousel.
        const foodHome=i===0 && ['eda.yandex.ru','eda.yandex'].includes(site.domain);
        // Music remounts the player during startup. Observe the delayed guest dialog too.
        const music=site.domain==='music.yandex.ru';
        await page.waitForTimeout(foodHome ? 9500 : music ? 6000 : site.domain==='rutube.ru' ? 5000 : 2100);
        if (wb) {
          const ready=key.page==='detail' ? '.product-page [class*="productTitle--"]' : 'article.product-card a.j-card-link';
          await page.locator(ready).first().waitFor({state:'visible',timeout:6500});
        }
        if (ozon) {
          // A banner may link to a product before any actual tiles are available.
          const ready=key.page==='detail' ? '[data-widget="webPrice"]' : site.follow.link;
          await page.locator(ready).first().waitFor({state:'visible',timeout:6500});
        }
        const gazeta=site.domain==='gazeta.ru';
        if (gazeta) {
          await page.locator(site.guard).filter({visible:true}).first().waitFor({timeout:10000});
          // The first headlines can appear before the infinite scroll handler is ready.
          await page.waitForTimeout(1200);
        }
        const active=rulesForHost(rules,new URL(page.url()).hostname);
        const unlock=e1Article && active.find(r=>r.style?.startsWith('overflow-y:'));
        if (unlock) {
          // The lock and the overlay may appear in separate frames.
          try {
            await page.waitForFunction(sel=>document.querySelector(sel)!==null,
              unlock.selector,{timeout:1500});
          } catch (e) { if (e.name!=='TimeoutError') throw e }
        }
        if (!validDestination(site,page.url()) || (checkFeed && page.url()!==visitUrl)) { rows.push({...key,status:'unavailable'});continue }
        const a=await compare(page,site,active);
        if (a.status==='unavailable') { rows.push({...key,...a});continue }
        if (e1Article) {
          // A fallback click must never count as success for the subscription.
          const hidden=active.find(r=>!r.style && r.selector.includes('[data-creative="fullscreen"]'));
          if (a.unique[hidden?.id] && a.styleEffects[unlock?.id] && !a.locked) key.e1Ad='filtered';
          else {
            key.e1Ad=await closeE1Ad(page);
            if (key.e1Ad!=='absent' && a.status==='ok') a.status='review';
          }
        }
        if (site.follow?.from===i) detail=await nextPage(page,site);
        // RBC updates the URL in place as the next story enters the viewport.
        // Only accept that change while the original article is still mounted.
        const headline=site.domain==='rbc.ru' && key.page==='detail'
          ? await page.evaluateHandle(()=>document.querySelector('article h1')) : null;
        const sameFeed=async()=>headline
          ? new URL(page.url()).origin===new URL(visitUrl).origin &&
            await headline.evaluate(el=>!!el?.isConnected)
          : page.url()===visitUrl;
        // The decorative background behind OK's form is clipped, not a list.
        const dns=site.domain==='dns-shop.ru';
        const store=dns || wb || ozon;
        const documentOnly=checkFeed || site.domain==='ok.ru' || store || gazeta;
        // The product gallery consumes wheel input. Use the page gutter in both directions.
        const wheelX=store && key.page==='detail' ? Math.floor(viewport.width/30) : undefined;
        // Gazeta appends an article and its sidebar near the end of the initial document.
        let delta=gazeta ? await page.evaluate(()=>Math.max(1,document.documentElement.scrollHeight-innerHeight-100))
          : key.page==='detail' ? 1650 : wb ? 5000 : ozon ? 3000 : 1650;
        let scroll;
        if (daily || site.roundTrip || checkFeed || store) scroll=await scrollWithRules(page,active,delta,1100,documentOnly,wheelX);
        else {
          await page.mouse.wheel(0,1650);
          await page.waitForTimeout(1600);
        }
        if (gazeta && scroll!=='blocked') {
          const appended=page.locator('._s_added_article article.b_article').first();
          // Media loading during the first wheel event can move the end of the page.
          if (scroll==='moved' && !await appended.isVisible()) {
            const rest=await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight-scrollY);
            if (rest>2) {
              const retry=await scrollWithRules(page,active,rest,1100,true);
              if (retry==='moved') delta+=rest;
              if (retry==='blocked') scroll=retry;
            }
          }
          if (scroll!=='blocked') await appended.waitFor({timeout:12000});
          await page.waitForTimeout(1000);
        }
        // DNS initially serves an empty carousel. Only its populated state can prove a clean feed.
        if (dns && i===0) await page.locator('.homepage__stories .story-card').first().waitFor({state:'visible',timeout:5000});
        const b=validDestination(site,page.url())
          ? withScroll(await compare(page,site,rulesForHost(rules,new URL(page.url()).hostname)),scroll)
          : {status:'unavailable'};
        rows.push({...key,pos:'top',...a});
        let lower,backAtArticle;
        if (checkFeed && b.hits) {
          if (scroll==='moved' && await sameFeed()) {
            const deep=await scrollWithRules(page,active,distance,1800,true);
            if (await sameFeed()) {
              lower=withScroll(await compare(page,site,active),deep);
              b.returnScroll=await scrollWithRules(page,active,-16000,1100,true);
              // An inter-article banner may finish loading on the way back.
              if (headline && page.url()===visitUrl && await sameFeed())
                backAtArticle=await compare(page,site,active);
            }
          }
          if (b.returnScroll==='blocked') b.status='regression';
          if (b.returnScroll!=='moved' && b.status==='ok') b.status='review';
          if (page.url()!==visitUrl) b.status='unavailable';
        }
        if (site.roundTrip && !checkFeed && b.hits && scroll==='moved') {
          b.returnScroll=await scrollWithRules(page,active,-delta,800,documentOnly,wheelX);
          if (b.returnScroll==='blocked') b.status='regression';
          if (b.returnScroll!=='moved' && b.status==='ok') b.status='review';
          if (!validDestination(site,page.url())) b.status='unavailable';
        }
        rows.push({...key,pos:'scroll',...b});
        if (lower) rows.push({...key,pos:'deep',...lower});
        if (backAtArticle) rows.push({...key,pos:'back',...backAtArticle});
        if (i===0 && site.recheckHomeSeconds && b.status!=='unavailable') {
          let back;
          if (daily) back=await scrollWithRules(page,active,-1650,site.recheckHomeSeconds*1000);
          else {
            await page.mouse.wheel(0,-1650);
            await page.waitForTimeout(site.recheckHomeSeconds*1000);
          }
          const late=validDestination(site,page.url())
            ? await compare(page,site,rulesForHost(rules,new URL(page.url()).hostname))
            : {status:'unavailable'};
          rows.push({...key,pos:'late',...withScroll(late,back)});
        }
      } catch(e) {
        rows.push({...key,status:e?.name==='TimeoutError'?'timeout':'unavailable'});
      }
    }
  } finally {
    signal.removeEventListener('abort',stop);
    await ctx.close();
  }
}
const queue=targets.values();
if (focused) mkdirSync('reports/target/by-site',{recursive:true});
async function worker() {
  for (const site of queue) {
    const rows=await collectSite(site,sizes,run);
    results.push(...rows);
    if (focused) {
      const proof={key:proofKey(site,rules),completedAt:new Date().toISOString(),rows};
      writeFileSync('reports/target/by-site/'+site.domain+'.json',JSON.stringify(proof,null,2));
    }
    console.log(site.domain, rows.map(r=>r.status).join(' '));
  }
}
try {
  // Keep CI sequential and bound the number of simultaneous Chrome contexts.
  await Promise.all(Array.from({length:daily ? Math.min(3,targets.length) : 1},worker));
} finally {
  try { await (await pendingBrowser)?.close() }
  catch { console.warn('Browser unavailable. Check individual site results.') }
}
const order=new Map(targets.map((s,i)=>[s.domain,i]));
results.sort((a,b)=>order.get(a.site)-order.get(b.site));

const completedAt=new Date().toISOString();
const date=completedAt.slice(0,10);
const dir=daily ? (focused ? 'reports/target' : 'reports/daily') : 'reports';
mkdirSync(dir,{recursive:true});
const state=dir+'/history.json';
const chrome=chromeQueue(targets,results);
const verdicts=Object.fromEntries(targets.map(s=>[s.domain,siteVerdict(s,results,sizes)]));
const history=updateHistory(existsSync(state)?JSON.parse(readFileSync(state,'utf8')):{},results,rules,date);
const stale=rules.filter(r=>!r.manualCheck && targets.some(s=>!s.manual && r.domains.includes(s.domain)) && history[r.id]?.misses>=3).map(r=>r.line);
writeFileSync(state,JSON.stringify(history,null,2));
const latest=dir+'/latest.json';
const previous=daily && !focused && existsSync(latest) ? JSON.parse(readFileSync(latest,'utf8')) : null;
const changes=previous ? changesSince(previous.results,results) : [];
if (previous) writeFileSync(dir+'/previous.json',JSON.stringify(previous,null,2));
const noEffect=linesWithoutEffect(rules,results,verdicts);
const counts=ruleCounts({rules,sites});
writeFileSync(latest,JSON.stringify({date,completedAt,version,counts,results,stale,noEffect,changes,verdicts,chrome},null,2));
const summary=['# Clearweb '+date+' · '+version,'',
  'В подписке '+counts.total+' правил. Больше всего на '+counts.host+' — '+counts.max+'.',''];
if (daily && !focused) {
  summary.push('## Изменения в замерах по сайтам','',...changeSummary(previous,changes,verdicts),'');
  if (previous) summary.push('Изменившихся замеров с '+previous.date+' — '+changes.length+'. Подробности в latest.json.','');
}
if (chrome.length) {
  summary.push('## Повторить в Chrome','');
  for (const task of chrome) summary.push('- '+task.domain+' — '+task.pages.join(', '));
  summary.push('');
}
summary.push('## Итоги по доменам','');
for (const [domain,status] of Object.entries(verdicts)) summary.push('- '+domain+' — '+status);
if (results.some(row=>row.site==='music.yandex.ru' && rules.some(r=>r.scriptlet && row.hits?.[r.id])))
  summary.push('- Музыка — видна цель команды AdGuard. Публичная проверка не нажимала «Закрыть».');
for (const row of results.filter(r=>r.e1Ad && r.pos==='scroll'))
  summary.push('- Е1, статья '+row.width+' px — окно `'+row.e1Ad+'`, вниз `'+row.scroll+'`, обратно `'+(row.returnScroll||'—')+'`');
summary.push('');
summary.push('| Сайт | Страница | Ширина | Итог | Прокрутка | Сигналы до → после | Строки с совпадениями |','|---|---|---|---|---|---|---|');
for (const row of results) {
  const hits=rules.filter(r=>row.hits?.[r.id]).map(r=>r.line);
  summary.push('| '+row.site+' | '+row.page+' '+(row.pos||'')+' | '+(row.width||'—')+' | '+row.status+' | '+(row.scroll||'—')+' | '+(row.hits?row.signalsBefore+' → '+row.signalsAfter:'—')+' | '+(hits.join(', ')||'—')+' |');
}
summary.push('','Перепроверить строки с совпадениями без самостоятельного эффекта — '+(noEffect.join(', ')||'нет')+'.',
  'Перепроверить после трёх дней без совпадений — '+(stale.join(', ')||'нет')+'.',
  'review требует ручной оценки. manual означает, что проверка возможна только с входом и не запускалась.',
  'Недоступная страница не подтверждает отсутствие рекламы.');
writeFileSync(dir+'/latest.md',summary.join('\n')+'\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary.join('\n')+'\n');
// Daily jobs generate evidence. Only the release check gates changes to the subscription.
if (daily && Object.values(verdicts).some(status=>!['ok','manual'].includes(status)))
  console.warn('Some domains need review. See '+latest+' and run npm run ready before release.');
if (!daily && (stale.length || results.some(r=>['regression','review','error'].includes(r.status)) ||
    (targets.some(s=>!s.manual) && !results.some(r=>r.hits)))) process.exitCode=1;
