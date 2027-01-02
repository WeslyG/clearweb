// Opt-in live integration test. Never run this from the public audit or npm test.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {scriptlets} from '@adguard/scriptlets';
import {load,rulesForHost,closeMusicOffer} from './lists.mjs';
import {dailySizes,proofKey} from './release.mjs';
import {compare} from './probe.mjs';
import {scrollWithRules} from './daily.mjs';

const {sites,rules}=load();
const site=sites.find(s=>s.domain==='music.yandex.ru');
const active=rulesForHost(rules,site.domain);
const offer=active.find(r=>r.scriptlet && r.selector===closeMusicOffer);
const path='reports/target/by-site/music.yandex.ru';
const proof=JSON.parse(readFileSync(path+'.json','utf8'));
assert.equal(proof.key,proofKey(site,rules),'Repeat npm run daily -- music.yandex.ru');
assert.deepEqual(site.pages,['https://music.yandex.ru/','https://music.yandex.ru/landing/main']);
// A failed retry must not leave a successful receipt for the same audit.
writeFileSync(path+'.offer.json','null');
const samples=[];
const browser=await chromium.launch({channel:process.env.CLEARWEB_CHANNEL || undefined});
try {
  for (const viewport of dailySizes) for (const [i,url] of site.pages.entries()) {
    const p=await browser.newPage({viewport,locale:'ru-RU',serviceWorkers:'block',acceptDownloads:false});
    try {
      await p.route('**/*',route=>{
        const req=route.request();
        const redirect=req.isNavigationRequest() && req.frame()===p.mainFrame() && req.url()!==url;
        return redirect || req.resourceType()==='media' ? route.abort() : route.continue();
      });
      const res=await p.goto(url,{waitUntil:'domcontentloaded',timeout:23000});
      assert.ok(res?.ok() && p.url()===url);
      // Record only the exact target and elapsed time. Block any unexpected clicks.
      const clicks=await p.evaluateHandle(selector=>{
        const times=[];
        const start=performance.now();
        document.addEventListener('click',event=>{
          const elapsed=Math.floor(performance.now()-start);
          if (!event.target.matches(selector) || times.length || elapsed>=10000) {
            event.preventDefault();
            event.stopImmediatePropagation();
            times.push(-1);
          } else times.push(elapsed);
        },true);
        return times;
      },offer.selector);
      await p.evaluate(scriptlets.invoke(offer.scriptlet));
      await p.waitForTimeout(10500);
      const ctrl=i ? 'PlayerBarDesktopWithBackgroundProgressBar_root__' : 'VibePlayerBar_root__';
      const player='[class*="'+ctrl+'"] button[aria-label="Воспроизведение"]';
      const check=async()=>{
        const result=await compare(p,site,active);
        assert.equal(result.status,'ok');
        const tag=await p.addStyleTag({content:active.map(r=>r.css||'').join('\n')});
        try {
          for (const selector of ['a[href="/search"]',player]) {
            assert.ok(await p.locator(selector).evaluate(el=>{
              const r=el.getBoundingClientRect();
              return el.tabIndex>=0 && !el.closest('[aria-hidden="true"],[inert],:disabled,[aria-disabled="true"]') &&
                el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
            }),'Search or player is inaccessible');
          }
        } finally { await tag.evaluate(el=>el.remove()) }
      };
      await check();
      // The wave is a fixed player. The catalogue uses a nested vertical list.
      const scroll=await scrollWithRules(p,active,1350,1100,i===0);
      assert.ok(scroll==='moved' || (i===0 && scroll==='edge'));
      await check();
      if (scroll==='moved') {
        assert.equal(await scrollWithRules(p,active,-1350,1100,i===0),'moved');
        await check();
      }
      const times=await clicks.jsonValue();
      assert.ok(times.length===1 && times[0]>=0 && times[0]<10000,'Expected one timely close');
      assert.equal(p.url(),url);
      const sample={width:viewport.width,page:i+1,closeMs:times[0],scroll};
      samples.push(sample);
      console.log(sample);
    } finally { await p.close() }
  }
} finally { await browser.close() }
writeFileSync(path+'.offer.json',JSON.stringify({key:proof.key,run:proof.completedAt,
  checkedAt:new Date().toISOString(),rule:offer.id,samples},null,2));
