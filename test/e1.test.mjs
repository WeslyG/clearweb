import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {closeE1Ad} from '../src/e1.mjs';
import {changesSince,scrollWithRules} from '../src/daily.mjs';

const article='https://www.e1.ru/text/news/2026/01/01/100/';
let browser;
before(async()=>{browser=await chromium.launch({channel:process.env.CLEARWEB_CHANNEL||undefined})});
after(async()=>{await browser?.close()});

async function fixture(mode,verify,url=article) {
  const page=await browser.newPage();
  try {
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',
      body:'<style>body{min-height:4000px}</style><h1>Материал</h1><article>Текст</article>'}));
    await page.goto(url);
    await page.evaluate(mode=>{
      document.body.dataset.events='';
      if (mode==='absent') return;
      document.body.style.overflow='hidden';
      const host=document.createElement('div');
      host.style.cssText='position:fixed;inset:0';
      document.body.append(host);
      const shadow=host.attachShadow({mode:'closed'});
      shadow.innerHTML=`<div data-container="outer">
        <div data-fullscreen-element="root" style="height:100vh">
          <div data-fullscreen-element="close-timer">5</div>
          <div data-fullscreen-element="close" hidden><svg width="32" height="32"><path d="M0 0L32 32"/></svg></div>
          <span>Реклама</span>
          <div data-fullscreen-element="slot" style="height:50vh"><a data-asset-click>Объявление</a></div>
        </div></div>`;
      const close=shadow.querySelector('[data-fullscreen-element="close"]');
      const label=shadow.querySelector('span');
      if (mode==='late') {
        shadow.querySelector('[data-fullscreen-element="close-timer"]').remove();
        close.hidden=false;
      }
      if (mode==='loading') {
        label.hidden=true;
        setTimeout(()=>{label.hidden=false},350);
      }
      if (mode==='dialog') host.setAttribute('role','dialog');
      if (mode==='carousel' || mode==='links') {
        label.remove();
        const card=mode==='carousel' ? '<div data-ad-id="sample"><a data-asset-click>Промо</a></div>'
          : '<div><a data-asset-click>Ссылка</a></div>';
        shadow.querySelector('[data-fullscreen-element="slot"]').innerHTML=card.repeat(3);
      }
      if (mode==='unlabelled') label.textContent='Справка';
      if (mode==='duplicate') close.after(close.cloneNode(true));
      if (mode==='link') close.setAttribute('data-asset-click','');
      if (mode==='unknown') shadow.querySelector('[data-asset-click]').remove();
      shadow.addEventListener('click',e=>{
        const matched=e.target===close;
        document.body.dataset.events+=matched?'C':'X';
        if (!matched || mode==='ignored') return;
        host.remove();
        if (mode!=='locked') document.body.style.overflow='';
      });
    },mode);
    const outcome=await closeE1Ad(page);
    const events=await page.evaluate(()=>document.body.dataset.events);
    await verify(outcome,events,page);
  } finally { await page.close() }
}

test('E1 closes the exact control during countdown and restores both scroll directions',async()=>{
  await fixture('loading',async(result,events,p)=>{
    assert.equal(result,'closed-early');
    assert.equal(events,'C');
    assert.equal(await scrollWithRules(p,[],900,0),'moved');
    assert.equal(await scrollWithRules(p,[],-900,0),'moved');
    assert.equal(await p.evaluate(()=>scrollY),0);
    assert.equal(await p.locator('article').isVisible(),true);
  });
});
test('E1 can still close an ad after the timer',async()=>{
  await fixture('late',(result,events)=>assert.deepEqual([result,events],['closed','C']));
});
test('E1 recognizes a fullscreen carousel with individually marked ads',async()=>{
  await fixture('carousel',(result,events)=>assert.deepEqual([result,events],['closed-early','C']));
});
test('E1 never interacts with another origin, home or a page without the overlay',async()=>{
  for (const url of ['https://www.e1.ru/',article.replace('e1.ru','e1.ru.example'),article+'?private=1'])
    await fixture('ad',(result,events)=>assert.deepEqual([result,events],['skipped','']),url);
  await fixture('absent',(result,events)=>assert.deepEqual([result,events],['absent','']));
});
for (const mode of ['dialog','duplicate','unlabelled','link','links','unknown']) {
  test('E1 does not click on an ambiguous target: '+mode,async()=>{
    await fixture(mode,(result,events)=>assert.deepEqual([result,events],['unresolved','']));
  });
}
for (const mode of ['locked','ignored']) {
  test('E1 does not repeat an ineffective click: '+mode,async()=>{
    await fixture(mode,(result,events)=>assert.deepEqual([result,events],['unresolved','C']));
  });
}
test('Daily comparisons retain E1 dismissal and failed return scroll',()=>{
  const row={site:'e1.ru',page:'detail',width:1120,pos:'scroll',status:'review'};
  const [change]=changesSince([{...row,e1Ad:'closed-early',returnScroll:'moved'}],
    [{...row,e1Ad:'unresolved',returnScroll:'uncertain'}]);
  assert.deepEqual(change.changed,['returnScroll','e1Ad']);
});
test('Movement inside an overlay is not proof that the E1 article scrolls',async()=>{
  const p=await browser.newPage();
  try {
    await p.setContent('<body style="height:4000px;overflow:hidden"><div style="position:fixed;inset:0;overflow:auto"><div style="height:6000px"></div></div>');
    assert.equal(await scrollWithRules(p,[],700,0,true),'uncertain');
    assert.equal(await p.evaluate(()=>scrollY),0);
    assert.ok(await p.evaluate(()=>document.querySelector('div').scrollTop>0));
    assert.equal(await scrollWithRules(p,[],700,0),'moved');
  } finally {await p.close()}
});
