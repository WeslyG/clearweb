import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { load,scope,publicUrl } from '../src/lists.mjs';
import { compare,nextPage,updateHistory } from '../src/probe.mjs';

const {rules,sites}=load();
let browser;
before(async()=>{ browser=await chromium.launch({channel:process.env.CLEARWEB_CHANNEL||undefined}) });
after(async()=>{ await browser?.close() });
async function fixture(domain,html,check) {
  const page=await browser.newPage();
  try {
    await page.route('**/*',route=>route.abort());
    await page.setContent('<style>iframe{width:300px;height:100px}body{min-height:1800px}</style><input id="header-search"><h1>Каталог</h1><p>'+ 'Товар '.repeat(30)+'</p>'+html);
    const site=sites.find(s=>s.domain===domain);
    const active=rules.filter(r=>r.domain===domain);
    const result=await compare(page,site,active);
    await page.addStyleTag({content:active.map(r=>r.css).join('\n')});
    await check(page,result,site);
  } finally { await page.close() }
}
test('metadata, domain boundaries and scope',()=>{
  assert.equal(scope('notauto.ru','auto.ru'),false);
  assert.equal(scope('www.drom.ru','drom.ru'),true);
  for (const url of ['http://auto.ru/','https://auto.ru.evil.com/','https://auto.ru/?token=x','https://user@auto.ru/'])
    assert.throws(()=>publicUrl(url,{domain:'auto.ru'}));
  const raw=readFileSync('filter.txt','utf8');
  for (const extra of ['##div','auto.ru##main','auto.ru##.ListingCars__aiChatBanner','auto.ru#%#alert(1)','||auto.ru^'])
    assert.throws(()=>load(raw+'\n'+extra));
});
test('Market: preserve products, close holes, unlock scroll and keep search',async()=>{
  const cards=Array.from({length:24},(_,i)=>'<div style="grid-row:'+(1+Math.floor(i/6))+';grid-column:'+(1+i%6)+'">'+
    ([8,17,21].includes(i)?'<div data-zone-name="recomMadv"><button>Реклама</button></div>':'<button id="wishlist-toggle-'+i+'">Товар</button>')+'</div>').join('');
  await fixture('market.yandex.ru','<style>body{overflow:hidden}</style><div data-zone-name="fomoPopup"><button data-zone-name="confirmButton">Забрать</button></div><div data-apiary-widget-name="@monetize/HeroShowcase">Слайд</div><ul><li><a href="/kolesoprizov">Игра</a></li><li><a href="/my/cart">Корзина</a></li></ul><div data-auto="SerpGrid" style="display:grid;grid-template-columns:repeat(6,100px)">'+cards+'</div>',async(p,r)=>{
    assert.equal(r.status,'ok');assert.equal(r.lostControls,0);assert.equal(r.locked,false);
    assert.equal(await p.locator('[id^=wishlist-toggle-]:visible').count(),21);
    assert.equal(await p.locator('li:visible').count(),1);
    assert.equal(await p.locator('[data-auto=SerpGrid]>div:visible').evaluateAll(es=>es.every((e,i)=>e.offsetLeft-es[0].offsetLeft===i%6*100)),true);
    assert.ok(Object.values(r.hits).every(x=>x>0));
  });
});
test('Market: other dialogs stay locked',async()=>{
  await fixture('market.yandex.ru','<style>body{overflow:hidden}</style><div data-zone-name="fomoPopup">Значок</div><button data-zone-name="confirmButton">Адрес</button>',async p=>{
    assert.equal(await p.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
    assert.equal(await p.getByText('Адрес').isVisible(),true);
  });
});
const fixtures={
 'auto.ru':['<div class="ListingCars__aiChatBanner">ИИ</div><div class="CreditPromoBanner-abc"><a href="/promo/loan-giveaway/">Розыгрыш</a></div>','<div class="CreditPromoBanner-other keep">Калькулятор</div>'],
 'drom.ru':['<div><iframe src="https://cdn.flavii.ru/banners/a"></iframe></div>','<div class="keep"><iframe src="https://cdn.flavii.ru/banners/b"></iframe><button>Контакты</button></div>'],
 'avito.ru':['<div data-marker="main-page-hero/slot"><a data-marker="main-page-hero/promo">Акция</a></div><div data-marker="promo-widget"><div data-marker="search-widget/vertical-promo-autoteka-rec">Акция</div></div>','<div class="keep" data-marker="promo-widget">Карточка</div>'],
 'pikabu.ru':['<div class="promocodes-menu">Купон</div>','<article class="story keep">Пост</article>'],
 'ozon.ru':['<div data-widget="seasonWidget">Зима</div>','<div class="keep" data-widget="paginator">Каталог</div>'],
 'mvideo.ru':['<mvid-main-banner>Промо</mvid-main-banner>','<div class="keep">Выбор товара</div>'],
 'ya.ru':['<a class="post-product-clickout" href="/?erid=a">Реклама</a>','<a class="post-product-clickout keep" href="/card">Товар</a>']
};
for (const [domain,[ad,good]] of Object.entries(fixtures)) test(domain+' preserves adjacent content',async()=>{
  await fixture(domain,'<div id="ads">'+ad+'</div>'+good,async(p,r)=>{
    assert.equal(await p.locator('#ads > :visible').count(),0);
    assert.equal(await p.locator('.keep').isVisible(),true);
    assert.ok(Object.values(r.hits).every(v=>v>0));
    assert.equal(r.lostControls,0);
  });
});
test('Unknown ads produce review. Navigation is ignored. Detail URL is sanitized.',async()=>{
  await fixture('pikabu.ru','<nav><span>Реклама</span></nav><button>Реклама</button><a href="https://example.org/story/link">Чужая</a><a href="https://pikabu.ru/story/post?click=123#x">Пост</a>',async(p,r,s)=>{
    assert.equal(r.status,'review');assert.equal(r.signalsAfter,1);
    assert.equal(await nextPage(p,s),'https://pikabu.ru/story/post');
  });
});
test('Never age rules on captcha or count two runs on one day',async()=>{
  await fixture('auto.ru','<div>Я не робот</div>',async(p,r)=>assert.equal(r.status,'unavailable'));
  const rs=[{id:'a',domain:'test.ru'}], rows=[{site:'test.ru',hits:{a:0}}];
  let h=updateHistory({},rows,rs,'one');
  h=updateHistory(h,rows,rs,'one');
  h=updateHistory(h,[...rows,{site:'test.ru',status:'timeout'}],rs,'two');
  assert.equal(h.a.misses,1);
  h=updateHistory(h,rows,rs,'three');
  h=updateHistory(h,rows,rs,'four');
  assert.equal(h.a.misses,3);
  assert.equal(updateHistory(h,[{site:'test.ru',hits:{a:1}}],rs,'five').a.misses,0);
});
