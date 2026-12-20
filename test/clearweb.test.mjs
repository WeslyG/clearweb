import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { scriptlets } from '@adguard/scriptlets';
import { readFileSync } from 'node:fs';
import { load,scope,publicUrl,rulesForHost } from '../src/lists.mjs';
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
    const active=rulesForHost(rules,domain);
    const result=await compare(page,site,active);
    const content=active.filter(r=>r.css).map(r=>r.css).join('\n');
    if (content) await page.addStyleTag({content});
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
    assert.ok(rules.filter(rule=>rule.domains.includes('market.yandex.ru')).every(rule=>r.hits[rule.id]>0));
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
  const rs=[{id:'a',domains:['test.ru']}], rows=[{site:'test.ru',hits:{a:0}}];
  let h=updateHistory({},rows,rs,'one');
  h=updateHistory(h,rows,rs,'one');
  h=updateHistory(h,[...rows,{site:'test.ru',status:'timeout'}],rs,'two');
  assert.equal(h.a.misses,1);
  h=updateHistory(h,rows,rs,'three');
  h=updateHistory(h,rows,rs,'four');
  assert.equal(h.a.misses,3);
  assert.equal(updateHistory(h,[{site:'test.ru',hits:{a:1}}],rs,'five').a.misses,0);
});

test('Only the agreed Music scriptlet and explicit existing domains are allowed',()=>{
  const raw=readFileSync('filter.txt','utf8');
  const [action]=rules.filter(r=>r.scriptlet);
  assert.equal(rules.filter(r=>r.scriptlet).length,1);
  assert.deepEqual(action.domains,['music.yandex.ru']);
  assert.equal(action.css,undefined);
  const line=raw.split(/\r?\n/)[action.line-1];
  for (const unsafe of [
    line.replace('music.yandex.ru','yandex.ru'), line.replace('Закрыть','Купить'),
    line.replace('trusted-click-element','trusted-set-cookie'), line.replace(action.selector,'button'),
    line.replace('60','90'), line.replace('music.yandex.ru','music.yandex.ru,mail.yandex.ru'),
    'mail.yandex.ru,~disk.yandex.ru##.ad','mail.yandex.ru,unknown.test##.ad',
    'mail.yandex.ru,mail.yandex.ru##.ad','!#include extra.txt','! Redirect: https://example.org/filter.txt'
  ]) assert.throws(()=>load(raw.replace(line,unsafe)));
  assert.equal(rulesForHost(rules,'notmail.yandex.ru').some(r=>r.domains.includes('mail.yandex.ru')),false);
  assert.throws(()=>load(raw,[...sites,{domain:'private.test',manual:true,pages:['https://private.test/']}]));
  assert.deepEqual(updateHistory({},[
    {site:'mail.yandex.ru',status:'manual'}, {site:'music.yandex.ru',hits:{[action.id]:0}},
    {site:'yandex.ru',hits:{}}
  ],rules,'today'),{});
});

test('Music: real AdGuard scriptlet dismisses a late ad once and restores focus, CSS preserves playback',async()=>{
  const dialog=`<div data-floating-ui-portal>
    <div class="overlay">Фон</div><div role="dialog" aria-modal="true" class="CommunicationModal_root__test">
      <button class="CommunicationModal_button__test">Подключить</button>
      <button aria-label="Закрыть" class="CommunicationModal_closeButton__test">×</button>
      <div class="CommunicationModal_disclaimer__test">Реклама</div>
    </div></div>`;
  const html=`<section aria-label="Реклама" role="banner">Баннер</section>
    <header role="banner">Музыка</header><main><a href="/search">Поиск</a><button aria-label="Воспроизведение">Играть</button>
    <div class="VibePageFreemiumBlock_root__test"><button class="VibePageFreemiumBlock_button__test">Плюс</button></div></main>
    <section class="keep">${dialog.replace('CommunicationModal_disclaimer__test','message')}
    ${dialog.replace('CommunicationModal_root__test','AccountModal_root__test')}
    ${dialog.replace('aria-label="Закрыть"','aria-label="Продолжить"')}</section>`;
  await fixture('music.yandex.ru',html,async(p,r,site)=>{
    assert.equal(r.lostControls,0);
    assert.equal(await p.getByText('Плюс').isVisible(),false);
    assert.equal(await p.getByText('Баннер').isVisible(),false);
    assert.equal(await p.getByText('Музыка').isVisible(),true);
    const rule=rules.find(r=>r.scriptlet);
    assert.equal(r.hits[rule.id],0);
    await p.evaluate(()=>{
      document.body.dataset.clicks='';
      document.addEventListener('click',event=>{
        document.body.dataset.clicks+=event.target.textContent;
        if (event.target.matches('#ad button[aria-label="Закрыть"]')) {
          document.getElementById('ad').remove();
          document.querySelector('main').removeAttribute('aria-hidden');
          document.querySelector('main button').focus();
        }
      });
    });
    await p.addScriptTag({content:scriptlets.invoke(rule.scriptlet)});
    await p.evaluate(markup=>{
      document.querySelector('main').setAttribute('aria-hidden','true');
      document.body.insertAdjacentHTML('beforeend','<div id="ad">'+markup+'</div>');
    },dialog);
    await p.locator('#ad').waitFor({state:'detached',timeout:3000});
    assert.equal(await p.locator('main button:focus').count(),1);
    assert.equal(await p.locator('main').getAttribute('aria-hidden'),null);
    assert.equal(await p.locator('.keep [role=dialog]:visible').count(),3);
    await p.evaluate(markup=>document.body.insertAdjacentHTML('beforeend',markup),dialog);
    const again=await compare(p,site,[rule]);
    assert.equal(again.status,'review');
    assert.equal(again.hits[rule.id],1);
    assert.equal(await p.locator('body').getAttribute('data-clicks'),'×');
  });
});

test('Maps: preserve promoted places, pins and routes while removing only the ads',async()=>{
  await fixture('yandex.ru',`<a class="catalog-grid-view__item" href="/maps/?text=advert_tag_id">Сплит</a>
    <a class="catalog-grid-view__item keep" href="/maps/?text=cafe">Кафе</a>
    <div class="search-business-snippet-view"><a class="keep" href="/maps/org/cafe/">Кафе</a>
    <div class="direct-advert-view">Промо</div><button class="keep">Маршрут</button></div>
    <button class="keep search-placemark-icon _has-advert">Метка</button>`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.equal(await p.locator('.keep:visible').count(),4);
    assert.equal(await p.locator('.catalog-grid-view__item:visible').count(),1);
    assert.equal(await p.locator('.direct-advert-view:visible').count(),0);
    assert.ok(Object.values(r.hits).every(n=>n===1));
  });
});

test('Audit keeps checking signals on sites with no CSS rules',async()=>{
  await fixture('e1.ru','<div>Реклама</div>',async(p,r)=>{
    assert.equal(r.status,'review');
    assert.equal(r.signalsAfter,1);
    assert.deepEqual(r.hits,{});
  });
});

const orb='<a data-testid="orb-global-bar-monetization-item" href="https://360.yandex.ru/premium-plans?from=menu">+1 ТБ</a>';
const storage='<div data-test-id="space-promo-block"><a data-testid="space-promo-block-button">Место</a></div>';
const quota='<button data-testid="space-bar-block">Свободное место</button>';
const accountPages={
  'mail.yandex.ru':[
    '<div class="NeuroexpertButton-m__withPromo--test"><button class="NeuroexpertButton-m__promo--test">Подключить</button></div><div data-testid="left-column_ecosystem-footer"><button aria-label="Приложение">Скачать</button></div>',
    '<button data-testid="left-column_compose-button">Написать</button><div class="qa-QuickActions-New">Письмо про Алису Про и +1 ТБ</div><button class="NeuroexpertButton-m__btn--test">Алиса</button>'
  ],
  'disk.yandex.ru':[
    storage+'<div class="root__bottom-ad" data-testid="direct"><iframe data-testid="direct-iframe"></iframe></div><aside><div class="right-ad-column-module__content--test"><button data-testid="right-ad-column-remove-ads">Отключить рекламу</button></div></aside><div class="AppLink"><a href="https://360.yandex.ru/disk/download">Установить</a></div>',
    quota+'<div class="root__content-inner">Файлы</div><aside><div class="right-ad-column-module__content--test"><button data-testid="right-ad-column-remove-ads">Кнопка</button></div><button>Доступ</button></aside><div class="AppLink"><a href="/file">Скачать</a></div>'
  ],
  'docs.yandex.ru':[storage,quota+'<button>Создать документ</button>'],
  'calendar.yandex.ru':[
    '<div data-testid="calendar-main-banner"><a href="https://360.yandex.ru/calendar/#download-app">Установить</a></div>',
    '<div role="main">События</div><div data-testid="calendar-main-banner">Ошибка синхронизации</div>'
  ],
  'telemost.yandex.ru':[
    '<a data-testid="home-hub-business-tariffs">Тарифы для бизнеса</a>',
    '<div class="yamb-main-banner">Скопировать ссылку</div><div role="dialog">Настройки приватности</div>'
  ],
  'contacts.yandex.ru':['','<button>Создать контакт</button>'],
  'boards.yandex.ru':['','<button>Создать доску</button>']
};
for (const [domain,[promo,keep]] of Object.entries(accountPages)) test(domain+' preserves account controls',async()=>{
  await fixture(domain,`<div id="ads">${orb}${promo}</div><div id="keep">${keep}
    <button data-testid="orb-global-bar-user-button">Аккаунт</button>
    <a href="https://360.yandex.ru/premium-plans">Тарифы в настройках</a></div>`,async(p,r)=>{
    assert.equal(r.lostControls,0);
    assert.equal(await p.locator('#ads > :visible').count(),0);
    assert.equal(await p.locator('#keep *').filter({visible:false}).count(),0);
    assert.ok(rules.filter(rule=>rule.domains.includes(domain)).every(rule=>r.hits[rule.id]===1));
  });
});

test('Cloud: only dashboard promos disappear, resources, system messages and other sliders remain',async()=>{
  const banner='<div class="dashboard-banner-section" data-qa="console-dashboard-banner"><button data-qa="dashboard-banner-action">Подробнее</button></div>';
  const section=contents=>'<section class="console-dashboard-section"><div>Заголовок</div>'+contents+'</section>';
  const ai='<div class="dashboard-ai-studio-banner">AI Studio</div>';
  const slider=name=>'<div class="dashboard-slider"><div class="'+name+'">Карточки</div></div>';
  const ads=banner+section(ai)+section(slider('dashboard-practical-guide-section'))+section(slider('preview-services-section'));
  const keep=section('<a href="/infrastructure-map">Карта инфраструктуры</a><button>Создать ресурс</button>')+
    section(slider('resources'))+section('<div role="status">Доступ</div>'+ai)+
    banner.replace('<button','<div role="alert">Оплата</div><button')+'<button class="cc-notifications-icon">Уведомления</button>';
  await fixture('console.yandex.cloud','<div id="ads">'+ads+'</div><div id="keep">'+keep+'</div>',async(p,r)=>{
    assert.equal(r.lostControls,0);
    assert.deepEqual(Object.values(r.hits),[1,3]);
    assert.equal(await p.locator('#ads > :visible').count(),0);
    assert.equal(await p.locator('#keep *').filter({visible:false}).count(),0);
  });
});
