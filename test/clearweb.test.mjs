import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { scriptlets } from '@adguard/scriptlets';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { load,scope,publicUrl,rulesForHost } from '../src/lists.mjs';
import { allowedNavigation,compare,nextPage,updateHistory,validDestination } from '../src/probe.mjs';
import { changesSince,scrollWithRules,withScroll } from '../src/daily.mjs';

const {rules,sites}=load();
let browser;
before(async()=>{ browser=await chromium.launch({channel:process.env.CLEARWEB_CHANNEL||undefined}) });
after(async()=>{ await browser?.close() });
async function fixture(domain,html,check,viewport) {
  const page=await browser.newPage({viewport});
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
test('OK hides a loaded anonymous promotion without touching login or search',async()=>{
  const promo='<div id="AnonymMainAdInner"><div class="mailru-visibility-check">Реклама</div></div>';
  await fixture('ok.ru',`<main><form><input name="login"><button>Войти</button></form>
    <div id="hook_Block_AnonymMainAd">${promo}</div></main>`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.equal(r.lostControls,0);
    const slot=p.locator('#hook_Block_AnonymMainAd');
    assert.equal(await slot.isVisible(),false);
    await p.getByRole('button',{name:'Войти'}).click({trial:true});
    await slot.evaluate(el=>el.insertAdjacentHTML('beforeend','<input type="search">'));
    assert.equal(await slot.isVisible(),true);
  });
});

test('Ozon hides the bank offer, seasonal panel and countdown without a gap above the price',async()=>{
  await fixture('ozon.ru',`<style>
    [data-widget="horizontalMenu"]{display:flex;gap:12px;list-style:none;padding:0}
    .product{display:grid;grid-template-columns:minmax(320px,1fr) 320px 388px;gap:12px}
    [data-widget="webPdpGrid"]{display:flex;flex-direction:column;gap:4px}
    [data-widget="bigPromoPDP"]{display:flex;height:56px;justify-content:space-between}
    [data-widget="separator"]{height:8px}
    [data-widget="webSale"]{display:grid;gap:12px;padding:20px}
    [data-widget="webGallery"] img{width:260px;height:270px;display:block;background:#eee}
  </style>
  <header data-widget="header">
    <a href="/highlight/season/"><img alt="Ozon"></a>
    <span data-widget="catalogMenu"><button>Каталог</button></span>
    <span data-widget="searchBarDesktop"><input name="text" placeholder="Искать на Ozon"></span>
    <a data-widget="headerIcon" href="/cart">Корзина</a>
    <ul data-widget="horizontalMenu">
      <li><a href="/fintech/signin">Ozon Банк</a></li>
      <li><a href="/category/elektronika-15500/">Электроника</a></li>
      <li><a href="https://www.ozon.ru/highlight/ozon-bank-example/">Товары за 1₽</a></li>
      <li><a href="/landing/giftcertificates/">Сертификаты</a></li>
    </ul>
  </header>
  <div data-widget="seasonWidget"><a href="/highlight/season/">Сезон</a></div>
  <div class="product">
    <div data-widget="webGallery"><img alt="Фото 1"><button onclick="this.previousElementSibling.alt='Фото 2'">Второе фото</button></div>
    <div data-widget="webProductHeading">Гарнитура</div>
    <div data-widget="webPdpGrid">
      <div data-widget="bigPromoPDP"><a href="/highlight/example/">Распродажа</a><a href="/highlight/example/">Остался день</a></div>
      <div data-widget="separator"></div>
      <div data-widget="webSale">
        <div data-widget="webPrice"><ins>900 ₽</ins> <del>1200 ₽</del></div>
        <div data-widget="webInstallmentPurchase">Частями</div>
        <div data-widget="webAddToCart"><button>В корзину</button></div>
        <div data-widget="webAddToFavorite"><button>В избранное</button></div>
      </div>
    </div>
  </div>
  <div data-widget="webListReviews">Отзывы</div>`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.deepEqual(Object.values(r.unique).sort(),[1,1,2]);
    assert.deepEqual([r.signalsAfter,r.lostControls,r.lostPreserved,r.overflow,r.covered],[0,0,0,0,0]);
    const grid=p.locator('[data-widget="webPdpGrid"]');
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:width===1500?1000:810});
      assert.equal(await p.locator('[data-widget="horizontalMenu"] li:visible').count(),3);
      assert.equal(await p.locator('header img:visible, header input:visible, header a:visible').count(),7);
      assert.equal(await grid.locator(':scope > :visible').count(),1);
      assert.equal((await grid.boundingBox()).y,(await grid.locator('[data-widget="webSale"]').boundingBox()).y);
      assert.equal(await grid.locator('ins:visible, del:visible, [data-widget="webInstallmentPurchase"]:visible').count(),3);
      await p.getByRole('button',{name:'Второе фото'}).click();
      assert.ok(await p.getByAltText('Фото 2').isVisible());
      for (const name of ['В корзину','В избранное','Каталог'])
        await p.getByRole('button',{name}).click({trial:true});
      for (const delta of [700,-700]) assert.equal(await scrollWithRules(p,[],delta,0,true,32),'moved');
    }
    const banner=grid.locator('[data-widget="bigPromoPDP"]');
    const spacer=grid.locator('[data-widget="separator"]');
    await banner.evaluate(e=>e.replaceWith(e.cloneNode(true)));
    assert.equal(await banner.isVisible(),false);
    await spacer.evaluate(e=>e.textContent='Доставка');
    assert.ok(await spacer.isVisible());
    await spacer.evaluate(e=>e.textContent='');
    for (const extra of ['<input type="checkbox">','<a href="/product/demo-1/">Товар</a>',
      '<button>Купить</button>','<div data-widget="webPrice">Цена</div>']) {
      await banner.evaluate((el,html)=>el.insertAdjacentHTML('beforeend',html),extra);
      assert.ok(await banner.isVisible());
      assert.ok(await spacer.isVisible());
      await banner.evaluate(el=>el.lastElementChild.remove());
    }
    await banner.locator('a').first().evaluate(el=>el.innerHTML='<ins>Цена</ins>');
    assert.ok(await banner.isVisible());
    await p.locator('header li').nth(2).evaluate(el=>el.insertAdjacentHTML('beforeend','<a href="/cart">Заказ</a>'));
    assert.ok(await p.getByText('Заказ',{exact:true}).isVisible());
  });
});

test('Ozon follows a public tile, never a banner product, and keeps the loaded catalog and filters',async()=>{
  const tile='<article class="tile-root"><a href="https://www.ozon.ru/product/demo-123/?ref=sample#reviews"><img alt="Фото">Гарнитура</a><span>900 ₽</span><button>В корзину</button></article>';
  await fixture('ozon.ru',`<style>
    [data-widget="tileGridDesktop"]{display:grid;grid-template-columns:repeat(4,1fr)}
    .tile-root{min-height:450px}
    </style>
    <div data-widget="advBanner"><a href="https://www.ozon.ru/product/ad-1/">Баннер</a><span>Реклама</span></div>
    <div data-widget="filtersDesktop"><input type="checkbox" aria-label="Доставка"></div>
    <div data-widget="searchResultsSort"><input value="Популярные"></div>
    <div data-widget="tileGridDesktop">${tile.repeat(16)}</div>`,async(p,r,s)=>{
    assert.equal(r.status,'review');
    assert.equal(r.unresolved.labels,1);
    assert.equal(r.lostControls,0);
    assert.equal(r.lostPreserved,0);
    assert.equal(await nextPage(p,s),'https://www.ozon.ru/product/demo-123/');
    // The Russian AdGuard filter already hides the dedicated carousel.
    await p.addStyleTag({content:'div[data-widget="advBanner"]{display:none!important}'});
    assert.equal((await compare(p,s,[])).status,'ok');
    await p.getByRole('checkbox').check();
    await p.evaluate(()=>{
      const grid=document.querySelector('[data-widget="tileGridDesktop"]');
      addEventListener('scroll',()=>grid.append(...grid.cloneNode(true).children),{once:true});
    });
    assert.equal(await scrollWithRules(p,[],3000,0,true),'moved');
    for (const selector of ['a','img','span','button'])
      assert.equal(await p.locator('.tile-root '+selector+':visible').count(),32);
    assert.equal(await scrollWithRules(p,[],-3000,0,true),'moved');
    assert.ok(await p.getByRole('checkbox').isChecked());
    await p.locator('.tile-root a').evaluateAll(links=>links.forEach((a,i)=>a.href=i%2 ?
      'https://www.ozon.ru/product/demo-123/reviews/' : 'https://other.example/product/demo-123/'));
    assert.equal(await nextPage(p,s),undefined);
  });
});

test('Wildberries hides a single gallery promotion, including on rerender, without moving the product',async()=>{
  await fixture('wildberries.ru',`<style>
  .product-page{display:flex;gap:16px}
  .swiper{position:relative;width:36vw;height:460px}
  .swiper img{display:block;background:#ddd;width:100%;height:440px}
  .swiper .mo-badge{position:absolute;left:12px;top:12px;background:#f9a}
  .swiper button{position:absolute;right:12px;top:50%}
  </style>
  <main class="product-page">
    <div class="swiper mainSlider--test">
      <div class="swiper-slide-active"><img alt="Фото 1"></div>
      <a class="mo-badge promoPanel--test" href="/promotions/example">Распродажа</a>
      <button class="mainSliderNavigationButton--test" onclick="this.parentElement.querySelector('img').alt='Фото 2'">Следующее фото</button>
    </div>
    <section><h2 class="productTitle--test">Часы</h2>
      <div class="productPrice--test"><ins>900 ₽</ins> <del>1000 ₽</del> <span>−10%</span></div>
      <div class="orderButtonsWrapper--test"><button>Добавить в корзину</button></div>
      <a href="/promotions/example">Условия акции</a>
    </section>
  </main>
  <article class="product-card"><div class="swiper">
    <a class="mo-badge promoPanel--test" href="/promotions/example">Товар в подборке</a>
  </div></article>`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.deepEqual([r.signalsBefore,r.signalsAfter,r.lostControls,r.lostPreserved,r.overflow,r.covered],[1,0,0,0,0,0]);
    assert.deepEqual(Object.values(r.unique),[1]);
    const badge=p.locator('main .mo-badge');
    const boxes=()=>p.locator('main img, main button, ins, del, main span, section a, article a')
      .evaluateAll(nodes=>nodes.map(el=>[el.offsetLeft,el.offsetTop,el.offsetWidth,el.offsetHeight]));
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      await p.evaluate(()=>document.head.querySelector('style:last-of-type').disabled=true);
      assert.ok(await badge.isVisible());
      const before=await boxes();
      await p.evaluate(()=>document.head.querySelector('style:last-of-type').disabled=false);
      await badge.evaluate(el=>el.replaceWith(el.cloneNode(true)));
      assert.equal(await badge.isVisible(),false);
      assert.deepEqual(await boxes(),before);
      assert.equal(await p.locator('main img:visible, main button:visible, ins:visible, del:visible, main span:visible, section a:visible, article a:visible').count(),8);
      await p.getByRole('button',{name:'Следующее фото'}).click();
      assert.ok(await p.getByAltText('Фото 2').isVisible());
      await p.getByRole('button',{name:'Добавить в корзину'}).click({trial:true});
      for (const delta of [750,-750]) assert.equal(await scrollWithRules(p,[],delta,0,true,Math.floor(width/30)),'moved');
    }
    await badge.evaluate(el=>el.innerHTML='<ins>900 ₽</ins>');
    assert.ok(await badge.isVisible());
    await badge.evaluate(el=>{el.textContent='Похожие товары';el.href='/catalog/1/detail.aspx'});
    assert.ok(await badge.isVisible());
  });
});

test('Wildberries monitors banner rows and split ad labels while keeping the growing catalog usable',async()=>{
  const card=`<article class="product-card"><a href="https://www.wildberries.ru/catalog/123/detail.aspx?ref=test#photo" class="j-card-link">Часы</a>
    <img class="j-thumbnail" alt="Фото"><ins>900 ₽</ins><a href="/lk/basket">Корзина</a><button aria-label="В избранное">♡</button></article>`;
  await fixture('wildberries.ru',`<header><input type="search"><a href="/lk/basket">Корзина</a></header>
    <div class="main-page"><div hidden class="main-page__tv-bnrs"><a href="/promotions/example">Баннер</a></div></div>
    <button class="dropdown-filter__btn--all" onclick="this.nextElementSibling.hidden=false">Фильтры</button><input hidden type="checkbox">
    <style>.grid{display:grid;grid-template-columns:repeat(4,1fr)}.product-card{height:550px}</style>
    <div class="grid">${card.repeat(40)}</div>`,async(p,r,s)=>{
    assert.equal(r.status,'ok');
    assert.deepEqual([r.lostControls,r.lostPreserved,r.signalsAfter],[0,0,0]);
    await p.getByText('Фильтры').click();
    await p.getByRole('checkbox').check();
    await p.evaluate(()=>{
      const grid=document.querySelector('.grid');
      addEventListener('scroll',()=>grid.append(...grid.cloneNode(true).children),{once:true});
    });
    assert.equal(await scrollWithRules(p,[],5000,0,true),'moved');
    for (const selector of ['.j-card-link','img','ins','a[href="/lk/basket"]','button'])
      assert.equal(await p.locator('.product-card '+selector+':visible').count(),80);
    assert.equal(await scrollWithRules(p,[],-5000,0,true),'moved');
    assert.ok(await p.getByRole('checkbox').isChecked());
    assert.equal(await nextPage(p,s),'https://www.wildberries.ru/catalog/123/detail.aspx');
    await p.locator('.j-card-link').evaluateAll(nodes=>nodes.forEach((a,i)=>a.href=i%2 ?
      'https://www.wildberries.ru/catalog/private/detail.aspx' : 'https://other.example/catalog/123/detail.aspx'));
    assert.equal(await nextPage(p,s),undefined);
    await p.locator('.main-page__tv-bnrs').evaluate(el=>el.hidden=false);
    await p.locator('.main-page').evaluate(el=>el.insertAdjacentHTML('beforeend','<span>Р\u2060е\u2060к\u2060л\u2060а\u2060м\u2060а</span>'));
    const loaded=await compare(p,s,[]);
    assert.deepEqual([loaded.status,loaded.signalsAfter,loaded.unresolved.labels],['review',2,1]);
    await p.locator('body').evaluate(el=>el.insertAdjacentHTML('afterbegin','<p>Возможно, нужно выключить VPN</p>'));
    assert.equal((await compare(p,s,[])).status,'unavailable');
  });
});

test('Wildberries accepts only the public sample search on its search page',()=>{
  const s=sites.find(site=>site.domain==='wildberries.ru');
  const url=s.pages[2];
  assert.equal(publicUrl(url,s).searchParams.get('search'),'наушники');
  for (const invalid of [url+'&uid=1',url+'&search=другое',url.replace('наушники','другое'),
    url.replace('www.',''),url.replace('/catalog/0/search.aspx','/account')])
    assert.throws(()=>publicUrl(invalid,s));
});

test('DNS removes only standalone promotions and keeps both carousels usable after a tab change',async()=>{
  const tile=(path,kind='features-block__item')=>`<div class="${kind}"><div class="feature-item"><a class="feature-item__link" href="/${path}/">${path}</a></div></div>`;
  const banner='<div class="banner"><a href="/bnr/example/"><img alt="Акция"></a></div>';
  const stories=Array.from({length:30},(_,i)=>`<div class="story-card"><a href="/review/${i}?erid=example">Обзор ${i}</a><span>Реклама</span></div>`).join('');
  await fixture('dns-shop.ru',`<style>
    .row{display:flex;overflow:auto;max-width:1081px;gap:16px}
    .row>*{flex:0 0 183px;height:206px}.stories__content>*{flex-basis:186px;height:220px}
    .stories__content .banner{flex-basis:372px}.row a{display:block}
    @media(max-width:1200px){.row{max-width:661px}}
    </style><nav><a href="/short/">Видео</a><a href="/actions/">Акции</a></nav>
    <div class="homepage__top-block row">${tile('short','shorts-block')}${tile('actions')}
      ${['configurator','gifts','rating','orders','help','shops','delivery','service'].map(k=>tile(k)).join('')}
    </div>
    <section class="homepage__stories"><button class="stories__tab">Обзоры</button><button class="stories__tab">Все</button>
      <div class="stories__content row">${banner}${stories}<div class="stories__last-block"><a href="/news/">Новости</a><a href="/all/">Все материалы</a></div></div>
    </section>`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.deepEqual([r.signalsBefore,r.signalsAfter,r.lostControls,r.lostPreserved,r.overflow],[3,0,0,0,0]);
    assert.deepEqual(Object.values(r.unique).sort(),[0,1,2]);
    assert.equal(await p.locator('nav a:visible').count(),2);
    assert.equal(await p.locator('.feature-item__link:visible').count(),8);
    const feed=p.locator('.stories__content');
    await p.evaluate(()=>{
      const [reviews,all]=document.querySelectorAll('.stories__tab');
      const feed=document.querySelector('.stories__content');
      const saved=feed.cloneNode(true);
      reviews.onclick=()=>feed.replaceChildren(...[...saved.querySelectorAll('.story-card')].slice(0,10).map(n=>n.cloneNode(true)));
      all.onclick=()=>requestAnimationFrame(()=>feed.replaceChildren(...saved.cloneNode(true).children));
    });
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      await p.getByRole('button',{name:'Обзоры'}).click();
      assert.equal(await feed.locator('.story-card:visible').count(),10);
      await p.getByRole('button',{name:'Все'}).click();
      await feed.locator('.banner').waitFor({state:'attached',timeout:1500});
      assert.equal(await feed.locator('.banner').isVisible(),false);
      assert.equal(await feed.locator('a:visible').count(),32);
      assert.equal(await feed.locator('span:visible').count(),30);
      for (const row of await p.locator('.row').all()) {
        assert.ok(await row.evaluate(el=>{
          el.scrollLeft=0;
          const first=[...el.children].find(n=>n.offsetWidth);
          const aligned=first.getBoundingClientRect().left===el.getBoundingClientRect().left;
          el.scrollLeft=el.scrollWidth;
          return aligned && el.scrollLeft>0 && el.lastElementChild.getBoundingClientRect().right<=el.getBoundingClientRect().right+1;
        }));
      }
      await feed.getByText('Все материалы').click({trial:true});
    }
  });
});

test('DNS catalog keeps filters, all products and prices, and follows only a public product',async()=>{
  const detail='https://www.dns-shop.ru/product/0123456789abcdef/example/';
  const cards=Array.from({length:24},(_,i)=>`<div><a class="catalog-product__name" href="${detail}?ref=demo">Товар ${i}</a>
    <span class="product-buy__price">100 ₽</span><button class="buy-btn">Купить</button></div>`).join('');
  await fixture('dns-shop.ru',`<style>main{display:flex;gap:12px}.products-page__left-block{width:280px}
    .products-page__short-banner{display:block;height:64px;margin-bottom:10px}label{display:block}
    @media(max-width:1200px){.products-page__left-block{width:234px}}</style>
    <input type="search"><main><div class="products-page__left-block">
      <a href="/short/" class="products-page__short-banner">Видео</a><label><input type="checkbox">В наличии</label>
      <a class="category-stories__item" href="/review?erid=example">Статья</a></div>
      <section><a class="catalog-product__name" href="https://example.org/product/0123456789abcdef/other/">Справка</a>${cards}</section></main>`,async(p,r,s)=>{
    assert.equal(r.status,'ok');
    assert.deepEqual([r.signalsBefore,r.signalsAfter,r.lostControls,r.lostPreserved],[1,0,0,0]);
    assert.equal(await nextPage(p,s),detail);
    // The catalog moves the link and filters into a sticky wrapper on first scroll.
    await p.locator('.products-page__left-block').evaluate(el=>{
      const inner=document.createElement('div');
      inner.className='inner-wrapper-sticky';
      inner.append(...el.children);
      el.append(inner);
    });
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      assert.equal(await p.locator('.products-page__short-banner').isVisible(),false);
      assert.equal(await p.locator('.category-stories__item').isVisible(),true);
      assert.equal((await p.locator('label').boundingBox()).y,(await p.locator('section').boundingBox()).y);
      assert.equal(await p.locator('.buy-btn:visible').count(),24);
      assert.equal(await p.locator('.product-buy__price:visible').count(),24);
      await p.getByRole('searchbox').fill('ноутбук');
      await p.getByRole('checkbox').check();
      await p.getByRole('checkbox').uncheck();
      await p.locator('.buy-btn').first().click({trial:true});
    }
  });
});

test('DNS preserves reviews, warranty and mixed cards, and the audit scrolls outside the gallery',async()=>{
  await fixture('dns-shop.ru',`<div class="product-card-top__title">Ноутбук</div><div class="product-warranty">Гарантия</div>
    <div class="homepage__stories"><div class="stories__content">
      <div class="banner"><a href="/bnr/demo/"><img alt="Выбор"></a><button>Отзывы</button></div>
      <div class="banner"><article><a href="/bnr/example/">Обзор</a><span>Реклама</span></article></div>
    </div></div><div class="homepage__top-block"><div class="shorts-block"><div class="feature-item"><a class="feature-item__link" href="/short/"><video controls></video></a></div></div></div>
    <div class="products-page__left-block"><a href="/help/" class="products-page__short-banner">Помощь</a></div>
    <div id="gallery" style="position:fixed;left:15%;top:40%;width:60%;height:25%"></div>`,async(p,r)=>{
    assert.equal(r.status,'review');
    assert.ok(r.signalsAfter>0);
    assert.ok(Object.values(r.hits).every(n=>n===0));
    assert.equal(r.lostControls,0);
    assert.equal(await p.locator('.banner:visible').count(),2);
    assert.equal(await p.locator('.product-warranty').isVisible(),true);
    await p.locator('#gallery').evaluate(el=>el.addEventListener('wheel',e=>e.preventDefault(),{passive:false}));
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      for (const delta of [1650,-1650]) {
        assert.equal(await scrollWithRules(p,rulesForHost(rules,'dns-shop.ru'),delta,0,true,Math.floor(width/30)),'moved');
      }
      assert.equal(await p.evaluate(()=>scrollY),0);
    }
  });
});

const weatherSlot=id=>`<div class="extender" data-stat-type="media" data-adv-shown><div id="${id}"><div>Баннер</div></div></div>`;
const weatherOverlay='<div class="csr-uniq-demo"><div id="fa-demo" class="csr-uniq-unit"><div></div></div></div>';
const weatherTrigger='<section><div class="extender" data-stat-type="media"><div id="fullscreen"></div></div></section>';
test('Gismeteo declarations cannot escape their site or apply to arbitrary elements',()=>{
  const raw=readFileSync('filter.txt','utf8');
  for (const {selector,style} of rulesForHost(rules,'gismeteo.ru').filter(r=>r.style)) {
    const line='gismeteo.ru#$#'+selector+' { '+style+' }';
    for (const bad of [line.replace(selector,'main.content'),line.replace(style,'width: 10px !important;'),
      'avito.ru,'+line]) {
      assert.throws(()=>load(raw.replace(line,()=>bad)),/Review new CSS/);
    }
  }
});

test('Gismeteo keeps forecasts, maps and partner links with and without other filters',async()=>{
  await fixture('gismeteo.ru',`<style>
    main.content{display:grid;grid-template-columns:660px 320px 320px;gap:20px}
    .section-two-columns{display:grid;grid-template-columns:260px 380px;gap:20px}
    .widget{width:660px}.maps{grid-column:2}.feed-item{display:block;width:320px}
    @media(max-width:1350px){main.content{grid-template-columns:660px 320px}.content-column:last-child{display:none}}
    </style><body class="page-columns-3 page-index">
    <section class="top-media-extender">${weatherSlot('media-top')}</section>
    <header><input class="js-input"><a class="nav-link" href="https://gismeteo.ru/weather-example-123/10-days/">10 дней</a></header>
    <main class="content wrap">
      <div class="content-column">
        <div class="widget current-weather"><div class="widget-row">Температура</div></div>
        <section class="section-media">${weatherSlot('media-middle')}</section>
        <section class="section-two-columns">${weatherSlot('media-bottom')}<section class="maps"><a href="#map">Осадки</a></section></section>
      </div>
      <div class="content-column"><section class="section-media">${weatherSlot('media-right')}</section>
        <section class="section-media" id="image-slot"><div class="extender" data-stat-type="media" data-adv-shown>
          <div><style></style><a href="/promo?source=sidebar&erid=example"><img width="300" height="100" alt="Баннер"></a></div><script></script>
        </div></section>
        <section class="section-rss"><a class="feed-item" href="/story?erid=example">Партнёрский материал</a></section></div>
      <div class="content-column"><section class="section-rss"><a class="feed-item" href="/news">Новости</a></section></div>
    </main>`,async(p,r,s)=>{
    assert.equal(r.status,'ok');
    assert.ok(r.signalsBefore>=4);
    assert.equal(r.signalsAfter,0);
    assert.equal(r.lostControls,0);
    assert.equal(r.lostPreserved,0);
    assert.ok((await nextPage(p,s)).endsWith('/10-days/'));
    assert.equal(await p.locator('header a.nav-link').isVisible(),true);
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      assert.equal(await p.locator('.extender:visible').count(),0);
      assert.equal(await p.locator('a.feed-item:visible').count(),width===1500?2:1);
      const sizes=()=>p.evaluate(()=>{
        const rect=s=>document.querySelector(s).getBoundingClientRect();
        const main=rect('main'), map=rect('.maps'), forecast=rect('.widget');
        return [forecast.width,map.width,map.x===forecast.x,document.documentElement.scrollWidth-innerWidth,
          Math.abs(main.x+main.width/2-forecast.x-forecast.width/2)];
      });
      assert.deepEqual((await sizes()).slice(0,4),[660,660,true,0]);
      const other=await p.addStyleTag({content:'.extender,.section-rss{display:none!important}'});
      const [forecast,map,aligned,overflow,offset]=await sizes();
      assert.deepEqual([forecast,map,aligned,overflow],[660,660,true,0]);
      assert.ok(offset<=20);
      await p.locator('header input').click({trial:true});
      await p.getByText('Осадки').click({trial:true});
      await other.evaluate(n=>n.remove());
    }
    const slot=p.locator('#image-slot');
    await slot.locator('.extender').evaluate(n=>n.removeAttribute('data-adv-shown'));
    assert.equal(await slot.isVisible(),false);
    await slot.locator('a').evaluate(a=>a.href='/weather');
    assert.equal(await slot.isVisible(),true);
    await slot.locator('a').evaluate(a=>a.href='/promo?erid=example');
    assert.equal(await slot.isVisible(),false);
    await slot.locator('.extender').evaluate(n=>n.insertAdjacentHTML('beforeend','<article><a class="feed-item" href="/news">Новость</a></article>'));
    assert.equal(await slot.locator('article').isVisible(),true);
    await p.locator('#media-bottom').evaluate(n=>n.insertAdjacentHTML('beforeend','<article>Прогноз на завтра</article>'));
    assert.equal(await p.getByText('Прогноз на завтра').isVisible(),true);
    assert.equal(await p.locator('.maps').evaluate(n=>n.offsetWidth),380);
    await p.locator('#media-middle').evaluate(n=>n.insertAdjacentHTML('beforeend','<a class="feed-item" href="/story">Материал</a>'));
    assert.equal(await p.getByText('Материал',{exact:true}).isVisible(),true);
  });
});

test('Gismeteo releases the fullscreen ad lock only for the identified overlay',async()=>{
  await fixture('gismeteo.ru',`<style>.csr-uniq-demo{position:fixed;inset:0}.csr-uniq-unit{height:100%}</style>
    <body style="overflow: hidden"><main><div class="widget widget-weather-parameters">Прогноз</div></main>
    ${weatherTrigger}${weatherOverlay}`,async(p,r)=>{
    const popup=p.locator('body > .csr-uniq-demo');
    const overflow=()=>p.evaluate(()=>getComputedStyle(document.body).overflowY);
    assert.equal(r.status,'ok');
    assert.equal(r.signalsBefore,1);
    assert.equal(r.signalsAfter,0);
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      assert.equal(await popup.isVisible(),false);
      assert.equal(await overflow(),'auto');
      await p.mouse.wheel(0,580);
      await p.waitForFunction(()=>scrollY>0);
      await p.mouse.wheel(0,-900);
      await p.waitForFunction(()=>scrollY===0);
      await p.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<dialog open>Выбор города</dialog>'));
      assert.equal(await overflow(),'hidden');
      await p.locator('dialog').evaluate(n=>n.remove());
      await popup.evaluate(n=>n.remove());
      assert.equal(await overflow(),'hidden');
      await p.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),weatherOverlay);
    }
    await popup.evaluate(n=>n.insertAdjacentHTML('beforeend','<form><input></form>'));
    assert.equal(await popup.isVisible(),true);
    assert.equal(await overflow(),'hidden');
    await popup.locator('form').evaluate(n=>n.remove());
    await p.locator('#fullscreen').evaluate(n=>n.remove());
    assert.equal(await popup.isVisible(),true);
    assert.equal(await overflow(),'hidden');
  });
});

test('RIA hides a late full-screen AdFox layer without blocking the article or gallery',async()=>{
  const layer=`<div id="ad-layer" style="position:fixed;inset:0;z-index:100">
    <div><span id="fullscreenCloseTimer_demo">5</span><img id="fullscreenBannerCloseButton_demo" alt="Закрыть"></div>
    <div><a id="fullscreenImageLink_demo" href="https://yandex.ru/adfox/click" style="display:block;height:80vh">Баннер</a></div></div>`;
  await fixture('ria.ru',`<article class="article__text"><h1>Материал</h1><a href="/more">Партнёрский материал</a></article>
    <div id="gallery"><img id="fullscreenBannerCloseButton_photo" alt="Закрыть">
      <a id="fullscreenImageLink_photo" href="/gallery">Фотография</a></div>${layer}`,async(p,r)=>{
    assert.deepEqual([r.status,r.signalsBefore,r.signalsAfter,r.lostControls],['ok',1,0,0]);
    assert.deepEqual(Object.values(r.unique).filter(Boolean),[1]);
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:width===1500?1000:810});
      const overlay=p.locator('#ad-layer');
      await overlay.evaluate(el=>el.remove());
      await p.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),layer);
      assert.equal(await overlay.isVisible(),false);
      await p.locator('article a').click({trial:true});
      await p.locator('#gallery a').click({trial:true});
      await p.mouse.wheel(0,600);
      await p.waitForFunction(()=>scrollY>0);
      await p.mouse.wheel(0,-1000);
      await p.waitForFunction(()=>scrollY===0);
      await overlay.evaluate(el=>el.insertAdjacentHTML('beforeend','<a href="/story">Читать</a>'));
      assert.equal(await overlay.isVisible(),true);
    }
  });
});

test('RIA hides only the separate AdFox image among reading links, including in the next article',async()=>{
  const link='<a href="https://yandex.ru/adfox/demo?erid=example"><img alt="Баннер" width="120" height="40"></a>';
  const item=content=>`<div class="article__aggr-item m-yaknopka banner"><div><style></style>${content}</div></div>`;
  const row=`<div class="article__aggr-list">
    <a class="article__aggr-item m-yandex" href="/follow">Яндекс</a>
    ${item(link)}</div>`;
  await fixture('ria.ru',`<article><h1>Материал</h1>${row}<p class="article__text">Текст</p></article>`,async(p,r)=>{
    assert.deepEqual([r.status,r.signalsBefore,r.signalsAfter,r.lostControls],['ok',1,0,0]);
    assert.deepEqual(Object.values(r.unique).filter(Boolean),[1]);
    await p.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),`<article>${row}</article>`);
    assert.equal(await p.locator('.m-yaknopka:visible').count(),0);
    assert.equal(await p.locator('a[href="/follow"]:visible').count(),2);
    const kept=[item(link.replace('https://yandex.ru/adfox/demo','/story')),
      item(link+'<a href="/partner">Партнёрский материал</a>'),item(link+'<button>Поделиться</button>')];
    await p.locator('.article__aggr-list').last().evaluate((el,html)=>el.insertAdjacentHTML('beforeend',html),kept.join(''));
    assert.equal(await p.locator('.m-yaknopka:visible').count(),kept.length);
    await p.locator('a[href="/partner"]').click({trial:true});
  });
});

test('RIA protects sponsored stories and footer links, including after loading the next article',async()=>{
  const ad='<div class="banner m-active"><div class="banner__content"><a href="/ad?erid=test">Реклама</a></div><div class="banner__hidden"><a class="banner__hidden-button">Закрыть</a></div></div>';
  await fixture('ria.ru',`<aside>${ad}<div class="layout-article__right-column-block">${ad}</div></aside>
    <article class="article__text"><h1>История</h1><a href="/story">Партнёрская статья</a></article>
    <div class="endless__item-sep">${ad}</div>
    <div class="footer__client-list"><div>Правила</div><div class="the-in-carousel__item"><div class="footer__client-item"><a href="/advertising">Реклама</a></div></div></div>`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.equal(r.preserved,2);
    assert.equal(await p.locator('.banner:visible').count(),0);
    assert.equal(await p.locator('article a:visible, .footer__client-list a:visible').count(),2);
    await p.locator('aside .banner').first().evaluate(el=>el.insertAdjacentHTML('beforeend','<article>Другой материал</article>'));
    assert.equal(await p.getByText('Другой материал').isVisible(),true);
  });
});

test('Sports in-read removes the gap but keeps the entire paid article and its controls',async()=>{
  const slot='<div class="in-read-wrapper"><div class="ad-slot" data-banner-type="Desktop_Inread1"><div class="ad-root-view">Баннер</div></div></div>';
  await fixture('sports.ru',`<article class="material-list__item" data-article-type="advert_material"><a href="/post?erid=demo">Статья</a><span class="content-label">Реклама</span></article>
    <div class="post-body__structured-body-wrapper">
      <div id="first">Начало</div><div style="height:400px">${slot}</div><div id="last">Продолжение</div>
      <div>${slot}<a href="/more">Читать дальше</a></div></div>`,async(p,r)=>{
    assert.equal(r.preserved,2);
    assert.equal(r.lostControls,0);
    assert.equal(await p.locator('article a:visible, .content-label:visible').count(),2);
    assert.equal(await p.locator('.in-read-wrapper:visible').count(),1);
    assert.equal(await p.evaluate(()=>document.querySelector('#last').offsetTop-
      document.querySelector('#first').offsetTop-document.querySelector('#first').offsetHeight),0);
  });
});

test('Kinopoisk removes the branding strip but keeps the sticky menu flush with the page',async()=>{
  const strip='<div class="styles_branding__demo"><img alt=""><a href="/lists/" aria-label="presentation"></a></div>';
  await fixture('kinopoisk.ru',`<style>
    body{margin:0}body > :is(input,h1,p){display:none}
    .styles_rootWithBranding__demo{position:sticky;top:-148px;z-index:5}
    header{display:flow-root;background:#141414}
    .styles_branding__demo{height:220px}
    .header-navigation{height:72px;margin-top:-72px;display:flex;align-items:center}
    .plain{margin-top:12px}
  </style>
  <div class="styles_rootWithBranding__demo"><header>${strip}
    <div class="header-navigation"><a href="/">Кино</a><form><input type="search"></form></div>
  </header></div>
  <main><a href="/film/demo">Карточка фильма</a>${'Описание фильма '.repeat(12)}
    <div class="styles_branding__other">Материал</div>
    <header><div class="header-navigation plain">Другое меню</div></header>
  </main>`,async(p,r,site)=>{
    const banner=p.locator('header > .styles_branding__demo');
    const menu=p.locator('header a[href="/"]');
    const search=p.locator('header input');
    const nav=p.locator('header > .header-navigation:not(.plain)');
    const top=async el=>(await el.boundingBox()).y;
    assert.equal(await banner.isVisible(),false);
    assert.equal(r.status,'ok');
    assert.equal(r.lostControls,0);
    assert.equal(await p.getByText('Материал').isVisible(),true);
    assert.equal(await p.locator('.plain').evaluate(el=>getComputedStyle(el).marginTop),'12px');
    // A menu above the viewport still has a bounding box. The live audit must reject it.
    const selector='.styles_rootWithBranding__demo', style='transform: translateY(-100%) !important;';
    const shifted=await compare(p,site,[{id:'shift',selector,style,css:selector+'{'+style+'}'}]);
    assert.equal(shifted.status,'regression');
    assert.equal(shifted.lostControls,1);
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      assert.equal(await top(nav),0);
      assert.equal(await top(p.locator('main')),72);
      await menu.focus();
      await p.keyboard.press('Tab');
      assert.equal(await search.evaluate(el=>el===document.activeElement),true);
      assert.equal(await scrollWithRules(p,[],800,0,true),'moved');
      assert.equal(await top(nav),0);
      await search.click({trial:true,timeout:1500});
      assert.equal(await scrollWithRules(p,[],-950,0,true),'moved');
      assert.equal(await top(nav),0);
    }
    // A new creative can replace the strip after the header has mounted.
    await banner.evaluate(el=>el.remove());
    await nav.evaluate((el,html)=>el.insertAdjacentHTML('beforebegin',html),strip);
    assert.equal(await banner.isVisible(),false);
    assert.equal(await top(nav),0);
    await banner.evaluate(el=>el.insertAdjacentHTML('beforeend','<button>Настройки</button>'));
    assert.equal(await p.getByRole('button',{name:'Настройки'}).isVisible(),true);
    assert.equal(await top(nav),148);
    assert.equal(await nav.evaluate(el=>getComputedStyle(el.closest('header').parentElement).top),'-148px');
  });
});

test('Kinopoisk hides the delayed desktop AdFox popup and keeps media and dialogs',async()=>{
  const slot='<div class="adfox-slot styles_adfoxSpecialPopup__demo"><div><div id="foxadspecial_popup_desktop"><video muted></video><span>Реклама</span></div></div></div>';
  await fixture('kinopoisk.ru',`<main><a href="/film/demo">Фильм</a><video controls></video></main>
    ${slot.replace('foxadspecial_popup_desktop','other_slot').replace('Реклама','Трейлер')}`,async p=>{
    const inject=html=>p.evaluate(markup=>document.body.insertAdjacentHTML('beforeend',markup),html);
    await inject(slot);
    const popup=p.locator('#foxadspecial_popup_desktop');
    assert.equal(await popup.isVisible(),false);
    assert.equal(await p.locator('main video, main a, #other_slot').filter({visible:true}).count(),3);
    for (const extra of ['<a href="/film/demo">Фильм</a>','<a href="/series/demo">Сериал</a>',
      '<div role="dialog">Диалог</div>','<form><input></form>','<article>Материал</article>','<video controls></video>']) {
      await popup.evaluate((n,html)=>n.insertAdjacentHTML('beforeend',html),extra);
      assert.equal(await popup.isVisible(),true);
      await popup.evaluate(n=>n.lastElementChild.remove());
      assert.equal(await popup.isVisible(),false);
    }
  });
});

test('Kinopoisk only unlocks an identified ad, never another modal',async()=>{
  const overlay=`<div class="ReactModalPortal"><div class="ReactModal__Overlay">
    <div class="ReactModal__Content" role="dialog" aria-modal="true" aria-label="Коммуникация">
      <div class="styles_hoverButtonAd__demo"><div><button aria-label="Правовая информация">Реклама</button></div></div>
      <button aria-label="Закрыть коммуникацию">Закрыть</button>
    </div></div></div>`;
  await fixture('kinopoisk.ru',`<style>body{overflow:hidden}.ReactModal__Overlay{position:fixed;inset:0}</style>
    <header><form><input type="search"></form></header>
    <div class="adfox-slot"><div class="styles_themeTopBanner__demo"><div id="foxaddesktop_top">Реклама</div></div></div>
    <main><div class="styles_carouselItem__demo"><a href="/film/demo">Фильм</a><div class="styles_promoNameplate__demo">Промо</div></div></main>
    ${overlay}`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.equal(r.preserved,1);
    assert.equal(r.lostControls,0);
    const modal=p.locator('.ReactModal__Overlay');
    const overflow=()=>p.evaluate(()=>getComputedStyle(document.body).overflowY);
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      assert.equal(await modal.isVisible(),false);
      assert.equal(await overflow(),'auto');
      assert.equal(await p.locator('.adfox-slot').isVisible(),false);
      await p.locator('header input').focus();
      await p.keyboard.press('Tab');
      assert.equal(await p.locator('main a').evaluate(n=>n===document.activeElement),true);
      assert.equal(await scrollWithRules(p,[],680,0,true),'moved');
      assert.equal(await scrollWithRules(p,[],-800,0,true),'moved');
    }
    await p.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<dialog open>Вход</dialog>'));
    assert.equal(await overflow(),'hidden');
    assert.equal(await p.getByText('Вход').isVisible(),true);
    await p.evaluate(()=>document.querySelector('dialog').remove());
    await p.locator('.ReactModal__Content').evaluate(n=>n.setAttribute('aria-label','Управление подпиской'));
    assert.equal(await modal.isVisible(),true);
    assert.equal(await overflow(),'hidden');
    await p.locator('.ReactModalPortal').evaluate((n,html)=>{n.outerHTML=html},overlay.replace('styles_hoverButtonAd__demo','help'));
    assert.equal(await modal.isVisible(),true);
    assert.equal(await overflow(),'hidden');
  });
});

for (const [width,height,bannerHeight,gap] of [[1500,1000,101,34],[1120,810,86,29]]) {
  test('Zvuk removes the top promotion and its margin at '+width+'px, including a late rerender',async()=>{
    await fixture('zvuk.com',`
      <style>.SingleBanner_root__demo{height:${bannerHeight}px;margin-bottom:${gap}px}
        h5{margin:0}main{min-height:2000px}</style>
      <header><a href="/search">Поиск</a><button aria-label="Профиль">Вход</button></header>
      <main><nav><a href="/popular">Популярное</a></nav>
        <div class="feed">
          <div class="SingleBanner_root__demo">
            <button aria-label="Закрыть">×</button><a href="https://create.zvuk.com/">Создать трек</a>
          </div>
          <h5>Недавнее</h5><a class="RecentListening_card__demo" href="/playlist/demo">Подборка</a>
          <audio controls></audio>
        </div>
      </main>`,async(p,r)=>{
      assert.equal(r.status,'ok');
      assert.deepEqual([r.signalsBefore,r.signalsAfter,r.lostControls,r.covered,r.overflow],[1,0,0,0,0]);
      assert.deepEqual(Object.values(r.unique),[1]);
      const banner=p.locator('.SingleBanner_root__demo');
      assert.equal(await banner.isVisible(),false);
      await banner.evaluate(el=>el.replaceWith(el.cloneNode(true)));
      assert.equal(await banner.isVisible(),false);
      assert.equal((await p.locator('h5').boundingBox()).y,(await p.locator('.feed').boundingBox()).y);
      for (const name of ['Поиск','Популярное','Подборка'])
        await p.getByRole('link',{name}).click({trial:true});
      assert.ok(await p.locator('audio[controls]').isVisible());
      assert.equal(await scrollWithRules(p,[],850,0,true),'moved');
      assert.equal(await scrollWithRules(p,[],-850,0,true),'moved');
    },{width,height});
  });
}

test('Zvuk keeps music links, forms, player controls and banners outside the feed',async()=>{
  const banner=body=>`<div class="SingleBanner_root__sample"><button aria-label="Закрыть">×</button>${body}</div>`;
  const create='<a href="https://create.zvuk.com/">Создать трек</a>';
  await fixture('zvuk.com',`
    <header>${banner(create)}</header>
    <main><nav><a href="/popular">Популярное</a></nav>
      ${banner('<a href="/playlist/demo">Послушать</a>')}
      ${banner(create+'<a href="/playlist/demo">Другие треки</a>')}
      ${banner(create+'<form><input></form>')}
      ${banner(create+'<audio controls></audio>')}
      <div class="SingleBanner_root__sample">${create}</div>
    </main>`,async(p,r)=>{
    assert.equal(r.status,'review');
    assert.equal(r.lostControls,0);
    assert.equal(r.signalsAfter,5);
    assert.equal(await p.locator('.SingleBanner_root__sample:visible').count(),6);
  });
});

test('Rutube retains every video, closes the gaps and keeps both scroll axes usable',async()=>{
  const slide=path=>'<li class="wdp-slider-module__slide"><a class="wdp-slider-item-module__link" href="'+path+'">Открыть</a></li>';
  const slider='<div class="wdp-slider-module__root"><div class="wdp-slider-module__wrap"><ul class="wdp-slider-module__slides-container">'+
    ['/video/a','/feeds/ad?erid=test','/video/b?erid=keep','/u/ad?x=1&erid=test','/video/c','/video/d'].map(slide).join('')+
    '</ul></div><div class="wdp-slider-controls-module__wrapper">Стрелки</div></div>';
  const unit='<div class="r-ad-sdk-adfox-wrapper">Реклама</div>';
  await fixture('rutube.ru',`<style>
    .wdp-slider-module__wrap{width:600px;overflow:hidden}
    .wdp-slider-module__slides-container{position:relative;width:200px;height:90px;margin:0;padding:0;transform:translateX(200px)}
    .wdp-slider-module__slide{position:absolute;width:200px;list-style:none}
    .wdp-slider-module__slide a{display:block;height:70px}
    </style><main><div class="wdp-feed-top-ad-module__ad-banner">${unit}</div>
    <section class="wdp-sdk-ad-module__ad-banner-container">${unit}</section>
    <div class="application-module__content"><div class="home-promo-animation-module__wrapper">
      <div class="home-promo-animation-module__video-wrapper"><video class="home-promo-animation-module__video"></video></div></div></div>
    ${slider}<div class="wdp-feed-top-ad-module__ad-banner">${unit}<video controls></video></div></main>`,async(p,r)=>{
    assert.equal(r.lostControls,0);
    assert.equal(await p.locator('video[controls]').isVisible(),true);
    const floating=p.locator('video.home-promo-animation-module__video');
    assert.equal(await floating.isVisible(),false);
    await floating.evaluate(n=>n.insertAdjacentHTML('afterend','<button class="home-promo-animation-module__button" aria-label="close"></button>'));
    assert.equal(await floating.isVisible(),false);
    await floating.evaluate(n=>{n.controls=true});
    assert.equal(await floating.isVisible(),true);
    assert.equal(await p.locator('.r-ad-sdk-adfox-wrapper:visible').count(),1);
    assert.equal(await p.locator('a[href*="/video/"]:visible').count(),4);
    assert.equal(await p.locator('li:visible').count(),4);
    assert.equal(await p.locator('.wdp-slider-controls-module__wrapper').isVisible(),false);
    const wrap=p.locator('.wdp-slider-module__wrap');
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      await wrap.evaluate(n=>{n.scrollLeft=0});
      const positions=await wrap.evaluate(n=>[...n.querySelectorAll('li')].filter(el=>el.offsetWidth).map(el=>el.getBoundingClientRect().x-n.getBoundingClientRect().x));
      assert.deepEqual(positions,[0,216,432,648]);
      await wrap.hover();
      await p.mouse.wheel(450,0);
      await p.waitForFunction(()=>document.querySelector('.wdp-slider-module__wrap').scrollLeft>0);
      await p.getByRole('link',{name:'Открыть'}).last().click({trial:true});
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.equal(await scrollWithRules(p,[],680,0,true),'moved');
      assert.equal(await scrollWithRules(p,[],-800,0,true),'moved');
    }
    await p.locator('a[href*="erid="]:not([href*="/video/"])').evaluateAll(nodes=>nodes.forEach(n=>n.href='/video/next'));
    assert.equal(await p.locator('.wdp-slider-controls-module__wrapper').isVisible(),true);
  });
});

test('E1 separates partner links, ad units and promotions from the news',async()=>{
  const img='<img width="52" height="22" alt="Логотип">';
  const ad='<a href="/promo/?erid=example">'+img+'</a>';
  const news='<a class="keep" href="/text/news/">Материал</a>';
  const slot='<div data-creative="sidebar"><div class="creativeBox_demo">Баннер</div></div>';
  await fixture('e1.ru',`
    <header><div class="target" data-test="header-adv-logo">${ad}</div>
      <div data-test="header-adv-logo">${ad}${news}</div></header>
    <footer><ul class="footerLogos_demo"><li class="target">${ad}</li>
      <li class="keep"><a href="/">${img}</a></li></ul></footer>
    <div data-test="themes-line"><div>
      <div class="target"><div><a href="https://yandex.ru/adfox/demo" target="_blank">Акция</a></div></div>
      <div><div>${news}</div></div></div></div>
    <aside><section class="target"><a href="https://love.e1.ru/">Встречи</a><div class="loveBlock_demo">Анкеты</div></section></aside>
    <div class="target benefitsBlock_demo"><div class="promocodeCardsList_demo"><a href="/kupony/demo" class="promocodeCard_demo">Код</a></div></div>
    <article><h1 id="article-title" class="keep">Читать</h1>
      <div data-article-content><p class="keep">Начало</p>
        <div data-creative="inread-1" class="target"><div class="creativeContainer_demo"><h1>Акция</h1></div></div>
        <div data-creative="mixed"><div class="creativeBox_demo">${news}<video class="keep" controls></video></div></div>
      </div><div class="my-8 target">${slot}</div>
      <div class="keep" data-test="comments-block-title">Комментарии</div>
    </article>
    <main><div class="gridContainer">
      <div class="infinity-feed-rsya_demo target">Объявления</div>
      <div class="infinity-feed-rsya_demo">${news}</div>
    </div></main>`,async(p,r)=>{
      assert.equal(r.lostControls,0);
      assert.equal(await p.locator('.target:visible').count(),0);
      assert.equal(await p.locator('.keep:visible').count(),9);
    });
});

test('E1 only counts reachable links as available beside the sticky header',async()=>{
  await fixture('e1.ru',`
    <header><div class="sticky_demo" style="position:fixed;inset:0 0 auto;height:56px;z-index:1"></div></header>
    <a href="/text/example/" style="position:absolute;left:0;top:48px;width:180px;height:15px">Новость</a>`,async(p,r,site)=>{
    const cover=height=>compare(p,site,[{id:'demo',selector:'.sticky_demo',style:'height:'+height+'px',
      css:'.sticky_demo {height:'+height+'px !important}'}]);
    assert.equal((await cover(57)).covered,0);
    const blocked=await cover(75);
    assert.equal(blocked.covered,1);
    assert.equal(blocked.status,'review');
  });
});

test('E1 rechecks footer links below the sticky bar and restores the scroll position',async()=>{
  await fixture('e1.ru',`
    <header><div class="sticky_demo" style="position:fixed;inset:0 0 auto;height:1px;z-index:1"></div></header>
    <footer><a href="/text/story" style="position:absolute;top:740px;height:20px">Новость</a></footer>`,async(p,r,site)=>{
    await p.evaluate(()=>scrollTo(0,720));
    const cover=height=>compare(p,site,[{id:'bar',selector:'.sticky_demo',style:'height:'+height,
      css:'.sticky_demo {height:'+height+' !important}'}]);
    assert.equal((await cover('56px')).covered,0);
    assert.equal(await p.evaluate(()=>scrollY),720);
    assert.equal((await cover('100vh')).covered,1);
    assert.equal(await p.evaluate(()=>scrollY),720);
  });
});

test('E1 uses freed columns, leaves consent available and preserves unrelated popups',async()=>{
  const slot='<div class="inline-adv-slot gridOneThirdLaptop"><div data-creative="test"><div class="creativeBox_demo">Реклама</div></div></div>';
  await fixture('e1.ru',`
    <style>
      .gridContainer{display:grid;grid-template-columns:repeat(6,100px)}
      .gridTwoThirdLaptop{grid-column:span 4}.gridOneThirdLaptop{grid-column:span 2}
      article{max-width:380px}.notify-messages-popups{position:fixed}
    </style>
    <main><div class="gridContainer">
      <div class="gridTwoThirdLaptop"><div><article>Материал</article></div></div>${slot}
      <div class="gridOneThirdLaptop">Карточка</div><div class="gridOneThirdLaptop">Карточка</div>${slot}
      <div class="gridOneThirdLaptop">Другое</div>
    </div></main>
    <div class="notify-messages-popups"><p><a href="/cookie-policy/">Cookie</a></p><div><button>ОК</button></div></div>
    <div class="notify-messages-popups" role="alert"><form><button>Войти</button></form></div>`,async(p,r)=>{
      assert.equal(r.status,'ok');
      assert.deepEqual(await p.locator('article,.gridOneThirdLaptop:visible').evaluateAll(els=>els.map(e=>e.offsetWidth)),[600,300,300,200]);
      assert.deepEqual(await p.locator('.notify-messages-popups').evaluateAll(els=>els.map(e=>getComputedStyle(e).position)),['static','fixed']);
      assert.equal(await p.locator('.notify-messages-popups button:visible').count(),2);
    });
});

const e1News='<div class="w-100 gridOneThirdLaptop"><article><a href="/text/story">Новость</a></article></div>';
const e1Wide='<div class="gridTwoThirdLaptop">Подборка</div>';
const e1Halves='<div class="gridHalfLaptop">Обзор</div>'.repeat(2);
const e1Rows=`<style>
  .gridContainer{display:grid;grid-template-columns:repeat(6,1fr);width:960px;gap:16px 12px}
  .gridOneThirdLaptop{grid-column:span 2}.gridTwoThirdLaptop{grid-column:span 4}.gridHalfLaptop{grid-column:span 3}
</style><main><div class="gridContainer">${e1News+e1Wide+e1Wide+e1News+e1News.repeat(2)+e1Halves+e1News.repeat(3)}</div></main>`;
const e1Poll=`<style>
  .poll{position:relative;width:450px;height:368px;text-align:center}
  .mainLink_demo{display:block;height:100%}
  .textBox_demo{display:flex;flex-direction:column;align-items:center;position:absolute;inset:0;top:160px;bottom:auto}
  .title_demo{line-height:24px}.content_demo{margin-top:16px}
  .uiButton_demo{display:block;line-height:40px}
</style><main><div class="gridContainer"><div class="poll gridOneThirdLaptop">
  <a class="mainLink_demo" href="/text/poll">Опрос</a>
  <div class="textBox_demo"><a class="title_demo" href="/text/poll">Вопрос</a>
    <div class="content_demo"><a class="uiButton_demo" href="/text/poll">Перейти к опросу</a></div>
  </div>
</div></div></main>`;

test('E1 fills only the orphaned pair when another filter removes the slots',async()=>{
  await fixture('e1.ru',e1Rows,async(p,r)=>{
    assert.equal(r.status,'ok');
    const rows=p.locator('main .gridContainer > div');
    const widths=()=>rows.evaluateAll(ns=>ns.map(n=>n.offsetWidth));
    assert.deepEqual(await widths(),[312,636,636,312,474,474,474,474,312,312,312]);
    const left=await rows.nth(4).boundingBox(),right=await rows.nth(5).boundingBox();
    assert.equal(left.y,right.y);
    assert.equal(right.x-left.x-left.width,12);
    for(const link of await rows.locator('a').all()) await link.click({trial:true,timeout:2000});
    // A third story arriving late must restore thirds. A regular full row
    // following a one-third / two-thirds row must never be split either.
    await rows.nth(5).evaluate(n=>n.after(n.cloneNode(true)));
    assert.deepEqual((await widths()).slice(4,7),[312,312,312]);
    await rows.nth(2).evaluate(n=>n.remove());
    await rows.nth(2).evaluate(n=>n.remove());
    assert.deepEqual((await widths()).slice(2,5),[312,312,312]);
  },{width:1120,height:810});
});

test('E1 poll headline fills the gap without moving the title or covering the action',async()=>{
  await fixture('e1.ru',e1Poll,async(p,r)=>{
    assert.equal(r.status,'ok');
    const poll=p.locator('.poll');
    for(const width of [450,288]){
      await poll.evaluate((el,w)=>{
        el.style.width=w+'px';
        el.querySelector('.title_demo').innerHTML=w===288?'Вторая<br>строка':'Вопрос';
      },width);
      const measure=await poll.evaluate(el=>{
        const title=el.querySelector('.title_demo'),action=el.querySelector('.uiButton_demo');
        const box=node=>{const {x,y,width,height}=node.getBoundingClientRect();return [x,y,width,height]};
        const range=document.createRange();
        range.selectNodeContents(title);
        const text=box(range),button=box(action),card=box(el);
        const point=(x,y)=>document.elementFromPoint(x,y)?.closest('a');
        const gap=[1,8,16].every(d=>[1,card[2]/2,card[2]-1].every(x=>point(card[0]+x,button[1]-d)===title));
        const center=point(card[0]+card[2]/2,card[1]+card[3]/2)===title;
        const buttonTop=point(button[0]+button[2]/2,button[1]+1)===action;
        // Unmatch only the filter. The fixture positions the card via .poll.
        el.classList.remove('gridOneThirdLaptop');
        const unchanged=JSON.stringify([text,button])===JSON.stringify([box(range),box(action)]);
        el.classList.add('gridOneThirdLaptop');
        return {gap,center,buttonTop,unchanged};
      });
      assert.deepEqual(measure,{gap:true,center:true,buttonTop:true,unchanged:true});
    }
    await p.locator('.uiButton_demo').click({trial:true,timeout:2000});
    await p.locator('.content_demo').evaluate(el=>el.innerHTML='<a href="/author">Автор</a>');
    assert.equal(await p.locator('.title_demo').evaluate(el=>getComputedStyle(el).paddingBottom),'0px');
    await p.getByText('Автор',{exact:true}).click({trial:true,timeout:2000});
  });
});

test('E1 suppresses the ad before its timer ends, restores scrolling and respects real modals',async()=>{
  const page=await browser.newPage();
  try {
    const active=rulesForHost(rules,'e1.ru');
    const site=sites.find(s=>s.domain==='e1.ru');
    await page.setContent(`
      <body style="overflow: hidden; min-height: 3200px">
      <main data-page><div data-creative="fullscreen"></div><div data-creative="flyroll"></div></main>
      <article><h1 id="article-title">Заголовок</h1>${'Текст '.repeat(30)}</article>
      <div class="csr-uniq-demo" style="position:fixed;inset:0">
        <div class="csr-uniq-demo" id="faDemo"><div></div><div class="csr-uniq-demo"></div></div>
      </div>
      <div id="moevideo"></div><dialog>Настройки</dialog></body>`);
    await page.evaluate(()=>{
      const timer=document.querySelector('#faDemo > div').attachShadow({mode:'closed'});
      timer.innerHTML='<div data-fullscreen-element="close-timer">5</div>';
      document.querySelector('#moevideo').attachShadow({mode:'open'}).innerHTML='<iframe style="position:fixed;bottom:0"></iframe>';
      document.body.addEventListener('click',()=>document.body.dataset.clicked='yes');
    });
    const result=await compare(page,site,active);
    assert.equal(result.status,'ok');
    assert.equal(result.signalsBefore,1);
    assert.equal(result.signalsAfter,0);
    assert.equal(await scrollWithRules(page,active,500,0,true),'moved');
    assert.equal(await scrollWithRules(page,active,-500,0,true),'moved');
    await page.addStyleTag({content:active.map(r=>r.css).join('\n')});
    assert.equal(await page.locator('body > .csr-uniq-demo').isVisible(),false);
    assert.equal(await page.locator('body').getAttribute('data-clicked'),null);
    await page.locator('dialog').evaluate(el=>el.showModal());
    assert.equal(await page.locator('dialog').isVisible(),true);
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
    await page.locator('dialog').evaluate(el=>el.close());
    await page.locator('[data-creative="fullscreen"]').evaluate(el=>el.remove());
    assert.equal(await page.locator('body > .csr-uniq-demo').isVisible(),true);
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
  } finally {await page.close()}
});

test('Gazeta allows the intermediate GET only in transit, never as the article destination',()=>{
  const site=sites.find(s=>s.domain==='gazeta.ru');
  const transit='https://id.sber.ru/';
  assert.ok(allowedNavigation(site,transit,'GET'));
  assert.ok(!validDestination(site,transit));
  assert.ok(!allowedNavigation(site,transit,'POST'));
  assert.ok(!allowedNavigation({domain:'example.org'},transit,'GET'));
  for (const url of ['http://id.sber.ru/','https://id.sber.ru.example.org/','https://id.sber.ru:8443/'])
    assert.ok(!allowedNavigation(site,url,'GET'));
});

test('Gazeta hides the empty slot and late RTB banner while keeping the sidebar links',async()=>{
  const url='https://www.gazeta.ru/society/2025/01/10/long-12345678.shtml';
  await fixture('gazeta.ru',`
    <style>.row{display:grid;grid-template-columns:1fr 300px;gap:16px}
      article{min-height:620px}#adfox_btf_mid{min-height:250px}</style>
    <a class="b_ear m_cmn" href="${url}?ref=demo">Читать статью</a>
    <section class="_s_added_article"><div class="row">
      <article class="b_article"><div class="b_article-text"><p>Текст статьи</p></div></article>
      <aside class="b_aside"><div class="_sticky">
        <div id="adfox_btf_mid"></div>
        <div class="b_exchange"><a href="/news/">Ещё новости</a></div>
      </div></aside>
    </div></section>`,async(p,r,site)=>{
    assert.equal(await nextPage(p,site),url);
    assert.equal(r.status,'ok');
    assert.deepEqual([r.signalsBefore,r.signalsAfter,r.lostControls],[1,0,0]);
    assert.deepEqual(Object.values(r.unique),[1]);
    const slot=p.locator('#adfox_btf_mid');
    assert.equal(await slot.isVisible(),false);
    await slot.evaluate(el=>el.innerHTML='<div id="yandex_rtb_demo"><div></div></div>');
    assert.equal(await slot.isVisible(),false);
    const aside=await p.locator('aside').boundingBox();
    assert.equal(aside.width,300);
    assert.equal(aside.height,620);
    assert.equal((await p.locator('.b_exchange').boundingBox()).y,aside.y);
    await p.getByRole('link',{name:'Ещё новости'}).click({trial:true});
    assert.equal(await scrollWithRules(p,[],800,0,true),'moved');
    assert.equal(await scrollWithRules(p,[],-800,0,true),'moved');
  });
});

test('Gazeta removes only reserved height around the home link and still flags a stuck gap',async()=>{
  await fixture('gazeta.ru',`
    <style>#adfox_btf_mid{min-height:250px}#adfox_btf_mid a{display:block;height:19px}</style>
    <a class="b_ear" href="/news/123.shtml">Главная новость</a>
    <section class="_s_added_article"><aside class="b_aside"><div class="_sticky">
      <div id="adfox_btf_mid"><a href="/">Наши материалы</a></div>
    </div></aside></section>`,async(p,r,site)=>{
    assert.equal(r.status,'ok');
    assert.deepEqual([r.signalsBefore,r.signalsAfter,r.lostControls],[1,0,0]);
    assert.deepEqual(Object.values(r.styleEffects),[1]);
    const slot=p.locator('#adfox_btf_mid');
    assert.equal((await slot.boundingBox()).height,19);
    await p.getByRole('link',{name:'Наши материалы'}).click({trial:true});
    await slot.evaluate(el=>el.style.height='250px');
    assert.equal((await compare(p,site,[])).status,'review');
    await slot.evaluate(el=>{el.style.height='';el.firstElementChild.href='/news/'});
    assert.equal((await slot.boundingBox()).height,250);
  });
});

test('Gazeta preserves mixed content, editorial links and slots outside the appended article',async()=>{
  await fixture('gazeta.ru',`
    <a class="b_ear" href="/news/123.shtml">Главная новость</a>
    <aside class="b_aside"><div class="_sticky"><div id="adfox_btf_mid" style="min-height:250px">
      <div id="yandex_rtb_demo"></div></div></div></aside>`,async(p)=>{
    const slot=p.locator('#adfox_btf_mid');
    assert.equal(await slot.isVisible(),true);
    await slot.evaluate(el=>{
      el.insertAdjacentHTML('beforeend','<article>Партнёрский материал</article>');
      el.closest('aside').parentElement.classList.add('_s_added_article');
    });
    assert.equal(await p.locator('article').isVisible(),true);
    await slot.evaluate(el=>el.innerHTML='<div id="yandex_rtb_demo"><a href="/news/">Новости</a></div>');
    await p.getByRole('link',{name:'Новости',exact:true}).click({trial:true});
  });
});

test('Kommersant hides only a standalone marked picture above the article',async()=>{
  const promo='<a class="k-link" href="https://example.org/?erid=demo"><div><picture>Баннер</picture></div></a>';
  const mark='<span class="mark">Реклама</span>';
  const block=(html,kind='keep')=>`<div class="doc-branding ${kind}"><div class="doc-branding__inner">${html}</div></div>`;
  await fixture('kommersant.ru',[
    block(promo+mark,'target'),
    block(promo.replace('?erid','?src=header&amp;erid')+mark,'target'),
    block(promo.replace('https://example.org/','/doc/123/')+mark),
    block(promo.replace('erid','offerId')+mark),
    block(promo),
    block(promo.replace('<picture>Баннер</picture>','<article>Партнёрский материал</article>')+mark),
    block(promo+mark+'<a href="/doc/456/">Материал</a>'),
    block(promo.replace('Баннер','Баннер<form><input></form>')+mark),
  ].join(''),async(p,r)=>{
    assert.equal(await p.locator('.target:visible').count(),0);
    assert.equal(await p.locator('.keep:visible').count(),6);
    assert.equal(await p.locator('.keep .mark:visible').count(),5);
    assert.deepEqual(Object.values(r.unique).filter(Boolean),[2]);
    assert.equal(r.lostControls,0);
  });
});

test('Kommersant keeps navigation, news, mixed banners and unmarked partner links',async()=>{
  const banner='<div class="adv_banner" data-adfox-area-id="sample"><div class="bw-slot">Баннер</div></div>';
  const logo='<img class="k-footer__partner-logo" alt="Партнёр" width="60" height="30">';
  const ad='<a aria-label="Реклама">Промо</a>';
  await fixture('kommersant.ru',`
    <div class="layout-root">
      <section class="superbranding target">${banner}</section>
      <div class="top-banners target"><div>${banner}</div></div>
      <div class="top-banners">${banner}<nav class="keep">Меню</nav><article class="keep">Новость</article></div>
      <header class="k-header"><div class="header-b target">${ad}</div>
        <div class="header-b">${ad}<input class="keep" type="search"></div>
      </header>
      <header class="k-compact-header"><div class="header-b target">${ad}</div></header>
      <ul>
        <li class="recent-news-slot target">${banner}</li>
        <li class="sticky-banner target">${banner}</li>
        <li class="thematic-aside-slot target">${banner.replace('Баннер','<article>Промо</article>')}</li>
        <li class="recent-news-slot">${banner}<a href="/doc/" class="keep">Статья</a></li>
        <li class="sticky-banner keep">${banner.replace('data-adfox-area-id','data-section')}</li>
      </ul>
      <div class="doc-aside-banner-stack__item target">${banner}</div>
      <div class="doc-inline-stretch target">${banner}</div>
      <div class="doc-inline-video target">${banner}</div>
      <div class="doc-inline-video">${banner}<video class="keep" controls></video></div>
      <div class="doc-inline-stretch">${banner}<p class="keep">Текст статьи</p></div>
      <div class="doc-body__content"><div class="doc-body__bottom-banner adv_banner target"><div class="bw-slot">Баннер</div></div></div>
      <main class="main"><div class="doc-center-banner-slot target"><div class="content">${banner}</div></div></main>
      <div class="doc-main">
        <div class="doc-center-banner-slot target"><div class="main-content"><section class="main-content-section"><div class="content">${banner}</div></section></div></div>
        <div class="doc-center-banner-slot"><div class="main-content"><section class="main-content-section"><div class="content">${banner}</div></section><article class="keep">Материал</article></div></div>
        <div class="doc-center-banner-slot keep">${banner.replace('data-adfox-area-id','data-section')}</div>
      </div>
      <footer class="k-footer__partners">
        <a class="k-footer__partner-link target" href="/ad?erid=test">${logo}</a>
        <a class="k-footer__partner-link keep" href="/info">${logo}</a>
        <a class="k-footer__partner-link keep" href="/info?offerId=test">${logo}</a>
      </footer>
    </div>`,async(p,r)=>{
      assert.equal(await p.locator('.target:visible').count(),0);
      assert.equal(await p.locator('.keep:visible').count(),11);
      assert.deepEqual(Object.values(r.unique).sort(),[0,1,1,2,4,6]);
      assert.equal(r.lostControls,0);
    });
});
test('Domclick keeps navigation and unmarked links under the new banner',async()=>{
  const ad='<a class="TemplateBanner-link--demo" href="/promo?ref=demo&amp;erid=test">Реклама</a>';
  const slot=content=>'<div class="TemplateBanner-templateBanner--demo">'+content+'</div>';
  const nav='<nav><a href="/buy">Купить</a></nav>';
  const form='<form><input type="search"></form>';
  await fixture('domclick.ru',`<header>
    ${slot(ad)}${nav}
    ${slot(ad.replace('erid=', 'offerId='))}
    ${slot(ad+nav)}${slot(ad+form)}${slot(ad+'<a href="/card/sale__flat__1">Объект</a>')}
  </header>${slot(ad)}`,async(p,r)=>{
    assert.equal(await p.locator('header > div').first().isVisible(),false);
    assert.equal(await p.locator('header > div:visible').count(),4);
    assert.equal(await p.locator('body > div:visible').count(),1);
    assert.equal(await p.locator('header nav a:visible').count(),2);
    assert.equal(await p.locator('header input:visible').count(),1);
    assert.equal(r.lostControls,0);
    assert.equal(r.overflow,0);
    assert.equal(Object.values(r.unique).filter(Boolean).length,1);
  });
});
test('Sports.ru keeps match scores, editorial cards, comments and mixed slots',async()=>{
  const banner='<div class="ad-slot" data-banner-type="top"><div class="ad-root-view ad-root-view--visible"><a href="/promo">Баннер</a></div></div>';
  const score='<span class="match-card-score keep">2 – 1</span>';
  await fixture('sports.ru',`
    <div class="post-layout__branding target">${banner}<div class="ad-slot"></div></div>
    <div class="frame frame__right-first target">${banner}</div>
    <div class="frame frame__right-rotate">${banner}<p class="keep">Текст</p></div>
    <div class="post-layout__branding">${banner}<button class="keep">Действие</button></div>
    <ad-slot class="target">${banner}</ad-slot>
    <ad-slot class="target">${banner.replace('top','right-first')}</ad-slot>
    <ad-slot>${banner}${score}</ad-slot>
    <ad-slot>${banner.replace('Баннер',score)}</ad-slot>
    <ad-slot class="keep">${banner.replace('ad-root-view--visible','pending')}</ad-slot>
    <ad-slot class="keep">${banner.replace('data-banner-type','data-section')}</ad-slot>
    <ad-slot>${banner}<nav class="keep"><a href="/matches">Матчи</a></nav></ad-slot>
    <article class="material-list__item keep"><a class="material-list__title-link" href="/post">Новость</a>
      <a class="comment-count keep" href="/comments/">Обсуждение</a></article>`,async(p,r)=>{
      assert.equal(await p.locator('.target:visible').count(),0);
      assert.equal(await p.locator('.keep:visible').count(),9);
      assert.deepEqual(Object.values(r.unique),[4,0]);
      assert.equal(r.lostControls,0);
    });
});
const vkGap='<div class="gap"></div>';
const vkSlide='<a href="/app42"><img alt="Игра"><span class="GamesHeroBanner__contentContainer--demo">Баннер</span></a>';
const vkFeatured='<div><div id="apps_featured_banner">'+vkSlide+'</div></div>';

test('VK keeps the ad dashboard, posts, clips and menu neighbours',async()=>{
  const browserLink='<a href="//yandex.ru/project/browser/example"><img alt="Браузер"></a>';
  await fixture('vk.ru',`<nav><ul>
    <li id="l_ads"><a href="//ads.vk.ru/">Реклама</a></li>
    <li id="l_invite_menu_promo">${browserLink}</li>
    <li><a href="/feed">Лента</a></li></ul></nav>
    <div id="spa_layout_content"><article data-post-id="demo">
      <a href="/wall">Партнёрский материал</a>${browserLink}${vkSlide}
      <video controls></video></article></div>`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.equal(r.signalsBefore,1);
    assert.equal(r.signalsAfter,0);
    assert.equal(await p.locator('#l_invite_menu_promo').isVisible(),false);
    assert.equal(await p.locator('article a:visible').count(),3);
    assert.equal(await p.locator('video').isVisible(),true);
    await p.locator('#l_ads a').click({trial:true});
    await p.locator('#l_invite_menu_promo').evaluate(n=>n.insertAdjacentHTML('beforeend','<button>Настройки</button>'));
    assert.equal(await p.getByRole('button',{name:'Настройки'}).isVisible(),true);
  });
});

test('VK Services removes only the carousel in both catalog layouts',async()=>{
  for(const modern of [true,false]){
    const title='<a href="/services">Каталог</a>';
    const top=modern ? title+vkGap+'<section>'+vkFeatured+'</section>'+vkGap :
      '<section>'+title+'<div><div id="apps_featured_banner"><div id="apps_featured_slider">'+vkSlide+'</div></div></div></section>'+vkGap;
    await fixture('vk.ru',`<style>.gap{height:16px}</style>
      <div id="spa_layout_content"><div ${modern?'id="mini-apps-catalog"':''}>
        ${top}<section><a href="/app7">Сервис</a></section>
      </div></div>`,async(p,r)=>{
      assert.equal(r.status,'ok');
      assert.equal(r.signalsAfter,0);
      assert.equal(await p.locator('#apps_featured_banner').isVisible(),false);
      assert.equal(await p.locator('.gap:visible').count(),1);
      assert.equal(await p.locator('#spa_layout_content a:visible').count(),2);
      await p.locator('#apps_featured_banner').evaluate(n=>n.insertAdjacentHTML('beforeend','<input type="search">'));
      assert.equal(await p.locator('#apps_featured_banner input').isVisible(),true);
      assert.equal(await p.locator('.gap:visible').count(),modern?2:1);
    });
  }
});

for(const width of [1500,1120]) test('VK Games preserves the installed column, rows and scrolling at '+width,async()=>{
  const banner='<a href="/game"><section class="PromoBannerSection__banner--demo"><button class="vkuiButton__appearanceOverlay">Играть</button></section></a>';
  const featured='<section class="FeaturedGameSection__container--demo"><div><a class="vkuiButton__host" href="/game">Играть</a></div></section>';
  const cards='<section class="games"><a href="/app1">Игра</a></section>';
  const catalog='<div class="GamesWindowVirtualizer__container--demo">'+cards.repeat(12)+'</div>';
  const row='<div class="row"><div class="CatalogPage__installed--demo"><div><div class="tiles">'+
    '<a href="/app1">Запустить</a>'.repeat(4)+'</div></div></div><div class="slider">'+vkSlide+'</div></div>';
  await fixture('vk.ru',`<style>
    .row,.tiles{display:flex}.row{width:912px;gap:16px;align-items:start}
    .CatalogPage__installed--demo{display:flex;flex-direction:column;flex:auto;min-width:0}
    .CatalogPage__installed--demo>div{flex:1 1 0px;min-height:100%;padding:8px}
    .tiles{height:100%;gap:8px}.tiles a{height:92px;flex:1}
    .slider{flex:none;width:550px;height:309px}.games{height:192px}.gap{height:16px}
    section,.row{position:relative;background:white}
  </style><div id="spa_layout_content"><div id="catalog">${[row,banner,cards,featured,catalog,banner].join(vkGap)}</div>
    <aside>${banner}</aside></div>`,async(p,r,site)=>{
    const active=rulesForHost(rules,site.domain);
    assert.equal(r.lostControls,0);
    assert.equal(r.covered,0);
    assert.equal(r.overflow,0);
    assert.equal(r.styleEffects[active.find(x=>x.style).id],1);
    assert.deepEqual(Object.values(r.unique).filter(Boolean).sort(),[1,1,2,2]);
    assert.equal(await p.locator('#catalog .gap:visible').count(),3);
    assert.equal(await p.locator('aside button').isVisible(),true);
    assert.equal(await p.locator('.tiles').evaluate(el=>el.offsetWidth),896);
    for(const link of await p.locator('.tiles a').all()) await link.click({trial:true,timeout:2000});
    const games=p.locator('.games a:visible');
    assert.equal(await games.count(),13);
    await games.last().scrollIntoViewIfNeeded();
    assert.ok(await p.evaluate(()=>scrollY>0));
    await p.evaluate(()=>scrollTo(0,0));
    assert.equal(await p.evaluate(()=>scrollY),0);
    await p.locator('.slider').evaluate(n=>n.insertAdjacentHTML('beforeend','<article data-post-id="test">Публикация</article>'));
    assert.equal(await p.locator('.slider article').isVisible(),true);
    assert.equal(await p.locator('.tiles').evaluate(el=>getComputedStyle(el.parentElement).flexBasis),'0px');
    await p.locator('[class*="GamesWindowVirtualizer"]').evaluate(n=>n.remove());
    assert.equal(await p.locator('#catalog button:visible').count(),0);
  },{width,height:width===1500?1000:810});
});

test('VK layout correction is restricted to the installed games next to the banner',()=>{
  const raw=readFileSync('filter.txt','utf8');
  const line=raw.split(/\r?\n/).find(x=>x.startsWith('vk.ru#$#'));
  for(const unsafe of [line.replace('vk.ru','ok.ru'),line.replace('auto','0px'),line.replace('div:only-child','div')])
    assert.throws(()=>load(raw.replace(line,unsafe)),/Review new CSS declarations/);
});

test('Mail hides loaded banners and keeps search, news and mixed widgets',async()=>{
  const ad='<div class="mailru-visibility-check"><span>Реклама</span></div>';
  const side='<div class="tgbv-wrapper__trap">'+ad+'</div>';
  const top='<div class="tgb-wrapper__container">'+ad+'</div>';
  await fixture('mail.ru',`
    <div class="widget__container target"><div>${side}</div></div>
    <div class="tgb-wrapper__trap target">${top}</div>
    <div class="widget__container"><div>${side}<article class="keep">Новость</article></div></div>
    <div class="tgb-wrapper__trap">${top}<form><input name="q" class="keep"></form></div>
    <div class="widget__container keep">Почта</div>
    <div class="tgb-wrapper__trap keep">Сервисы</div>`,async(p,r)=>{
      assert.equal(await p.locator('.target:visible').count(),0);
      assert.equal(await p.locator('.keep:visible').count(),4);
      assert.deepEqual(Object.values(r.unique),[1,1]);
      assert.equal(r.lostControls,0);
    });
});
test('Mail app hides the extra space badge without hiding the service or its neighbours',async()=>{
  const badge='<img class="item-promo" width="26" height="12" alt="+ГБ">';
  await fixture('app.mail.ru',`
    <nav><a class="sidebar-nav-item" href="/mailspace/"><span class="sidebar-nav-item-content">Mail Space</span>${badge}</a>
    <a class="sidebar-nav-item" href="/mail/">Почта <span>3</span>${badge}</a></nav>
    <a href="/mailspace/">Ссылка вне панели${badge}</a><iframe title="Почта"></iframe>`,async(p,r,site)=>{
    assert.ok(site.manual && !site.pages);
    const link=p.getByRole('link',{name:'Mail Space',exact:true});
    assert.equal(r.lostControls,0);
    assert.equal(r.signalsAfter,0);
    assert.equal(await p.locator('img.item-promo:visible').count(),2);
    assert.equal(await p.locator('iframe').isVisible(),true);
    await link.click({trial:true,timeout:2000});
    await link.evaluate((el,html)=>el.insertAdjacentHTML('beforeend',html),badge);
    assert.equal(await link.locator('img:visible').count(),0);
    assert.equal(await p.getByText('3',{exact:true}).isVisible(),true);
    const rule=rules.find(x=>x.domains.includes(site.domain));
    assert.equal(r.unique[rule.id],1);
  });
});

for (const viewport of [{width:1500,height:1000},{width:1120,height:810}])
test('Mail inbox keeps folders and scrolling when the cloud offer loads at '+viewport.width,async()=>{
  const short=viewport.width===1120;
  const href='https://r.mail.ru/example';
  const offer=short ? `<a href="${href}"><div class="themes-widget-cloudy__button">+ГБ</div></a>` :
    `<div class="themes-widget-cloudy__container">Место в Облаке <a class="themes-widget-cloudy__button" href="${href}">Получить</a></div>`;
  const widget=content=>`<div class="themes-widget"><span class="themes-widget__content"><div class="themes-widget-cloudy">${content}</div></span></div>`;
  await fixture('e.mail.ru',`
    <style>
      .inbox{display:flex;height:410px}.sidebar_widget{display:flex;flex-direction:column;width:220px}
      .nav-folders{flex:1}.themes-widget-cloudy{height:${short?56:114}px}
      .dataset__items{flex:1;overflow:auto}.llc{display:block;height:48px}
    </style>
    <input class="search-panel" type="search"><div class="inbox">
      <aside class="sidebar_widget"><button class="compose-button">Написать</button>
        <nav class="nav-folders"><a href="/folder">Папка</a></nav>
        <a class="widget__link" href="/contacts">Контакты</a><button class="settings">Настройки</button>
        <div id="offer">${widget(offer)}</div>
      </aside>
      <div class="dataset__items">${'<a class="llc" href="/example">Место в Облаке бесплатно</a>'.repeat(70)}</div>
    </div>
    <div class="sidebar_widget" id="quota">${widget('<a href="/storage">Занято 1 ГБ</a>')}</div>
    <div id="outside">${widget(offer)}</div>`,async(p,r,site)=>{
    assert.ok(site.manual && !site.pages);
    assert.equal(r.lostControls,0);
    assert.equal(r.signalsAfter,0);
    assert.equal(r.unique[rules.find(x=>x.domains.includes(site.domain)).id],1);
    const slot=p.locator('#offer'), list=p.locator('.dataset__items');
    assert.equal(await slot.evaluate(el=>el.offsetHeight),0);
    assert.equal(await p.locator('#outside .themes-widget, #quota .themes-widget').filter({visible:true}).count(),2);
    assert.equal(await list.locator('a.llc:visible').count(),70);
    const top=()=>p.locator('.settings').evaluate(el=>el.getBoundingClientRect().top);
    const initial=await top();
    await list.evaluate(el=>el.scrollTop=el.scrollHeight);
    assert.ok(await list.evaluate(el=>el.scrollTop>0 && el.lastElementChild.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom));
    await slot.evaluate((el,html)=>el.innerHTML=html,widget(offer));
    assert.equal(await top(),initial);
    assert.equal(await slot.evaluate(el=>el.offsetHeight),0);
    await list.evaluate(el=>el.scrollTop=0);
    assert.equal(await list.evaluate(el=>el.scrollTop),0);
    for (const selector of ['.compose-button','.settings','.nav-folders a','.search-panel','a.llc:first-child'])
      await p.locator(selector).click({trial:true,timeout:2000});
    await slot.locator('.themes-widget-cloudy').evaluate(el=>el.insertAdjacentHTML('beforeend','<a href="/storage">Управление квотой</a>'));
    assert.equal(await slot.getByRole('link',{name:'Управление квотой'}).isVisible(),true);
  },viewport);
});

test('Pikabu collapses branding without hiding the navigation, story or comments',async()=>{
  const bg='<div id="adfox_top"><div class="adfox-banner-background" style="height:200px">Баннер</div></div>';
  await fixture('pikabu.ru',`
    <header class="header_with-ads">
      <div class="ads-placeholder external_branding">${bg}</div>
      <div class="header__wrapper" style="height:64px">
        <div class="header-right-menu">
          <a class="promo-button" href="https://ads.adfox.ru/example">Промо</a>
          <a class="promo-button keep" href="/stories">Раздел</a>
        </div>
      </div>
    </header>
    <article class="story keep"><h2 class="story__title">Пост</h2>
      <div class="ads-placeholder external_branding keep">${bg.replace('adfox_top','adfox_inside')}</div></article>
    <div class="comments keep">Обсуждение</div>`,async(p,r)=>{
      assert.equal((await p.locator('header').boundingBox()).height,64);
      assert.equal(await p.locator('.keep:visible').count(),4);
      assert.equal(r.lostControls,0);
      assert.deepEqual(Object.values(r.unique).filter(Boolean).sort(),[1,1]);
    });
});
test('Pikabu only collapses dedicated AdFox slots around stories and comments',async()=>{
  const slot=id=>'<div id="adfox_'+id+'">Баннер</div><script></script>';
  const feed=id=>'<div class="story__main story__placeholder">'+slot(id)+'</div>';
  await fixture('pikabu.ru',`
    <div class="sidebar-block sidebar-block_placeholder target">${slot('side')}</div>
    <div class="sidebar-block sidebar-block_placeholder keep">${slot('mixed')}<nav>Меню</nav></div>
    <article class="story target"><div class="story__left"></div>${feed('paid')}</article>
    <article class="story keep">${feed('post')}<div class="story__content">Текст</div></article>
    <div class="page-story">
      <div class="page-story__before-comments">
        <div class="ads-under-post target">${slot('pre')}</div>
        <button class="keep">Ответить</button>
      </div>
      <div class="comments keep">Комментарии</div>
      <div class="page-story__under-comments ads-placeholder target">${slot('postscript')}</div>
    </div>`,async(p,r)=>{
      assert.equal(await p.locator('.target:visible').count(),0);
      assert.equal(await p.locator('.keep:visible').count(),4);
      assert.equal(r.lostControls,0);
      assert.deepEqual(Object.values(r.unique).filter(Boolean).sort(),[1,3]);
    });
});

const pikabuMarker='<img alt="" style="display: none;">';
const pikabuRail=(id,content='',marker=pikabuMarker)=>`<div class="sidebar-block sidebar-block_border">
  <div></div><div><div id="${id}" style="height:402px"><div>${content}</div></div></div>${marker}</div>`;
test('Pikabu detects textless sidebar ads, including late replacements, and preserves mixed widgets',async()=>{
  await fixture('pikabu.ru',`
    <style>.sidebar__inner{display:grid;width:304px;gap:16px}
      .sidebar__inner > div{border:1px solid}</style>
    <aside class="sidebar__inner">
      <button>Войти</button>
      ${pikabuRail('first')}
      <nav class="sidebar-footer"><a href="/rules">Правила</a></nav>
      ${pikabuRail('settings','<form><input></form>')}
      ${pikabuRail('news','<article class="story"><a href="/story/sample">Пост</a></article>')}
      ${pikabuRail('gallery','','<img alt="" src="/photo" style="display: none;">')}
      ${pikabuRail('no-marker','','')}
    </aside>
    <section>${pikabuRail('outside')}</section>`,async(p,r,site)=>{
      const active=rulesForHost(rules,site.domain);
      const [target]=active.filter(rule=>r.unique[rule.id]===1);
      assert.equal(r.signalsBefore,1);
      assert.equal(r.signalsAfter,0);
      assert.ok(target,'the ad must have a single independent match');
      assert.equal(r.lostControls,0);
      const sheet=p.locator('head > style').last();
      await sheet.evaluate(el=>el.sheet.disabled=true);
      const previous=await compare(p,site,active.filter(rule=>rule!==target));
      assert.equal(previous.status,'review');
      assert.equal(previous.signalsAfter,1);
      await sheet.evaluate(el=>el.sheet.disabled=false);
      for(const width of [1500,1120]) {
        await p.setViewportSize({width,height:810});
        await p.locator('#first').evaluate((e,html)=>e.closest('.sidebar-block').outerHTML=html,
          pikabuRail('first','<div><div></div></div><div></div>').replace('402px','562px'));
        assert.equal(await p.locator('#first').isVisible(),false);
        // New placements add empty siblings around the creative, also after a rerender.
        await p.locator('#first').evaluate(el=>{
          el.insertAdjacentHTML('beforebegin','<div></div>');
          el.insertAdjacentHTML('afterend','<div id="spacer"></div>');
        });
        assert.equal(await p.locator('#first').isVisible(),false);
        assert.equal(await p.locator('#settings:visible,#news:visible,#gallery:visible,#no-marker:visible,#outside:visible').count(),5);
        const [button,footer]=await Promise.all(['aside button','.sidebar-footer'].map(q=>p.locator(q).boundingBox()));
        assert.equal(footer.y-button.y-button.height,16);
        await p.locator('.sidebar-footer a').click({trial:true});
        await p.locator('#spacer').evaluate(el=>el.innerHTML='<a href="/rules">Помощь</a>');
        assert.equal(await p.locator('#spacer a').isVisible(),true);
        await p.locator('#spacer').evaluate(el=>el.remove());
        assert.equal(await p.locator('#first').isVisible(),false);
        await p.locator('#first').evaluate(el=>el.insertAdjacentHTML('beforeend','<button>Открыть</button>'));
        assert.equal(await p.locator('#first button').isVisible(),true);
      }
    });
});
const pikabuGame='<article class="sidebar-game"><a class="sidebar-game__header" href="https://games.pikabu.ru">Игры</a><a class="sidebar-game__link" href="https://games.pikabu.ru/game/demo">Играть</a></article>';
const pikabuCoupons='<section><a href="https://promokod.pikabu.ru/">Купоны</a><div class="pkb-coupon-block__host--demo">Скидка</div></section>';
const pikabuCard=(label,extra='',comments=0)=>`<article class="story" data-comments="${comments}">
  <div class="story__main"><header class="story__header"><div class="story__labels">${label}</div>
    <h2 class="story__title">Заголовок</h2></header>
    <div class="story__content">Текст${extra}</div><div class="story__footer">Поделиться</div>
  </div></article>`;
const pikabuSponsor='<a class="story__sponsor">Партнёр</a>';
const pikabuLabel=pikabuSponsor+'<span class="story__sponsor_disclaimer" hidden>Реклама</span>';
const pikabuCookie='<div class="PopoverBase__popover--demo"><div class="Popover__popover--demo"><p><a href="/go/cookie">Cookie</a></p><button>Понятно</button></div></div>';
test('Pikabu keeps all stories, including paid posts without comments',async()=>{
  const discussion='<a href="#comments" class="story__comments-link">Комментарии</a>';
  await fixture('pikabu.ru',`
    <div class="page-story__story">${pikabuCard(pikabuLabel)}</div>
    <div class="stories-feed__container">
      ${pikabuCard(pikabuLabel)}
      ${pikabuCard(pikabuSponsor,'<span class="story__advert-info">Уведомление</span>')}
      ${pikabuCard('')}${pikabuCard(pikabuSponsor)}
      ${pikabuCard(pikabuLabel,discussion)}${pikabuCard(pikabuLabel,'',3)}
      ${pikabuCard(pikabuLabel,'<video controls></video>')}
      ${pikabuCard(pikabuLabel,'<div class="comments">Обсуждение</div>')}
    </div>`,async(p,r)=>{
      assert.equal(r.lostControls,0);
      assert.equal(await p.locator('.page-story__story .story__title:visible').count(),1);
      assert.equal(await p.locator('.stories-feed__container .story__title:visible').count(),8);
      assert.equal(await p.locator('.comments:visible,video:visible,.story__comments-link:visible').count(),3);
      assert.equal(await p.locator('.story').filter({visible:false}).count(),0);
      assert.equal(r.preserved,9);
      const hidden=await compare(p,sites.find(s=>s.domain==='pikabu.ru'),[
        {id:'bad',selector:'.story__sponsor',css:'.story__sponsor{display:none}'}
      ]);
      assert.equal(hidden.status,'regression');
      assert.equal(hidden.lostPreserved,8);
    });
});
test('Pikabu keeps login and sidebar links usable while the one-tap prompt is visible',async()=>{
  await fixture('pikabu.ru',`
    <div id="ya-one-tap-container" class="visible"><iframe src="https://autofill.yandex.ru/suggest"></iframe></div>
    <div class="sidebar sidebar_right" style="position:sticky;top:12px">
      <aside class="sidebar__inner"><div class="sidebar-footer"><a href="/rules">Правила</a></div></aside>
    </div>`,async(p,r)=>{
      assert.equal(r.lostControls,0);
      assert.equal(await p.locator('iframe').isVisible(),true);
      assert.equal(await p.locator('.sidebar-footer a').isVisible(),true);
      const top=()=>p.locator('.sidebar_right').evaluate(n=>getComputedStyle(n).top);
      assert.equal(await top(),'auto');
      await p.locator('#ya-one-tap-container').evaluate(n=>n.classList.remove('visible'));
      assert.equal(await top(),'12px');
    });
});
test('Pikabu handles late games and coupons without losing navigation or paid stories',async()=>{
  const sidebar=`<div class="sidebar-block"><div class="sidebar-block__content">${pikabuGame}</div></div>
    <div class="sidebar-footer"><div class="sidebar-block-links__col">
      <a href="https://promokod.pikabu.ru/demo">Купон</a><a href="/rules">Правила</a></div></div>`;
  await fixture('pikabu.ru',`<aside class="sidebar__inner"></aside>
    <div class="stories-feed__container">${pikabuCard(pikabuLabel)}</div>`,async p=>{
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      await p.mouse.wheel(0,480);
      await p.waitForFunction(()=>scrollY>0);
      await p.locator('.sidebar__inner').evaluate((n,html)=>n.innerHTML=html,sidebar);
      await p.locator('.stories-feed__container').evaluate((n,html)=>n.insertAdjacentHTML('beforeend',html),
        `<div data-v-app>${pikabuCoupons}</div>`);
      await p.mouse.wheel(0,-800);
      await p.waitForFunction(()=>scrollY===0);
      assert.equal(await p.locator('.sidebar-block:visible, .sidebar-footer a[href^="https:"]:visible, [data-v-app]:visible').count(),0);
      assert.equal(await p.locator('.story__title:visible,.story__sponsor:visible').count(),2);
      await p.locator('.sidebar-footer a[href="/rules"]').click({trial:true});
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
    }
  });
});
test('Pikabu preserves other topics, mixed blocks, footer links and cookie choices',async()=>{
  const coupon='<a href="https://promokod.pikabu.ru/shops/demo">Скидка</a>';
  await fixture('pikabu.ru',`
    <header class="header_with-ads">
      <a href="https://yandex.ru/adfox/example"><div>Баннер</div></a>
      <a class="keep" href="/"><div>Главная</div></a>
      <div class="header__main keep">Меню</div>
    </header>
    <div class="page-topic-links">
      <a class="page-topic-links__link_promo" href="https://promokod.pikabu.ru/">Акция</a>
      <a class="page-topic-links__link_promo keep" href="/themes">Темы</a>
    </div>
    <div class="sidebar-footer"><div class="sidebar-block-links__col">${coupon}<a href="/rules" class="keep">Правила</a></div></div>
    <div class="story__content keep">${coupon}</div>
    <aside class="sidebar__inner">
      <div class="sidebar-block"><div class="sidebar-block__content">${pikabuGame}</div></div>
      <div class="sidebar-block keep"><div class="sidebar-block__content">${pikabuGame}<nav>Меню</nav></div></div>
    </aside>
    <div class="stories-feed__container">
      <div data-v-app>${pikabuCoupons}</div>
      <div data-v-app class="keep">${pikabuCoupons}<article>Новость</article></div>
    </div>
    <div id="notice" style="position:fixed;transform:translate(900px,600px)">${pikabuCookie}</div>
    <div id="dialog" style="position:fixed">${pikabuCookie.replace('/go/cookie','/other')}</div>`,async(p,r)=>{
      assert.equal(r.lostControls,0);
      assert.equal(await p.locator('.keep:visible').count(),7);
      assert.equal(await p.locator('header a:visible,.page-topic-links a:visible,.sidebar-footer a:visible').count(),3);
      assert.equal(await p.locator('.story__content a:visible').count(),1);
      assert.equal(await p.locator('.sidebar-block:visible,[data-v-app]:visible').count(),2);
      assert.deepEqual(await p.locator('#notice,#dialog').evaluateAll(ns=>ns.map(n=>getComputedStyle(n).position)),['static','fixed']);
      assert.equal(await p.locator('#notice').evaluate(n=>getComputedStyle(n).transform),'none');
      assert.equal(r.overflow,0);
      assert.equal(await p.locator('#notice button:visible').count(),1);
    });
});
const yaSearch=`<div class="headline"><div class="headline__informers"><a href="/service">Сервисы</a></div></div>
  <div class="search3__wrapper"><form role="search"><textarea name="text"></textarea>
    <button class="search3__button">Найти</button></form></div>`;
const yaFeed=`<section class="feed feed_platform_desktop"><ul class="feed__inner">
  <li class="feed__row"><video muted></video><span class="card-content">Ролик</span></li>
  <li class="feed__row"><a class="post-product-clickout" href="/product?erid=sample">Товар</a></li>
  <li class="feed__row"><div class="advert-card"><div class="advert-card__content" data-id="sample">Реклама</div></div></li>
</ul></section>`;
test('ya.ru hides the entire home feed inside main or after it, including late replacements',async()=>{
  for (const [width,height] of [[1500,1000],[1120,810]]) {
    const inside=width===1500;
    const wrapped=inside ? `<div class="body__feed-wrapper"><div class="rythm-feed">${yaFeed}</div></div>`
      : `<div class="feed-ssr">${yaFeed}</div>`;
    await fixture('ya.ru',`<main>${yaSearch}${inside?wrapped:''}</main>${inside?'':wrapped}`,async(p,r)=>{
      assert.deepEqual([r.status,r.signalsAfter,r.lostControls],['ok',0,0]);
      assert.deepEqual(Object.values(r.unique).filter(Boolean),[1]);
      await p.setViewportSize({width,height});
      const feed=p.locator('section.feed');
      assert.equal(await feed.isVisible(),false);
      await feed.evaluate((el,html)=>{el.outerHTML=html},yaFeed);
      assert.equal(await p.locator('.feed__row:visible').count(),0);
      assert.equal(await p.locator('body').evaluate(n=>n.scrollWidth<=innerWidth),true);
      await p.locator('.headline a').click({trial:true});
      await p.locator('textarea').fill('поиск');
      await p.locator('.search3__button').click({trial:true});
      assert.equal(await p.locator('textarea').inputValue(),'поиск');
      await p.locator('.search3__wrapper').evaluate(el=>el.insertAdjacentHTML('beforeend','<div role="listbox">Подсказка</div>'));
      assert.equal(await p.getByRole('listbox').isVisible(),true);
      assert.equal(await scrollWithRules(p,[],700,0,true),'moved');
      assert.equal(await scrollWithRules(p,[],-1200,0,true),'moved');
      // Outside the search homepage, keep the same feed and all publication links.
      await p.locator('.headline').evaluate(n=>n.remove());
      assert.equal(await feed.isVisible(),true);
      assert.equal(await p.locator('.post-product-clickout').isVisible(),true);
    });
  }
});
test('ya.ru allows a short working search homepage but still detects a gate or missing search',async()=>{
  const page=await browser.newPage();
  const site=sites.find(s=>s.domain==='ya.ru'),active=rulesForHost(rules,site.domain);
  try {
    await page.setContent(`<main>${yaSearch}</main>${yaFeed}`);
    const status=async()=>(await compare(page,site,active)).status;
    assert.equal(await status(),'ok');
    await page.locator('textarea').evaluate(n=>{ n.disabled=true });
    assert.equal(await status(),'unavailable');
    await page.setContent(`<main>${yaSearch}</main>Я не робот`);
    assert.equal(await status(),'unavailable');
    await page.setContent('<main>Ошибка</main>');
    assert.equal(await status(),'unavailable');
  } finally { await page.close() }
});
test('ya.ru keeps search, unrelated lists and ordinary prompts',async()=>{
  const sponsor='<div class="advert-card"><div class="advert-card__content" data-id="sample">Баннер</div></div>';
  const label='<div class="main-home-banner"><span class="ad-mark__mark">Реклама</span></div>';
  const promo='<a href="https://yabs.yandex.ru/example">Скачать</a>';
  await fixture('ya.ru',`
    <main class="body__wrapper">
      ${yaSearch}
      <div class="main-home-banner__wrapper hide">${label}</div>
      <div class="main-home-banner__wrapper">${label}<input name="text" class="keep"></div>
      <ul class="masonry-feed">
        <li class="feed__row keep">${sponsor}</li>
        <li class="feed__row">${sponsor}<div class="card-content keep">Материал</div></li>
        <li class="feed__row keep"><div class="advert-card">Нет рекламного содержимого</div></li>
      </ul>
    </main>
    <div class="Distribution">
      <div class="DistributionPopup hide" role="region">${promo}</div>
      <div class="DistributionPopup keep" role="region"><a href="/help">Помощь</a></div>
      <div class="DistributionPopup keep" role="region">${promo}<form>Настройки</form></div>
    </div>`,async(p,r)=>{
      assert.equal(await p.locator('.hide:visible').count(),0);
      assert.equal(await p.locator('.keep:visible').count(),6);
      assert.deepEqual(Object.values(r.unique).sort(),[0,1,1]);
      assert.equal(r.lostControls,0);
      await p.locator('main').evaluate(e=>e.classList.remove('body__wrapper'));
      assert.equal(await p.locator('.DistributionPopup.hide').isVisible(),true);
    });
});
test('ya.ru keeps separate grids, articles and their labels outside the recommendation feed',async()=>{
  await fixture('ya.ru',`<main>${yaSearch}
    <ul class="feed__inner">
      <li class="feed__row"><a href="/product">Товар</a></li>
      <li class="feed__row"><article><a href="/post">Партнёрский материал</a>Реклама</article></li>
    </ul></main>`,async(p,r)=>{
    assert.equal(r.lostControls,0);
    assert.equal(await p.locator('.feed__row a:visible').count(),2);
    assert.match(await p.locator('article').innerText(),/Реклама/);
    await p.locator('article a').click({trial:true});
  });
});
for (const domain of ['vc.ru','dtf.ru'])
test(domain+' keeps editorial links, comments and mixed feed items',async()=>{
  const paid='<a href="https://booster.osnova.io/a/example">Промо</a>';
  const cabinet='<a href="https://ads.vc.ru/cabinet">Разместить</a>';
  const adfox='<a href="https://yandex.ru/adfox/example">Баннер</a>';
  const entry=content=>'<div class="rotator rotator--limitless">'+content+'</div>';
  await fixture(domain,`
    <div class="supbar supbar--top hide">${adfox}</div>
    <div class="supbar supbar--top">${adfox}<nav class="keep">Навигация</nav></div>
    <div class="content-list">
      ${entry('<article class="sponsored">'+paid+cabinet+'</article>')}
      ${entry(paid+cabinet+'<a class="keep" href="/post">Запись</a>')}
      ${entry(paid+cabinet+'<button class="comments-counter keep">Ответить</button>')}
      ${entry(paid+cabinet+'<a class="comments-counter keep" href="/story#comments">Обсуждение</a>')}
      ${entry('<article class="keep">'+paid+'Текст публикации</article>')}
    </div>`,async(p,r)=>{
      assert.equal(await p.locator('.hide:visible').count(),0);
      assert.equal(await p.locator('.keep:visible').count(),5);
      assert.equal(await p.locator('article.sponsored a:visible').count(),2);
      assert.equal(r.lostControls,0);
      assert.equal(Object.values(r.unique).filter(n=>n===1).length,1);
    });
});
test('vc.ru keeps marked and unmarked special projects and the search field',async()=>{
  const link=path=>'<a class="distribution__link" href="'+path+'">Проект</a>';
  const header=body=>'<div class="distribution header__main-distribution">'+body+'</div>';
  await fixture('vc.ru','<div class="header__main">'+
    header(link('/special/story?erid=test'))+header(link('/special/story'))+
    header(link('/special/story?erid=test')+'<input>')+'</div>',async(p,r)=>{
      assert.equal(await p.locator('.distribution:visible').count(),3);
      assert.equal(await p.locator('.header__main input').isVisible(),true);
      assert.equal(r.lostControls,0);
      assert.deepEqual(Object.values(r.unique),[0,0]);
    });
});
for (const [domain,slot,close] of [
  ['vc.ru','sidebar-plus-ai-promo','sidebar-plus-ai-promo__close'],
  ['dtf.ru','rotator rotator--limitless','banner-close']
]) test(domain+' keeps sidebar widgets and hides only a dedicated ad',async()=>{
  const ad='<div class="'+slot+'"><button class="'+close+'">Закрыть</button>Промо</div>';
  await fixture(domain,`
    <div class="sticky-stack-sidebar-section">
      <div class="hide">${ad}</div>
      <div>${ad}<div class="widget-item keep">Комментарии</div></div>
      <div><div class="${slot} keep">Раздел</div></div>
      <div><div class="widget-item keep">Тренды</div></div>
    </div>
    <div class="keep">${ad}</div>`,async(p,r)=>{
      assert.equal(await p.locator('.hide').isVisible(),false);
      assert.equal(await p.locator('.keep:visible').count(),4);
      assert.equal(r.lostControls,0);
      assert.equal(Object.values(r.unique).filter(n=>n===1).length,1);
    });
});
test('DTF keeps the sidebar slot mounted while the banner loads and rotates',async()=>{
  const ad='<div class="rotator rotator--limitless"><button class="banner-close">Закрыть</button></div>';
  await fixture('dtf.ru',`
    <div class="sticky-stack-sidebar-section">
      <div class="widget-item">Тренды</div>
      <div id="slot">${ad}</div>
      <div class="widget-item"><a href="/comments">Комментарии</a></div>
    </div>`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.deepEqual([r.signalsBefore,r.signalsAfter,r.lostControls],[1,0,0]);
    const slot=p.locator('#slot');
    const state=()=>slot.evaluate(el=>[
      getComputedStyle(el).display,el.offsetHeight,getComputedStyle(el.firstElementChild).display,
      el.nextElementSibling.offsetTop-el.previousElementSibling.offsetTop-el.previousElementSibling.offsetHeight
    ]);
    assert.deepEqual(await state(),['block',0,'none',0]);
    await slot.locator('.rotator').evaluate(el=>el.insertAdjacentHTML('beforeend',
      '<a href="https://booster.osnova.io/a/demo">Промо</a>'));
    assert.deepEqual(await state(),['block',0,'none',0]);
    await slot.evaluate(el=>el.innerHTML='<div><button class="banner-close">Закрыть</button>'+
      '<a href="https://yandex.ru/adfox/demo">Баннер</a></div>');
    assert.deepEqual(await state(),['block',0,'none',0]);
    await p.getByRole('link',{name:'Комментарии'}).click({trial:true});
    await slot.evaluate(el=>el.firstElementChild.insertAdjacentHTML('beforeend','<a href="/news">Новость</a>'));
    await p.getByRole('link',{name:'Новость'}).click({trial:true});
  });
});
test('DTF sidebar rotations retain ordinary links and ads without a close button are left alone',async()=>{
  const close='<button class="banner-close">Закрыть</button>';
  const cabinet='<a href="https://ads.vc.ru/cabinet">Разместить</a>';
  const post='<a href="https://booster.osnova.io/a/sample">Промо</a>';
  const banner='<a href="https://yandex.ru/adfox/sample">Баннер</a>';
  const tile=(name,content)=>'<div class="'+name+'"><div class="rotator rotator--limitless">'+content+'</div></div>';
  await fixture('dtf.ru',`<div class="sticky-stack-sidebar-section">
    ${tile('hide',close+post+cabinet)}
    <div class="hide"><div>${banner+close}</div></div>
    ${tile('keep',close+post+cabinet+'<a href="/news">Новость</a>')}
    ${tile('keep',banner)}
    <div class="keep"><div>${close}Оповещение</div></div>
  </div>`,async(p,r)=>{
    assert.equal(await p.locator('.hide:visible').count(),0);
    assert.equal(await p.locator('.keep:visible').count(),3);
    assert.equal(r.lostControls,0);
    assert.deepEqual(Object.values(r.unique).sort(),[0,2]);
  });
});
test('subscription declares a single four-hour expiry',()=>{
  const raw=readFileSync('filter.txt','utf8');
  const header='! Expires: 4 hours';
  assert.ok(raw.includes(header));
  for (const replacement of ['', '! Expires: 1 day', header+'\n! Expires: 1 day'])
    assert.throws(()=>load(raw.replace(header,replacement)),/Expires/);
});
test('metadata, domain boundaries and scope',()=>{
  assert.equal(scope('notauto.ru','auto.ru'),false);
  assert.equal(scope('www.drom.ru','drom.ru'),true);
  for (const url of ['http://auto.ru/','https://auto.ru.evil.com/','https://auto.ru/?token=x','https://user@auto.ru/'])
    assert.throws(()=>publicUrl(url,{domain:'auto.ru'}));
  const raw=readFileSync('filter.txt','utf8');
  for (const extra of ['##div','auto.ru##main','auto.ru##.ListingCars__aiChatBanner','auto.ru#%#alert(1)','||auto.ru^'])
    assert.throws(()=>load(raw+'\n'+extra));
});
for (const domain of ['market.yandex.ru','market.ya.ru'])
test(domain+' hides only labelled sponsored search galleries after lazy loading',async()=>{
  const card='<a href="/card/product?sponsored=1">Товар</a><span>100 ₽</span><button>В корзину</button>';
  const organic='<div data-auto="searchOrganic">'+card+'</div>';
  const slot=`<div data-auto="searchIncut"><div data-apiary-widget-name="@monetize/IncutConstructor">
    <div data-zone-name="madvIncut" data-auto="Premium">
      <button aria-label="Спонсорские товары, информация">Спонсорские товары</button>
      <div data-zone-name="premiumOffersGallery">${card}</div>
    </div><script type="application/json">{}</script></div></div>`;
  await fixture(domain,`<div data-auto="SerpList" style="display:grid">${organic}${slot}${organic}</div>`,async(p,r)=>{
    assert.deepEqual([r.status,r.signalsBefore,r.signalsAfter,r.lostControls],['ok',1,0,0]);
    assert.deepEqual(Object.values(r.unique).filter(Boolean),[1]);
    const list=p.locator('[data-auto=SerpList]');
    const append=html=>list.evaluate((el,html)=>el.insertAdjacentHTML('beforeend',html),html);
    await append(slot+organic);
    assert.deepEqual(await list.locator('[data-auto=searchIncut]').evaluateAll(ns=>ns.map(n=>n.offsetHeight)),[0,0]);
    assert.equal(await list.locator('a:visible').count(),3);
    assert.equal(await list.getByRole('button',{name:'В корзину'}).count(),3);
    const kept=[slot.replace('Спонсорские товары, информация','Подборка'),
      slot.replace('premiumOffersGallery','recommendations'),slot.replace('Premium','other'),
      ...[organic,'<a href="/guide">Обзор</a>','<form><input></form>','<article>Статья</article>']
        .map(extra=>slot.replace('<script',extra+'<script'))];
    await append(kept.join(''));
    assert.equal(await list.locator('[data-apiary-widget-name="@monetize/IncutConstructor"]:visible').count(),kept.length);
    await list.locator('a[href="/guide"]').click({trial:true});
  });
});
for (const domain of ['market.yandex.ru','market.ya.ru']) test(domain+' preserves products, header and scroll',async()=>{
  const cards=Array.from({length:24},(_,i)=>'<div style="grid-row:'+(1+Math.floor(i/6))+';grid-column:'+(1+i%6)+'">'+
    ([8,17,21].includes(i)?'<div data-zone-name="recomMadv"><button>Реклама</button></div>':'<button id="wishlist-toggle-'+i+'">Товар</button>')+'</div>').join('');
  const header=`<div><div id="HeaderDesktop" style="margin-top:56px"><input type="search"></div>
    <div data-apiary-widget-name="@monetize/HeaderContent"><div data-zone-name="headerPromoStreamer">Реклама</div></div></div>`;
  await fixture(domain,header+'<style>body{overflow:hidden}</style><div data-zone-name="fomoPopup"><button data-zone-name="confirmButton">Забрать</button></div><div data-apiary-widget-name="@monetize/HeroShowcase">Слайд</div><ul><li><a href="/kolesoprizov">Игра</a></li><li><a href="/my/cart">Корзина</a></li></ul><div data-auto="SerpGrid" style="display:grid;grid-template-columns:repeat(6,100px)">'+cards+'</div>',async(p,r)=>{
    assert.equal(r.status,'ok');assert.equal(r.lostControls,0);assert.equal(r.locked,false);
    assert.equal(await p.locator('[id^=wishlist-toggle-]:visible').count(),21);
    assert.equal(await p.locator('li:visible').count(),1);
    assert.equal(await p.locator('[data-auto=SerpGrid]>div:visible').evaluateAll(es=>es.every((e,i)=>e.offsetLeft-es[0].offsetLeft===i%6*100)),true);
    const regular=rules.filter(rule=>rule.domains.includes(domain) && !rule.selector.includes('insuranceWidget') &&
      !rule.selector.includes('searchIncut') && !rule.style?.startsWith('display:') &&
      (!rule.selector.includes('RecomContentVideoSnippet') || rule.style?.startsWith('grid-area')));
    assert.equal(regular.length,8);
    assert.ok(regular.every(rule=>r.hits[rule.id]>0));
    assert.equal(await p.locator('#HeaderDesktop').evaluate(e=>getComputedStyle(e).marginTop),'0px');
    assert.equal(await p.locator('#HeaderDesktop input').isVisible(),true);
    assert.equal(await p.locator('[data-zone-name=headerPromoStreamer]').isVisible(),false);
  });
});
for (const domain of ['market.yandex.ru','market.ya.ru'])
test(domain+' blocks late header insertion and replacement without reapplying CSS',async()=>{
  await fixture(domain,`<div id="layout"><div id="HeaderDesktop"><input type="search"></div></div>
    <style>#HeaderDesktop.reserved{margin-top:56px}</style>`,async(p,r,site)=>{
    assert.equal(site.recheckHomeSeconds,60);
    assert.equal(r.status,'ok');
    const samples=await p.evaluate(async()=>{
      const layout=document.querySelector('#layout'),header=document.querySelector('#HeaderDesktop');
      const search=header.querySelector('input');
      const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve()));
      const start=search.getBoundingClientRect().top, samples=[];
      for (let i=0;i<3;i++) {
        await frame();
        const ad=document.createElement('div');
        ad.dataset.apiaryWidgetName='@monetize/HeaderContent';
        ad.id='changing-id-'+i;
        layout.append(ad);
        await frame();
        header.classList.add('reserved');
        ad.innerHTML='<div data-zone-name="headerPromoStreamer" style="height:56px">Реклама</div>';
        await frame();
        samples.push([ad.getBoundingClientRect().height,search.getBoundingClientRect().top-start]);
        ad.remove();
        header.classList.remove('reserved');
      }
      return samples;
    });
    assert.deepEqual(samples,[[0,0],[0,0],[0,0]]);
  });
});

test('RecomLayout permits only the reviewed feed, wrapper and style combinations',()=>{
  const source=readFileSync('filter.txt','utf8');
  const styles=source.split(/\r?\n/).filter(s=>s.includes('@marketfront/RecomLayout') && s.includes('#$#'));
  assert.equal(styles.length,3);
  for (const line of styles) {
    for (const bad of [
      line.replace('market.yandex.ru,market.ya.ru','avito.ru'),
      line.replace(' > div > div:has(', ' div:has('),
      line.replace('!important;', '!important; color: red;'),
      ...styles.filter(x=>x!==line).map(other=>line.split(' {')[0]+' {'+other.split(' {')[1])
    ]) assert.throws(()=>load(source.replace(line,()=>bad)),/Review new CSS/);
  }
});

for (const domain of ['market.yandex.ru','market.ya.ru'])
for (const width of [1500,1120])
test(domain+' RecomLayout '+width+' packs late groups and keeps mixed cards and adjacent controls',async()=>{
  const layout='[data-apiary-widget-name="@marketfront/RecomLayout"]';
  const ad='<div data-zone-name="recomMadv">Реклама</div>';
  const chunk=indices=>{
    const cells=Array.from({length:24},(_,i)=>{
      const card=indices.includes(i)?ad:'<div data-zone-name="productSnippet"><a href="/card/">Товар</a><button data-auto="cartButton">В корзину</button></div>';
      return `<div style="grid-row:${1+Math.floor(i/6)};grid-column:${1+i%6}"><div data-apiary-widget-name="@marketfront/RecomEntity">
        <div><div data-apiary-widget-name="@marketfront/RecomContent">${card}</div></div></div></div>`;
    }).join('');
    return `<div data-apiary-widget-name="@marketfront/RecomLayout"><div>${cells}</div><script></script></div>`;
  };
  const more=chunk([0,8,17,21]);
  const html=`<style>${layout}>div{display:grid;grid-template-columns:repeat(6,minmax(0,1fr))}
    ${layout}>div>div{min-height:240px}</style>
    <div data-apiary-widget-name="@yandex-market/LazyLoader-market"><div>
      <div id="groups">${chunk([8,17,21])}<script></script>${more}</div>
    </div></div><button id="next">Далее</button>`;
  await fixture(domain,html,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.equal(r.lostControls,0);
    const active=rulesForHost(rules,domain).filter(x=>x.selector.includes('@marketfront/RecomLayout'));
    assert.equal(active.length,4);
    for (const rule of active) {
      if (rule.style) assert.ok(r.styleEffects[rule.id]>0,rule.selector);
      else assert.equal(r.unique[rule.id],7);
    }
    const feed=p.locator('#groups');
    const check=async count=>{
      const boxes=await feed.locator(layout+' > div > div:visible').evaluateAll(nodes=>nodes.map(n=>{
        const {left,top,width}=n.getBoundingClientRect();
        return [left,top,width];
      }));
      assert.equal(boxes.length,count);
      const span=await feed.evaluate(e=>e.getBoundingClientRect().width/6);
      for (const [i,[x,y,w]] of boxes.entries()) {
        assert.ok(Math.abs(w-span)<0.1 && Math.abs(x-boxes[0][0]-i%6*span)<0.1);
        assert.equal(y,boxes[0][1]+Math.floor(i/6)*240);
      }
      assert.equal(await feed.locator('[data-zone-name=recomMadv]:visible').count(),0);
      assert.equal(await feed.locator('a:visible').count(),count);
      assert.equal(await feed.locator('button:visible').count(),count);
      assert.equal(await p.locator('#next').evaluate(n=>n.getBoundingClientRect().top),boxes.at(-1)[1]+240);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    };
    await check(41);
    await feed.evaluate((n,s)=>n.insertAdjacentHTML('beforeend',s),more);
    await check(61);
    await feed.evaluate((n,s)=>n.insertAdjacentHTML('beforeend',s),chunk([]));
    await check(85);
    await feed.locator('button').last().click({trial:true});
    assert.ok(await p.evaluate(()=>scrollY>0));
    await p.evaluate(()=>scrollTo(0,0));
    assert.equal(await p.evaluate(()=>scrollY),0);
    await feed.evaluate(e=>e.insertAdjacentHTML('beforeend','<aside>Соседняя секция</aside>'));
    assert.equal(await feed.evaluate(e=>getComputedStyle(e).display),'block');
    assert.equal(await feed.locator(layout+' > div').first().evaluate(e=>getComputedStyle(e).display),'grid');
    await feed.evaluate((e,s)=>{e.innerHTML=s},chunk([]));
    assert.equal(await feed.evaluate(e=>getComputedStyle(e).display),'block');
    await feed.locator(layout+' > div > div').first().evaluate((e,s)=>e.insertAdjacentHTML('beforeend',s),ad);
    assert.equal(await feed.locator('button:visible').count(),24);
    assert.equal(await feed.locator('[data-zone-name=recomMadv]:visible').count(),1);
    await feed.evaluate((node,s)=>{node.innerHTML=s},more);
    await feed.locator(layout+' > div > div:has([data-zone-name=recomMadv])').evaluateAll(nodes=>{
      const extra=['<form>Форма</form>','<input>','<article>Статья</article>'];
      extra.forEach((html,i)=>nodes[i].insertAdjacentHTML('beforeend',html));
    });
    assert.equal(await feed.locator(':is(form,input,article):visible').count(),3);
    assert.equal(await feed.locator('[data-zone-name=recomMadv]:visible').count(),3);
    await feed.locator(layout).evaluate(node=>node.insertAdjacentHTML('beforeend','<div><button>Загрузить ещё</button></div>'));
    assert.equal(await feed.evaluate(e=>getComputedStyle(e).display),'block');
    await feed.getByText('Загрузить ещё').click({trial:true});
  },{width,height:width===1500?1000:810});
});

for (const [domain,width] of [['market.ya.ru',1440],['market.yandex.ru',1024]])
test(domain+' packs video-free batches across boundaries and preserves product videos',async()=>{
  const chunk=(start,ads,clips)=>{
    const items=Array.from({length:24},(_,i)=>{
      const card=ads.includes(i)?'<div data-zone-name="recomMadv">Реклама</div>':clips.includes(i)
        ? '<div data-apiary-widget-name="@marketfront/RecomContentVideoSnippet"><div data-zone-name="contentFeedPost">Ролик</div></div>'
        : `<div data-zone-name="productSnippet"><button id="wishlist-toggle-${start+i}">Товар</button>
            ${i===0?'<video width="80" height="45" controls></video>':''}</div>`;
      return `<div style="grid-row:${1+Math.floor(i/6)};grid-column:${1+i%6}"><div data-apiary-widget-name="@light/CommonWidgetsFeedEntity">${card}</div></div>`;
    }).join('');
    return `<div data-apiary-widget-name="@light/CommonWidgetsFeedDataWrapper"><div>
      <div data-apiary-widget-name="@light/CommonWidgetsFeedLayout"><div data-auto="SerpGrid">${items}</div></div>
    </div></div>`;
  };
  const html=`<style>[data-auto=SerpGrid]{display:grid;grid-template-columns:repeat(6,1fr);column-gap:2px}
    [data-auto=SerpGrid]>div{min-height:100px}</style>
    <div data-apiary-widget-name="@yandex-market/LazyLoader-market" style="width:${width}px"><div>
      <div id="feed">${chunk(0,[8,17,21],[5,11])}<script></script>${chunk(24,[3,7,12,19],[10])}</div>
    </div></div><div id="loader">Далее</div>
    <div data-apiary-widget-name="@marketfront/RecomContentVideoSnippet" id="external">Вне ленты</div>`;
  await fixture(domain,html,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.equal(r.lostControls,0);
    const checkRows=async count=>{
      const positions=await p.locator('#feed [data-auto=SerpGrid] > div:visible').evaluateAll(nodes=>
        nodes.map(e=>{const b=e.getBoundingClientRect();return [b.left,b.top,b.width,b.height]}));
      assert.equal(positions.length,count);
      for (const [i,[x,y,w,h]] of positions.entries()) {
        assert.ok(Math.abs(w-(width-10)/6)<0.1);
        assert.ok(Math.abs(x-positions[0][0]-(i%6)*(w+2))<0.15);
        assert.equal(y,positions[0][1]+Math.floor(i/6)*100);
        assert.equal(h,100);
      }
      assert.equal(await p.locator('[id^=wishlist-toggle-]:visible').count(),count);
      assert.equal(await p.getByText('Ролик',{exact:true}).filter({visible:true}).count(),0);
      assert.equal(await p.locator('#loader').evaluate(e=>e.getBoundingClientRect().top),positions.at(-1)[1]+100);
    };
    await checkRows(38);
    await p.locator('#feed').evaluate((e,html)=>e.insertAdjacentHTML('beforeend',html),chunk(48,[],[5,12]));
    await checkRows(60);
    await p.locator('#feed').evaluate((e,html)=>e.insertAdjacentHTML('beforeend',html),chunk(72,[],[]));
    await checkRows(84);
    assert.equal(await p.locator('video:visible').count(),4);
    assert.equal(await p.locator('#external').isVisible(),true);
    await p.locator('#feed').evaluate(e=>e.insertAdjacentHTML('beforeend','<aside>Другая секция</aside>'));
    assert.equal(await p.locator('#feed').evaluate(e=>getComputedStyle(e).display),'block');
    assert.equal(await p.locator('[data-auto=SerpGrid]').first().evaluate(e=>getComputedStyle(e).display),'grid');
  });
});

// Fictional examples. No signed-in routes, order identifiers or customer data.
const offerMarkup=`<div data-zone-name="insuranceWidget"><div data-auto="AddonsView"><div>
  <div role="button" tabindex="0"><span data-auto="AddonsViewInfo">Защитить покупку</span></div>
  <div><span data-auto="template-money">Цена</span></div>
</div></div></div>`;
const addInsurance=(offer=offerMarkup)=>`<div data-auto="AddonsBlockView" data-zone-name="addonsBlock">
  <div>${offer}<div><div></div></div></div></div>`;
const serviceItem=(offer=offerMarkup)=>`<li><div data-zone-name="serviceWidget">${addInsurance(offer)}</div></li>`;
const services=(extra='')=>`<div data-zone-name="widgetsCarouselBlock"><div>
  <div>Предложения</div><ul>${serviceItem()}${extra}</ul>
</div></div>`;
const scrollInsurance=(extra='')=>`<div data-auto="HorizontalScroll">
  <div data-auto="horizontal-scroll-arrow-left"><button>Назад</button></div>
  <div><div data-auto="AddonsBlockHorizontalView" data-zone-name="addonsBlock">${offerMarkup}${extra}</div></div>
  <div data-auto="horizontal-scroll-arrow-right"><button>Вперёд</button></div></div>`;

for (const domain of ['market.yandex.ru','market.ya.ru']) {
  test(domain+' removes standalone insurance offers and closes the gaps in orders',async()=>{
    const markup=`<style>
      [data-auto=order-group]>div,[data-auto=order-item]{display:flex;flex-direction:column}
      [data-auto=order-group] header{height:74px}article{height:84px}
      [data-auto=order-group] [data-auto=AddonsBlockView]{height:65px}
      [data-zone-name=widgetsCarouselBlock]{height:444px}#history{margin-top:16px}
      [data-auto=HorizontalScroll]{margin:8px -16px 0;height:96px}
      [data-auto=order-item]{margin:0 16px}#product{height:136px}
      </style><main data-auto="orders">
      <ul><li data-auto="order-group"><div><header><a href="#detail">Статус</a></header>
        <article data-auto="orderSnippet"><a href="#detail">Открыть заказ</a></article>${addInsurance()}</div></li></ul>
      <div id="rating">Оценка</div>${services()}<div id="history">История</div>
      <section id="detail"><div data-auto="order-timeline">Доставка</div>
        <div data-auto="order-item"><div id="product"><a href="#product">Товар</a></div>${scrollInsurance()}</div>
        <div data-auto="order-summary">Итого</div><div data-auto="order-documents-links"><a href="#receipt">Чек</a></div>
        <button id="support">Поддержка</button></section>
      </main>`;
    await fixture(domain,markup,async(p,r,s)=>{
      const active=rulesForHost(rules,domain).filter(rule=>rule.manualCheck==='orders');
      assert.deepEqual(s.manualChecks,['orders']);
      assert.equal(active.length,3);
      assert.equal(r.status,'ok');
      for (const rule of active) assert.equal(r.unique[rule.id],1);
      assert.deepEqual(updateHistory({},[{site:domain,hits:r.hits}],active,'today'),{});
      for (const width of [1500,1120]) {
        await p.setViewportSize({width,height:810});
        assert.equal(await p.locator('[data-zone-name=insuranceWidget]:visible').count(),0);
        assert.equal(await p.locator('main a:visible,main button:visible').count(),5);
        assert.deepEqual(await p.evaluate(()=>{
          const rect=s=>document.querySelector(s).getBoundingClientRect();
          return [rect('[data-auto=order-group]').height,rect('#history').top-rect('#rating').bottom,
            rect('[data-auto=order-item]').height,document.documentElement.scrollWidth-innerWidth];
        }),[158,16,136,0]);
        await p.getByText('Открыть заказ').click();
        assert.ok(p.url().endsWith('#detail'));
        await p.getByText('Чек').click({trial:true});
        await p.locator('#support').click({trial:true});
        await p.evaluate(()=>scrollTo(0,0));
        await p.mouse.wheel(0,480);
        await p.waitForFunction(()=>scrollY>0);
        await p.mouse.wheel(0,-800);
        await p.waitForFunction(()=>scrollY===0);
      }
      for (const selector of ['[data-auto=AddonsBlockView]','[data-zone-name=widgetsCarouselBlock]','[data-auto=HorizontalScroll]']) {
        await p.locator(selector).first().evaluate(e=>e.replaceWith(e.cloneNode(true)));
        assert.equal(await p.locator(selector+':visible').count(),0);
      }
    });
  });
  test(domain+' limits the shared insurance carousel to the home page and orders',async()=>{
    const offers=services()+services(serviceItem());
    const popup='<div data-apiary-widget-name="@marketfront/insurance/InsurancePopupManager"><div role="dialog"><button>Закрыть</button></div></div>';
    const home=`<main data-apiary-widget-name="@light/IndexPageLight">
      <div data-auto="SerpGrid"><a href="#item" data-zone-name="productSnippet">Товар</a></div>
      <div id="offers"></div>${popup}
      ${addInsurance(offerMarkup.replace('role="button"','role="status"'))}
      ${addInsurance(offerMarkup.replace('Защитить покупку','<input type="checkbox" checked>Выбрано'))}
      ${services('<li><a href="#details">Условия</a></li>')}</main>`;
    await fixture(domain,home+'<aside>'+offers+'</aside>',async(p,r)=>{
      assert.equal(r.lostControls,0);
      assert.equal(r.signalsAfter,4); // One mixed offer and three outside the two targeted contexts.
      const controls=p.locator('main [data-zone-name=productSnippet], main button, main input:checked, main [role=status], main a[href="#details"]');
      const widget=p.locator('#offers');
      for (const width of [1500,1120]) {
        await p.setViewportSize({width,height:810});
        await widget.evaluate(n=>n.replaceChildren());
        const top=()=>p.locator('main [role=dialog]').evaluate(n=>n.getBoundingClientRect().top);
        const before=await top();
        await widget.evaluate((n,html)=>n.innerHTML=html,offers);
        assert.equal(await widget.locator('[data-zone-name=insuranceWidget]').count(),3);
        assert.equal(await widget.locator('[data-zone-name=insuranceWidget]:visible').count(),0);
        assert.equal(await top(),before);
        assert.equal(await p.locator('aside [data-zone-name=insuranceWidget]:visible').count(),3);
        assert.equal(await p.locator('main [data-zone-name=widgetsCarouselBlock]:visible [data-zone-name=insuranceWidget]:visible').count(),1);
        assert.equal(await controls.filter({visible:true}).count(),5);
        await p.getByText('Закрыть').click({trial:true});
      }
    });
  });
  test(domain+' collapses repeated insurance offers and restores a dynamically mixed carousel',async()=>{
    const markup=`<style>
      [data-zone-name=widgetsCarouselBlock]{height:444px}
      @media(max-width:1200px){[data-zone-name=widgetsCarouselBlock]{height:821px}}
      #history{margin-top:16px}
    </style><main data-auto="orders"><div id="rating">Оценка</div>${services(serviceItem())}
      <div id="history"><a href="#details">История</a></div></main>`;
    await fixture(domain,markup,async(p,r)=>{
      const carousel=p.locator('[data-zone-name=widgetsCarouselBlock]');
      const rule=rulesForHost(rules,domain).find(r=>r.manualCheck==='orders' && r.selector.includes('[data-auto="orders"]'));
      assert.equal(r.unique[rule.id],1);
      const list=carousel.locator('ul');
      const gap=()=>p.evaluate(()=>document.querySelector('#history').getBoundingClientRect().top-
        document.querySelector('#rating').getBoundingClientRect().bottom);
      for (const width of [1500,1120]) {
        await p.setViewportSize({width,height:810});
        for (const count of [1,2,5]) {
          await list.evaluate((n,html)=>n.innerHTML=html,serviceItem().repeat(count));
          assert.equal(await carousel.isVisible(),false);
          assert.equal(await gap(),16);
        }
        for (const extra of [
          '<li><div>Доставка</div></li>',
          '<li><div data-zone-name="serviceWidget"><div>Возврат</div></div></li>',
          serviceItem(offerMarkup.replace('role="button"','role="status"')),
          serviceItem(offerMarkup.replace('Защитить покупку','<a href="#policy">Полис</a>')),
          serviceItem(offerMarkup+'<div data-zone-name="otherService">Помощь</div>')
        ]) {
          await list.evaluate((n,html)=>n.insertAdjacentHTML('beforeend',html),extra);
          assert.equal(await list.locator('li').last().isVisible(),true);
          assert.equal(await gap(),16+(width===1500?444:821));
          await list.locator('li').last().evaluate(n=>n.remove());
          assert.equal(await gap(),16);
        }
        await p.locator('#history a').click({trial:true});
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
        await p.mouse.wheel(0,600);
        await p.waitForFunction(()=>scrollY>0);
        await p.mouse.wheel(0,-1200);
        await p.waitForFunction(()=>scrollY===0);
      }
    });
  });
  test(domain+' keeps documents, existing insurance and mixed order services',async()=>{
    const policy=offerMarkup.replace('role="button"','role="status"').replace('Защитить покупку','Полис оформлен');
    const mixed=offerMarkup+'<div data-zone-name="otherService">Доставка</div>';
    const receipt=offerMarkup.replace('Защитить покупку','<a href="#policy">Скачать полис</a>');
    const markup=`<main data-auto="orders"><div data-auto="order-group">
      ${addInsurance(policy)}${addInsurance(mixed)}${addInsurance(receipt)}
      ${addInsurance(offerMarkup.replace('template-money','template-literal'))}</div>
      ${services('<li><a href="#help">Помощь</a></li>')}
      <div data-auto="order-item">${scrollInsurance('<div>Другая услуга</div>')}</div>
      <aside>${addInsurance()}</aside></main>`;
    await fixture(domain,markup,async(p,r)=>{
      assert.equal(await p.locator('main [data-zone-name=insuranceWidget]:visible').count(),7);
      assert.equal(await p.getByText('Полис оформлен').isVisible(),true);
      await p.getByText('Скачать полис').click({trial:true});
      await p.getByText('Помощь').click({trial:true});
      assert.equal(await p.getByText('Другая услуга').isVisible(),true);
      assert.equal(r.lostControls,0);
    });
  });
}

for (const domain of ['market.yandex.ru','market.ya.ru'])
test(domain+' removes unchecked card insurance and preserves selected options and purchase controls',async()=>{
  const offer=`<div class="row"><div data-apiary-widget-name="@card/addons/AddonsWidgetDO">
    <div data-auto="AddonsBlockView"><div>
      <div data-zone-name="insuranceWidget"><div data-auto="AddonsView">
        <div role="button">Ремонт или замена</div>
        <div data-zone-name="insuranceToggle"><div data-auto="AddonsViewToggleHitArea"><label><input type="checkbox" role="checkbox">Выбрать</label></div></div>
      </div></div><div><div></div></div>
    </div></div></div><div></div></div>`;
  const html=`<style>section{width:360px}#buy,.row{margin-bottom:12px}.row{height:52px}</style>
    <section><div id="buy" data-apiary-widget-name="@card/ProductCartButton">
      <span>Цена</span><button>Купить сейчас</button><button>В корзину</button></div>
      ${offer}<div data-apiary-widget-name="@card/DeliveryConsole" id="delivery">Доставка</div>
    </section>`;
  await fixture(domain,html,async(p,r)=>{
    const fix=rulesForHost(rules,domain).find(rule=>rule.selector.includes('insuranceToggle'));
    assert.ok(fix && !fix.manualCheck && !fix.style);
    assert.equal(r.unique[fix.id],1);
    assert.equal(r.lostControls,0);
    assert.equal(r.status,'ok');
    const row=p.locator('.row'),checkbox=row.locator('input');
    const gap=()=>p.evaluate(()=>document.querySelector('#delivery').getBoundingClientRect().top-
      document.querySelector('#buy').getBoundingClientRect().bottom);
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      assert.equal(await row.isVisible(),false);
      assert.equal(await gap(),12);
      for (const name of ['Купить сейчас','В корзину']) await p.getByRole('button',{name}).click({trial:true});
      await checkbox.evaluate(el=>{el.checked=true});
      assert.equal(await gap(),76);
      assert.equal(await checkbox.isVisible(),true);
      await checkbox.uncheck();
      assert.equal(await gap(),12);
      await row.evaluate((el,html)=>{el.outerHTML=html},offer);
      assert.equal(await row.isVisible(),false);
    }
    await checkbox.evaluate(el=>{el.disabled=true});
    assert.equal(await row.isVisible(),true);
    for (const value of ['true','mixed']) {
      await checkbox.evaluate((el,v)=>{el.disabled=false;el.setAttribute('aria-checked',v)},value);
      assert.equal(await row.isVisible(),true);
    }
    await row.evaluate((el,html)=>{el.outerHTML=html},offer.replace('AddonsViewToggleHitArea','other'));
    assert.equal(await row.isVisible(),true);
    await row.evaluate((el,html)=>{el.outerHTML=html},offer);
    await row.evaluate(el=>el.insertAdjacentHTML('beforeend','<div>Другой сервис</div>'));
    assert.equal(await row.isVisible(),true);
    await row.evaluate((el,html)=>{el.outerHTML=html},offer.replace('insuranceWidget','deliveryWidget'));
    assert.equal(await row.isVisible(),true);
    await row.evaluate((el,html)=>{el.outerHTML=html},offer);
    await row.locator('[data-auto=AddonsBlockView]').evaluate(el=>el.insertAdjacentHTML('beforeend','<div>Установка</div>'));
    assert.equal(await p.getByText('Установка').isVisible(),true);
  });
});

test('Market: other dialogs stay locked',async()=>{
  await fixture('market.yandex.ru','<style>body{overflow:hidden}</style><div data-zone-name="fomoPopup">Значок</div><button data-zone-name="confirmButton">Адрес</button>',async p=>{
    assert.equal(await p.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
    assert.equal(await p.getByText('Адрес').isVisible(),true);
  });
});
const business='<div class="sideContent_main"><section data-marker="side-block"><a href="/business360" data-marker="side-block/business360-button">Всё для бизнеса</a></section></div>';
const loanApply='<a href="https://2w.ru/autoloanform">Условия</a>';
const loanInfo='<a href="/promo/finance/">Подробнее</a>';
const loanAd=`<div class="CreditPromoBanner__footer_desktop">${loanApply}${loanInfo}</div>`;
test('auto.ru hides the separate loan ad but keeps the calculator, seller and finance links',async()=>{
  const block=(html,kind='keep')=>`<div class="CreditPromoBanner-demo ${kind}">${html}</div>`;
  await fixture('auto.ru',`<div class="CreditCardRoot-demo">
    ${block(loanAd,'target')}
    ${block(loanApply)}${block(loanInfo)}
    ${block(loanAd+'<form><input type="number"><button>Рассчитать</button></form>')}
    ${block(loanAd+'<a href="/dealer/">Продавец</a>')}
    ${block(loanAd+'<article>Партнёрский материал</article>')}
    </div>${block(loanAd)}<nav>${loanInfo}</nav>`,async(p,r)=>{
    assert.equal(await p.locator('.target').isVisible(),false);
    assert.equal(await p.locator('.keep:visible').count(),6);
    assert.equal(await p.locator('nav a, form input, form button, a[href="/dealer/"], article').filter({visible:true}).count(),5);
    assert.deepEqual(Object.values(r.unique).filter(Boolean),[1]);
    assert.equal(r.lostControls,0);
  });
});

const fixtures={
 'auto.ru':[`<div class="ListingCars__aiChatBanner">ИИ</div>
   <div class="CreditPromoBanner-abc"><a href="/promo/loan-giveaway/">Розыгрыш</a></div>
   <div class="CreditCardRoot-demo"><div class="CreditPromoBanner-demo">${loanAd}</div></div>`,
   '<div class="CreditPromoBanner-other keep">Калькулятор</div>'],
 'drom.ru':['<div><iframe src="https://cdn.flavii.ru/banners/a"></iframe></div>','<div class="keep"><iframe src="https://cdn.flavii.ru/banners/b"></iframe><button>Контакты</button></div>'],
 'avito.ru':['<div data-marker="main-page-hero/slot"><a data-marker="main-page-hero/promo">Акция</a></div><div data-marker="promo-widget"><div data-marker="search-widget/vertical-promo-autoteka-rec">Акция</div></div><div class="top_main">'+business+'</div>','<div class="keep" data-marker="promo-widget">Карточка</div>'],
 'pikabu.ru':[`<div class="promocodes-menu">Купон</div>
    <header class="header_with-ads"><div class="ads-placeholder external_branding">
      <div id="adfox_top"><div class="adfox-banner-background">Баннер</div></div></div>
      <div class="header-right-menu"><a class="promo-button" href="https://yandex.ru/adfox/example">Акция</a></div>
    </header>
    <article class="story"><div class="story__main story__placeholder"><div id="adfox_feed">Баннер</div></div></article>
    <aside class="sidebar__inner"><div class="sidebar-block"><div class="sidebar-block__content">${pikabuGame}</div></div>${pikabuRail('ad')}</aside>
    <div class="stories-feed__container"><div data-v-app>${pikabuCoupons}</div></div>`,'<article class="story keep">Пост</article>'],
 'mvideo.ru':['<mvid-main-banner>Промо</mvid-main-banner>','<div class="keep">Выбор товара</div>'],
 'ya.ru':[`${yaFeed}
    <div class="main-home-banner__wrapper"><div class="main-home-banner"><span class="banner-tgo__mark">Реклама</span></div></div>`,
    '<a class="post-product-clickout keep" href="/card">Товар</a>',
    `<main class="body__wrapper">${yaSearch}</main><div class="Distribution">
      <div class="DistributionPopup" role="region"><a href="https://yabs.yandex.ru/example">Браузер</a></div></div>`]
};
for (const [domain,[ad,good,extra='']] of Object.entries(fixtures)) test(domain+' preserves adjacent content',async()=>{
  await fixture(domain,'<div id="ads">'+ad+'</div>'+good+extra,async(p,r)=>{
    assert.equal(await p.locator('#ads > :visible').count(),0);
    assert.equal(await p.locator('.keep').isVisible(),true);
    assert.ok(rulesForHost(rules,domain).filter(rule=>!rule.style && !rule.manualCheck).every(rule=>r.hits[rule.id]>0));
    assert.equal(r.lostControls,0);
  });
});
const campaign='<a href="/ad?erid=sample">Акция</a>';
const slider=extra=>`<section><div class="swiper"><div class="swiper-wrapper">
  <div class="swiper-slide">${campaign}</div><div class="swiper-slide">${extra}</div>
  </div></div></section>`;
const adfox='<aside class="HH-Banner-Adfox">Баннер</aside>';
const searchAd='<div class="banner-search-place-wrapper">'+adfox+'</div>';
const special='<div class="special-container"><div class="feed-special-iframe-bridge"><iframe src="https://effect.habr.com/s/demo"></iframe></div></div>';
test('Lenta hides only the marked credit widget and keeps navigation and articles',async()=>{
  const promo='<div class="header-promo-place _sber-credit"><div class="sber-credit-widget"><a class="sber-credit-widget__link" href="https://partners.sbermarketing.ru/demo?erid=example">Реклама</a><button>Информация</button></div></div>';
  await fixture('lenta.ru',`<header><div class="header__right">${promo}
    ${promo.replace('?erid=example','').replace('Реклама','Сервис')}
    ${promo.replace('</button>','</button><a href="/news/">Новости</a>')}
    <nav><a href="/news/1/">Лента</a></nav></div></header>
    <article><a href="/news/2/?erid=example">Партнёрская статья</a></article>`,async(p,r)=>{
    assert.deepEqual(Object.values(r.unique).filter(Boolean),[1]);
    assert.equal(r.lostControls,0);
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      assert.equal(await p.locator('.header-promo-place:visible').count(),2);
      for (const name of ['Лента','Сервис','Новости','Партнёрская статья'])
        await p.getByText(name,{exact:true}).click({trial:true});
    }
  });
});

const panels={
  'domclick.ru':[
    `<header><div class="tpln-v2-TemplateBanner-templateBanner--demo"><a class="tpln-v2-TemplateBanner-link--demo" href="/promo?erid=sample">Реклама</a></div>
      <div class="tpln-EasyDealBanner-EasyDealBanner--demo" style="height:52px" id="deal">
        <div><a class="tpln-EasyDealBanner-link--demo" href="/deal?ad=1&erid=example">Акция</a><button>Закрыть</button></div>
      </div>
      <div class="ToplineBanner-toplineBanner--v">
      <a class="ToplineBanner-link--v">Розыгрыш</a><span class="ControlsForBanner-close--v">×</span>
      </div><nav><a href="#buy">Купить</a><div class="navItem-root--v navItem-withPromoWidget--v">
      <a aria-label="Ссылка на акцию" href="#gift">Приз</a></div></nav></header>
      ${slider('<a href="/rozygrysh-demo">Розыгрыш</a>')}`,
    slider('<a class="keep" href="/card/sale__flat__1">Квартира</a>')+
      '<header><div class="keep EasyDealBanner-EasyDealBanner--demo"><a class="EasyDealBanner-link--demo" href="/deal">Сделка</a></div></header>'+
      '<header><div class="header-wrapper--v"><div class="PromoWidgetWrapper-root--v"><a class="keep">Профиль</a></div></div></header>'
  ],
  'cian.ru':[
    `<div data-name="Offers"><div><div data-name="CianGtpBanner"><button>Попробовать</button></div></div></div>
     <div data-name="Offers">
       <div class="keep" data-name="CardComponent" id="flat-one">Квартира</div>
       <div id="broker"><section data-name="BrokerBanner" style="height:176px;margin:24px 0"><button>Подобрать</button></section></div>
       <div class="keep" data-name="CardComponent" id="flat-two">Квартира</div>
       <div><section class="keep" data-name="BrokerBanner"><form><button>Связаться</button></form></section></div>
       <div><section class="keep" data-name="BrokerBanner"><button>Подбор</button></section><a href="/seller">Продавец</a></div>
     </div>
     <div><div data-name="NewbuildingBrokerSidebarBanner">Подбор</div></div>`,
    `<div><div data-name="CianGtpBanner">Помощник</div><article class="keep" data-name="CardComponent">Объект</article></div>
     <div><div data-name="NewbuildingBrokerSidebarBanner"><a class="keep" href="#owner">Продавец</a></div></div>
     <div class="keep" data-name="OfferGallery">Фото</div><button class="keep" data-name="PromosBanner">Контакты</button>`
  ],
  'hh.ru':[
    `<div class="magritte-grid-row"><div><div class="supernova-dashboard-footer"><span class="big-promo-link-wrapper">
     <a href="https://adsrv.hh.ru/click">Акция</a></span></div></div></div>
     <div class="magritte-card___example"><div class="HHC-Banner-Wrapper">${adfox}</div></div>
     <div class="work-in-company-banner">${adfox}</div><div class="vacancy-sidebar-banners_magritte-grid">${adfox}</div>${adfox}`,
    `<ol><li>${searchAd}<a class="keep" data-qa="serp-item__title" href="/vacancy/1">Вакансия</a>
      <a class="keep" data-qa="vacancy-serp__vacancy_response" href="/apply?employerId=123">Откликнуться</a></li></ol>
      <div class="supernova-dashboard-search"><input type="search" class="keep"></div>`
  ],
  'habr.com':[
    `<style>.has-p-shaped{padding-top:200px}</style>
     <div class="tm-page has-p-shaped"><div class="p-shaped-container"><div class="adfox-banner-background">Бренд</div></div><article class="keep">Статья</article></div>
     <div class="header-banner-wrapper"><div class="banner-target">AdFox</div></div>
     <section class="tm-project-block--courses"><ul class="tm-project-block-items">
       <li class="item" id="course-promo"><a class="title" href="https://fas.st/demo?ref=list&erid=example">Курс</a><div class="properties">Сейчас</div></li>
       <li class="item keep"><a class="title" href="https://fas.st/demo">Без маркировки</a><div class="properties">Завтра</div></li>
       <li class="item keep"><a class="title" href="/ru/articles/3/?erid=example">Статья</a><div class="properties">Сегодня</div></li>
       <li class="item keep"><a class="title" href="https://fas.st/demo?erid=example">Смешанный блок</a><div class="properties"><a href="/ru/articles/4/">Обзор</a></div></li>
     </ul></section>
     <div class="tm-page__sidebar">
       <div class="block-wrapper" id="empty-rail" style="min-height:2000px"><div class="block"><div class="element-wrapper"><div class="adfox-banner-placeholder">Слот</div></div></div></div>
       <div class="block-wrapper"><div class="block"><section class="keep">Новости</section><div class="element-wrapper"><div class="banner-target">Слот</div></div></div></div>
       <div class="tm-sexy-sidebar">
         <div class="tm-layout-sidebar__ads" style="min-height:600px"><div class="element-wrapper half-page"><div class="banner-target">Реклама</div></div></div>
         <section class="keep tm-article-list-block"><a href="/ru/articles/2/">Смотрите также</a></section>
         <div class="element-wrapper medium-rectangle tm-layout-sidebar__banner_bottom"><div class="banner-target">Реклама</div></div>
       </div>
     </div>
     <div class="tm-layout__wrapper"><div class="container-wrapper"><div class="swiper-slide"><div class="banner">
     <button class="advertising-button">Реклама</button><a class="banner-info">Акция</a></div></div></div></div>
     <div class="tm-articles-list__after-article">${special}<section class="business-promoblock keep"><a class="tm-title__link" href="/ru/articles/1/">Публикация</a></section></div>
     <section class="tm-block"><a class="tm-promo-block__item" href="https://effect.habr.com/a/demo">Анонс</a></section>
     <div class="tm-bordered-card"><div class="tm-promo-post-link"><a href="https://effect.habr.com/a/demo">Анонс</a></div></div>`,
    `<div class="tm-page__sidebar"><div class="element-wrapper keep">Лучшие авторы</div></div>
      <article class="keep"><a class="tm-title__link">Материал</a><button class="article-comments-counter-link">Комментарии</button></article>
      <div class="tm-articles-list__after-article">${special.replace('effect.habr.com','example.org').replace('special-container','special-container keep')}</div>`
  ]
};
test('Cian closes the sidebar gap and preserves seller contacts, survey and gallery slides',async()=>{
  const ad='<div data-name="NewbuildingBrokerSidebarDIYBanner"><img alt="Подбор"><span>Подбор</span><button>Подробнее</button></div>';
  const wrap=html=>`<div class="row"><div>${html}</div></div>`;
  await fixture('cian.ru',`<style>.row{margin-bottom:8px}#aside{display:flex;flex-direction:column}</style>
    <main data-name="OfferCardPageLayout"><aside data-name="OfferCardAside" id="aside">
      <div id="price">Цена</div>${wrap(ad)}
      <div data-name="ContactActionsLayout" id="seller"><button>Связаться</button></div>
      ${wrap(ad+'<button>Контакты</button>')}
      ${wrap(ad.replace('Подбор</span>','<a href="/seller">Продавец</a></span>'))}
      ${wrap('<div data-name="NewbuildingBrokerFlatBanner"><button>Да</button><button>Нет</button></div>')}
    </aside>
    <div data-name="OfferGallery"><ul><li>Фото</li><li data-name="NewbuildingBrokerGalleryBanner">Подбор</li><li>Фото</li></ul></div>
    ${wrap(ad)}</main>`,async(p,r)=>{
    assert.equal(r.lostControls,0);
    assert.deepEqual(Object.values(r.unique).filter(Boolean),[1]);
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:width===1500?1000:810});
      assert.equal(await p.locator('#price + .row').isVisible(),false);
      assert.equal(await p.evaluate(()=>document.querySelector('#seller').getBoundingClientRect().top-
        document.querySelector('#price').getBoundingClientRect().bottom),0);
      assert.equal(await p.locator('#seller button:visible, a[href="/seller"]:visible').count(),2);
      assert.equal(await p.locator('[data-name="NewbuildingBrokerSidebarDIYBanner"]:visible').count(),3);
      assert.equal(await p.locator('[data-name="OfferGallery"] li:visible').count(),3);
      assert.equal(await p.locator('[data-name="NewbuildingBrokerFlatBanner"] button:visible').count(),2);
    }
  });
});

for (const [domain,[ads,good]] of Object.entries(panels)) test(domain+' filters dedicated slots and preserves adjacent content',async()=>{
  await fixture(domain,ads+good,async(p,r)=>{
    for (const rule of rulesForHost(rules,domain)) {
      assert.ok((rule.style?r.styleEffects:r.unique)[rule.id]>0,'no independent effect on line '+rule.line);
      if (!rule.style) assert.equal(await p.locator(rule.selector).filter({visible:true}).count(),0);
    }
    assert.equal(r.lostControls,0);
    assert.equal(r.overflow,0);
    assert.equal(await p.locator('.keep').count(),await p.locator('.keep:visible').count());
    if (domain==='domclick.ru' || domain==='cian.ru') {
      for (const width of [1500,1120]) {
        await p.setViewportSize({width,height:width===1500?1000:810});
        if (domain==='domclick.ru') {
          assert.equal(await p.locator('#deal').isVisible(),false);
          assert.equal(await p.locator('header nav').evaluate(n=>n.offsetTop===n.parentElement.offsetTop),true);
          await p.locator('header nav a[href="#buy"]').click({trial:true});
        } else {
          assert.equal(await p.locator('#broker').isVisible(),false);
          assert.equal(await p.evaluate(()=>document.querySelector('#flat-two').getBoundingClientRect().top-
            document.querySelector('#flat-one').getBoundingClientRect().bottom),0);
        }
      }
    }
    if (domain==='habr.com') {
      assert.equal(await p.locator('.has-p-shaped').evaluate(e=>getComputedStyle(e).paddingTop),'0px');
      assert.equal(await p.locator('#empty-rail').isVisible(),false);
      assert.equal(await p.locator('#course-promo').isVisible(),false);
      const rail=p.locator('.tm-layout-sidebar__ads');
      for (const width of [1500,1120]) {
        await p.setViewportSize({width,height:810});
        assert.equal(await rail.isVisible(),false);
        await p.getByText('Смотрите также').click({trial:true});
      }
      assert.equal(await p.locator('.banner-target:visible').count(),0);
      await rail.evaluate(n=>n.insertAdjacentHTML('beforeend','<article>Материал с пометкой</article>'));
      assert.equal(await rail.locator('article').isVisible(),true);
    }
    if (domain==='hh.ru') await p.locator('[data-qa="vacancy-serp__vacancy_response"]').click({trial:true});
  });
});

test('hh.ru rechecks titles and responses under navigation, filters and cookie notice',async()=>{
  await fixture('hh.ru',`
    <style>
      body{min-height:3000px}
      .bar{display:none;position:fixed;left:0;right:0;height:73px;z-index:2;background:white}
      .supernova-navi-container{top:0}.sticky--demo{top:73px}.cookies{bottom:0}
      .title{position:absolute;left:30px;top:807px;font:16px/32px Arial}
      .response{position:absolute;left:30px;top:1520px;height:40px}
    </style>
    <header class="supernova-navi-container bar"></header>
    <main class="main-content">
      <div class="sticky--demo bar"><div data-qa="header-search-filters-container">Фильтры</div></div>
      <div class="title"><a data-qa="serp-item__title" href="/vacancy/1">Разработчик<br>приложений</a></div>
      <a class="response" data-qa="vacancy-serp__vacancy_response" href="/apply">Откликнуться</a>
    </main>
    <div class="cookies bar" data-qa="cookies-policy-informer">Cookies</div>`,async(p,r,site)=>{
    const probe=selector=>compare(p,site,[{id:'bar',selector,style:'display:block',css:selector+' {display:block !important}'}]);
    const title=p.locator('[data-qa="serp-item__title"]');
    assert.equal(await title.evaluate(el=>[...el.getClientRects()].filter(r=>r.width>1).length),2);
    for(const selector of ['.supernova-navi-container','.sticky--demo','.cookies','.bar']){
      await p.evaluate(()=>scrollTo(0,760));
      assert.equal((await probe(selector)).covered,0,selector);
      assert.equal(await p.evaluate(()=>scrollY),760);
    }
    await p.locator('.sticky--demo').evaluate(el=>el.style.height='100vh');
    assert.equal((await probe('.sticky--demo')).status,'review');
    await p.locator('.sticky--demo').evaluate(el=>{el.style.height='73px';el.firstElementChild.remove()});
    assert.equal((await probe('.sticky--demo')).covered,1);
    assert.equal(await p.evaluate(()=>scrollY),760);
  },{width:1120,height:810});
});

test('hh.ru restores the original scroll offset after removing the test stylesheet',async()=>{
  await fixture('hh.ru',`
    <style>html{overflow-anchor:none}</style>
    <div style="height:1250px"></div>
    <div class="slot" style="height:600px">Баннер</div>
    <div style="height:850px"><a data-qa="serp-item__title" href="/vacancy/3">Вакансия</a></div>`,async(p,r,site)=>{
    await p.evaluate(()=>scrollTo(0,1800));
    const y=await p.evaluate(()=>scrollY);
    assert.equal(y,1800);
    const result=await compare(p,site,[{id:'slot',selector:'.slot',css:'.slot {display:none !important}'}]);
    assert.equal(result.unique.slot,1);
    assert.equal(await p.evaluate(()=>scrollY),y);
  },{width:1120,height:810});
});

test('hh.ru detects a blocked line even when the title centre falls between lines',async()=>{
  await fixture('hh.ru',`
    <div style="position:relative;font:16px/32px Arial">
      <a href="/vacancy/2" data-qa="serp-item__title">Тестирование<br>приложений</a>
      <div class="blocker" style="position:absolute;top:38px;left:0;width:250px;height:22px"></div>
    </div>`,async(p,r,site)=>{
    await p.locator('.blocker').evaluate(el=>el.style.display='none');
    const result=await compare(p,site,[{id:'block',selector:'.blocker',style:'display:block',
      css:'.blocker {display:block !important}'}]);
    assert.equal(result.covered,1);
    assert.equal(result.status,'review');
  });
});

test('Habr may only reset the top padding with the branding container present',()=>{
  const raw=readFileSync('filter.txt','utf8');
  const line=raw.split(/\r?\n/).find(s=>s.startsWith('habr.com#$#'));
  assert.ok(line);
  for (const changed of [line.replace('habr.com','hh.ru'),line.replace('padding-top','margin-top'),
      line.replace(':has(> .p-shaped-container > .adfox-banner-background)','')])
    assert.throws(()=>load(raw.replace(line,()=>changed)));
});

test('Avito permits only the reviewed ExtendedCss selectors and profile scopes',()=>{
  const raw=readFileSync('filter.txt','utf8');
  const lines=raw.split(/\r?\n/).filter(s=>s.startsWith('avito.ru#?#'));
  assert.equal(lines.length,2);
  for (const line of lines) for (const changed of [line.replace('avito.ru','drom.ru'),line.replace('#?#','##'),
    line.replace('/^Новое$/','Новое'),line.replace(/\[data-marker="[^"]+"\]/,''),line+' *'])
    assert.throws(()=>load(raw.replace(line,()=>changed)));
});

test('Avito uses ExtendedCss only on separate New badges and keeps unread counters',async()=>{
  const link='<a href="#section" class="js-sidebar-menu-list-item-link">Пункт</a>';
  const row=badge=>'<li>'+link+badge+'</li>';
  const badge='<div class="badge">Новое</div>';
  const html=`<style>li{line-height:24px}li div{display:inline-flex;height:16px}</style>
    <ul data-marker="profile-sidebar">
      ${row(badge)}${row('<div>7</div>')}${row('<div>Новое сообщение</div>')}
      ${row('<div><button>Новое</button></div>')}${row('<div role="button">Новое</div>')}
      <li><a href="#other" class="js-sidebar-menu-list-item-link">Новое</a><div></div></li>
      ${row(badge)}
    </ul><ul>${row('<div>Новое</div>')}</ul>`;
  await fixture('avito.ru',html,async(p,r,s)=>{
    const rule=rulesForHost(rules,s.domain).find(x=>x.manualView==='menu');
    assert.equal(rule.manualCheck,'profile');
    assert.deepEqual(s.manualChecks,['profile']);
    assert.equal(r.hits[rule.id],undefined);
    assert.equal(r.lostControls,0);
    await p.addScriptTag({path:createRequire(import.meta.url).resolve('@adguard/extended-css')});
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      const geometry=()=>p.locator('li a').evaluateAll(links=>links.map(e=>{
        const {top,height,width}=e.getBoundingClientRect();
        return [top,height,width];
      }));
      const before=await geometry();
      assert.equal(await p.locator('.badge:visible').count(),2);
      const applied=await p.evaluateHandle(selector=>{
        const engine=new window.ExtendedCss.ExtendedCss({styleSheet:selector+' {display:none!important;}'});
        engine.apply();
        return engine;
      },rule.selector);
      try {
        await p.locator('.badge:visible').waitFor({state:'hidden'});
        assert.deepEqual(await geometry(),before);
        assert.equal(await p.locator('li a:visible').count(),8);
        assert.deepEqual(await p.locator('li > div:visible').allTextContents(),['7','Новое сообщение','Новое','Новое','Новое']);
        await p.locator('li').first().evaluate((el,html)=>{el.lastElementChild.outerHTML=html},badge);
        await p.locator('li').first().locator('.badge').waitFor({state:'hidden',timeout:2500});
        assert.deepEqual(await geometry(),before);
      } finally {
        await applied.evaluate(engine=>engine.dispose());
        await applied.dispose();
      }
    }
  });
});

test('Avito avatar menus hide the whole badge on first hover and reopening, preserving links and counters',async()=>{
  const badge='<div class="badge"><span>Новое</span></div>';
  const row=value=>`<li data-marker="header/tooltip-list-item"><a href="#ok"><span>Раздел${value}</span></a></li>`;
  const menu=`<ul data-marker="header/tooltip-list">
    ${row(badge)}${row(badge)}${row('<div><span>8</span></div>')}
    ${row('<div><span>Новое сообщение</span></div>')}${row('<div role="button"><span>Новое</span></div>')}
    ${row('<div><span><button>Новое</button></span></div>')}
    ${row('<div><span role="button">Новое</span></div>')}</ul>`;
  const html=`<style>li a{display:block;line-height:26px}li div{display:inline-flex;background:red}</style>
    <div id="header"><button id="avatar">Профиль</button></div>
    <a id="other" href="#other"><span>Товар${badge}</span></a>`;
  await fixture('avito.ru',html,async(p,r,s)=>{
    const active=rulesForHost(rules,s.domain).filter(x=>x.extended);
    assert.ok(active.some(x=>x.manualView==='dropdown'));
    assert.equal(r.lostControls,0);
    await p.addScriptTag({path:createRequire(import.meta.url).resolve('@adguard/extended-css')});
    await p.evaluate(({menu,selectors})=>{
      const header=document.querySelector('#header');
      document.querySelector('#avatar').onmouseenter=()=>header.insertAdjacentHTML('beforeend',menu);
      header.onmouseleave=()=>header.querySelector('ul')?.remove();
      new window.ExtendedCss.ExtendedCss({styleSheet:selectors.map(s=>s+' { display:none!important; }').join('\n')}).apply();
    },{menu,selectors:active.map(x=>x.selector)});
    for (const width of [1500,1120]) {
      await p.setViewportSize({width,height:810});
      await p.locator('#header').evaluate((e,w)=>e.dataset.marker=w===1500?'header/menu-profile':'search-bar/menu-profile',width);
      for (let pass=0;pass<2;pass++) {
        await p.locator('#avatar').hover();
        const links=p.locator('li > a');
        assert.equal(await links.count(),7);
        await p.locator('li .badge').first().waitFor({state:'hidden',timeout:2500});
        assert.equal(await p.locator('li .badge:visible').count(),0);
        assert.deepEqual(await p.locator('li div:visible').allTextContents(),['8','Новое сообщение','Новое','Новое','Новое']);
        assert.equal(await p.locator('#other .badge').isVisible(),true);
        assert.equal(await links.first().innerText(),'Раздел');
        await links.first().click({trial:true,timeout:2000});
        await p.locator('h1').hover();
        assert.equal(await links.count(),0);
      }
    }
  });
});

test('Avito limits each declaration to its own selector',()=>{
  const raw=readFileSync('filter.txt','utf8');
  const styles=rulesForHost(rules,'avito.ru').filter(r=>r.style);
  assert.equal(styles.length,5);
  for (const {selector,style} of styles) {
    const replace=text=>raw.replace('avito.ru#$#'+selector+' { '+style+' }',()=>text);
    for (const bad of [replace('avito.ru#$#svg { '+style+' }'),replace('avito.ru#$#'+selector+' { filter: invert(1) !important; }'),
      replace('avito.ru,drom.ru#$#'+selector+' { '+style+' }')])
      assert.throws(()=>load(bad),/Review new CSS/);
  }
});
for (const width of [1500,1120]) test('Avito keeps the wordmark and three icons legible at '+width,async()=>{
  const dark='stickyHeader_overDesktopHero stickyHeader_onDarkHero';
  const icons=['favorites','messenger','notifications'].map(key=>
    `<a href="#${key}" data-marker="search-bar/${key}"><span><svg width="28" height="28" style="background:rgba(255,255,255,.56);mask-image:radial-gradient(black 60%,transparent 61%)"></svg></span></a>`).join('');
  const promo='<div data-marker="main-page-hero/slot"><div data-marker="main-page-hero"><a href="#ad" data-marker="main-page-hero/promo">Акция</a></div></div>';
  const html=`<style>body{background:white}header{position:sticky;top:0;display:flex;gap:16px}
    header a{display:flex}svg{display:block}.badge{background:red;width:10px;height:10px}</style>
    <header class="${dark}"><a href="#logo" data-marker="search-form/logo"><svg width="100" height="30"><path fill="white" d="M0 0H100V30H0Z"/></svg></a>
      <button data-marker="top-rubricator/all-categories${width===1120?'-icon':''}" aria-expanded="false">Все категории</button>
      <div class="searchInputFrameRedesign" style="border:2px solid transparent"><div data-marker="search-form">
        <input data-marker="search-form/suggest/input"></div></div>${icons}<span class="badge"></span>
      <a data-marker="search-bar/bonuses"><svg width="28" height="28" style="background:orange"></svg></a></header>
    ${promo}<a data-marker="visual-rubricator/block-test" href="#category">Раздел</a>`;
  await fixture('avito.ru',html,async(p,r)=>{
    await p.setViewportSize({width,height:810});
    assert.equal(r.lostControls,0);
    assert.equal(r.signalsAfter,0);
    const fix=rulesForHost(rules,'avito.ru').find(rule=>rule.style);
    assert.equal(r.hits[fix.id],4);
    const matched=p.locator(fix.selector);
    const header=p.locator('header');
    const slot=p.locator('[data-marker="main-page-hero/slot"]');
    assert.equal(await slot.isVisible(),false);
    const frame=p.locator('.searchInputFrameRedesign');
    const button=header.locator('button');
    const color=()=>frame.evaluate(e=>getComputedStyle(e).borderTopColor);
    assert.equal(await color(),'rgb(0, 170, 255)');
    assert.deepEqual(await button.evaluate(e=>[getComputedStyle(e).backgroundColor,getComputedStyle(e).color]),
      ['rgb(0, 170, 255)','rgb(255, 255, 255)']);
    await button.click({trial:true});
    await header.locator('input').fill('Проверка');
    assert.equal(await header.locator('input').inputValue(),'Проверка');
    assert.equal(await p.locator('input[data-marker],a[data-marker^="visual-rubricator/"]').count(),2);
    assert.equal(await p.locator('[data-marker="search-bar/bonuses"] svg').evaluate(e=>getComputedStyle(e).filter),'none');
    // A white SVG on white still passes isVisible(). Check the rendered pixels.
    const pixels=await header.evaluate(async(el,bytes)=>{
      const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:'image/png'}));
      const c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height;
      const ctx=c.getContext('2d');ctx.drawImage(bitmap,0,0);bitmap.close();
      const box=el.getBoundingClientRect();
      return [...el.querySelectorAll('svg,.badge')].map(n=>{
        const b=n.getBoundingClientRect();
        return [...ctx.getImageData(b.x-box.x+b.width/2,b.y-box.y+b.height/2,1,1).data].slice(0,3);
      });
    },[...await header.screenshot()]);
    assert.ok(pixels.slice(0,4).every(rgb=>rgb.every(v=>v<130)));
    assert.deepEqual(pixels.slice(4),[[255,0,0],[255,165,0]]);
    await p.mouse.wheel(0,600);
    await p.waitForFunction(()=>scrollY>0);
    await header.evaluate(e=>e.className='stickyHeader_heroCollapsed');
    assert.equal(await matched.count(),0);
    assert.equal(await color(),'rgba(0, 0, 0, 0)');
    await p.mouse.wheel(0,-600);
    await p.waitForFunction(()=>scrollY===0);
    await header.evaluate((e,cls)=>e.className=cls,dark);
    assert.equal(await matched.count(),4);
    await slot.evaluate(e=>e.remove());
    assert.equal(await matched.count(),0);
    assert.equal(await color(),'rgba(0, 0, 0, 0)');
    await header.evaluate((e,markup)=>e.insertAdjacentHTML('afterend',markup),promo);
    assert.equal(await matched.count(),4);
    assert.equal(await slot.isVisible(),false);
    assert.equal(await color(),'rgb(0, 170, 255)');
  });
});
test('Avito business sidebar frees the full row, preserving both category rows and mixed content',async()=>{
  const tiles=Array.from({length:10},(_,i)=>'<a data-marker="visual-rubricator/block-test" href="/'+(i===8?'business360':'category')+
    '" style="grid-row:'+(i<5?1:2)+';grid-column:span '+([4,5].includes(i)?2:3)+'">Раздел</a>').join('');
  const html=`<style>.top_main {display:flex;gap:36px;width:1316px}.mainContent_main{width:980px}
    .gridMain{display:flex;flex-wrap:wrap;gap:6px;max-width:980px;grid-template-columns:repeat(14,1fr);grid-template-rows:repeat(2,90px)}
    .gridMain a{height:102px;flex:0 0 18%}.sideContent_main{width:300px}
    @media(max-width:1365px){.top_main,.mainContent_main{width:964px}.sideContent_main{display:none}}</style>
    <div class="top_main"><div class="mainContent_main"><div data-marker="visual-rubricator">
      <div class="gridMain">${tiles}</div></div></div>${business}</div><div id="feed">Объявления</div>`;
  await fixture('avito.ru',html,async(p,r)=>{
    assert.equal(r.lostControls,0);
    const aside=p.locator('.sideContent_main'),grid=p.locator('.gridMain');
    for (const width of [1500,1120,1366]) {
      await p.setViewportSize({width,height:810});
      assert.equal(await aside.isVisible(),false);
      assert.equal(await grid.locator('a:visible').count(),10);
      assert.equal(await grid.locator('a[href="/business360"]').isVisible(),true);
      assert.ok(await grid.evaluate(g=>{
        const outer=g.closest('.top_main').getBoundingClientRect();
        const boxes=[...g.children].map(e=>e.getBoundingClientRect());
        return [0,5].every(i=>Math.abs(boxes[i].left-outer.left)<1 && Math.abs(boxes[i+4].right-outer.right)<1 &&
          boxes.slice(i,i+5).every(b=>b.top===boxes[i].top)) && boxes[4].bottom<=boxes[5].top &&
          boxes[9].bottom<=document.querySelector('#feed').getBoundingClientRect().top;
      }));
    }
    for(const extra of ['<a href="/other">Ещё раздел</a>','<form>Форма</form>','<input>',
      '<button>Открыть</button>','<div data-marker="item-photo">Фото</div>']){
      await aside.evaluate((n,html)=>n.insertAdjacentHTML('beforeend',html),extra);
      assert.equal(await aside.isVisible(),true);
      assert.equal(await grid.evaluate(g=>g.offsetWidth),980);
      await aside.evaluate(n=>n.lastElementChild.remove());
      assert.equal(await aside.isVisible(),false);
    }
    await aside.locator('a').evaluate(e=>e.removeAttribute('data-marker'));
    assert.equal(await aside.isVisible(),true);
    assert.equal(await grid.evaluate(g=>getComputedStyle(g).display),'flex');
  });
});
test('RBC distinguishes branded product tiles from articles in the video showcase',async()=>{
  const tile='<a class="video-showcase-card" href="/offer?erid=test"><article class="branding-info-block"><p>Описание</p></article></a>';
  const group=body=>'<div class="central-publisher-item"><div class="video-showcase">'+body+'</div></div>';
  const normal=tile.replace('branding-info-block','story');
  const mixed=tile+tile.replace('?erid=test','');
  await fixture('rbc.ru','<main>'+group(tile.repeat(5))+group(normal)+group(mixed)+'</main>',async(p,r,s)=>{
    assert.equal(r.lostControls,0);
    assert.equal(r.signalsBefore-r.signalsAfter,5);
    assert.equal(await p.locator('.video-showcase:visible').count(),2);
    assert.equal(await p.locator('article.story p:visible').count(),1);
    assert.equal(await p.locator('article.branding-info-block p:visible').count(),2);
    const selector='main article';
    const bad=await compare(p,s,[{id:'broad',selector,css:selector+' {display:none!important}'}]);
    assert.equal(bad.status,'regression');
    assert.equal(bad.lostControls,4);
  });
});
test('RBC removes the late marketplace slider without losing a news collection or player',async()=>{
  const action='<a class="card-for-marketplaces-button" href="/offer">Детали</a>';
  const label='<div class="commercial-slider-descriptor"><p>Реклама. Рекламодатель указан</p></div>';
  const news='<a class="link-inline-heading" href="/society/story">Подборка</a>';
  const slider=(body,extra='')=>'<div class="central-publisher-item"><div><div class="commercial-slider">'+body+'</div>'+extra+'</div></div>';
  const ad=slider(action+label);
  await fixture('rbc.ru',`<main>
    ${slider(news)}
    ${ad}
    <div class="central-publisher-item video-anons"><div class="js-video-player-ad"><video controls></video></div></div>
  </main>`,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.equal(r.signalsBefore,1);
    assert.equal(r.signalsAfter,0);
    assert.equal(r.lostControls,0);
    assert.equal(Object.values(r.unique).reduce((a,b)=>a+b),1);
    await p.locator('main').evaluate((el,html)=>el.insertAdjacentHTML('beforeend',html),ad);
    assert.equal(await p.locator('.card-for-marketplaces-button:visible').count(),0);
    await p.locator('main a').first().click({trial:true});
    assert.equal(await p.locator('video[controls]').isVisible(),true);
    const gap=await p.locator('.video-anons').evaluate(e=>e.getBoundingClientRect().top-e.parentElement.firstElementChild.getBoundingClientRect().bottom);
    assert.equal(gap,0);
    assert.equal(await scrollWithRules(p,[],600,0,true),'moved');
    assert.equal(await scrollWithRules(p,[],-600,0,true),'moved');
  });
  await fixture('rbc.ru','<main>'+[
    slider(action),slider(news+label),slider(action+label+news),
    slider(action+label,'<article>Партнёрская статья</article>'),
    slider(action+label+'<iframe title="Эфир"></iframe>'),
    slider(action+label+'<video controls></video>'),
  ].join('')+'</main>',async(p,r)=>{
    assert.equal(await p.locator('.commercial-slider:visible').count(),6);
    assert.equal(r.lostControls,0);
  });
});
test('RBC sidebar promotions without erid require a dedicated primary action',async()=>{
  const cta='<a class="ui-button ui-primary" href="/gift">Выбрать подарок</a>';
  const promo=body=>'<div class="style_promo-aside__demo"><div class="style_promo-header__demo">'+body+'</div></div>';
  await fixture('rbc.ru',`<aside class="aside">${promo(cta)}
    ${promo(cta.replace('ui-primary','ui-secondary'))}
    ${promo(cta+'<a href="/news/item">Новость</a>')}
    ${promo(cta+'<article>Публикация</article>')}
    ${promo(cta+'<iframe title="Эфир"></iframe>')}
    <div class="style_promo-aside__demo">${cta}</div>
  </aside>`,async(p,r)=>{
    assert.equal(await p.locator('.ui-primary').first().isVisible(),false);
    assert.equal(await p.locator('.ui-button:visible').count(),5);
    assert.equal(r.lostControls,0);
  });
});
test('RBC collapses the loaded inter-article banner and keeps the next story and embedded media',async()=>{
  const frame='<iframe scrolling="no" marginwidth="0" marginheight="0" frameborder="0"></iframe>';
  const slot=body=>'<div class="fox-tail with-preloader">'+body+'</div>';
  await fixture('rbc.ru',`<div class="main"><div class="column-central-plus-side">
    <div><article><h1>Первая</h1><p>Текст</p>${slot(frame)}</article>${slot('<div>'+frame+'</div>')}</div>
    <div><article><h1>Вторая</h1><p>Продолжение</p></article>
      ${slot(frame.replace('<iframe','<iframe src="about:blank"'))}
      ${slot(frame+'<a href="/news/item">Материал</a>')}
      ${slot(frame+'<video controls></video>')}
    </div>
  </div></div>`,async(p,r)=>{
    assert.equal(await p.locator('iframe:visible').count(),4);
    assert.equal(await p.locator('article h1:visible, article p:visible, article iframe:visible, video:visible').count(),6);
    assert.equal(r.lostControls,0);
    assert.equal(r.signalsBefore-r.signalsAfter,1);
  });
});
test('RBC article sidebar hides individual ads but keeps mixed blocks and editorial frames',async()=>{
  const frame='<iframe scrolling="no" marginwidth="0" marginheight="0" frameborder="0"></iframe>';
  const link='<a class="banners__tgb__link" href="/offer?a=1&amp;erid=sample">Промо</a>';
  const slot=html=>'<div class="fox-tail with-preloader">'+html+'</div>';
  await fixture('rbc.ru',`<article><h1>Заголовок</h1><p>Текст</p></article>
    <aside class="bside"><div class="sticky-wrapper"><div class="sticky-element">
      ${slot(frame)}${slot(link)}
      ${slot(frame.replace('<iframe','<iframe src="about:blank"'))}
      ${slot(link.replace('erid=', 'offer='))}
      ${slot(frame+'<a href="/news/item">Новость</a>')}
      ${slot(link+'<video controls></video>')}
    </div></div></aside>`,async(p,r)=>{
    assert.equal(await p.locator('.fox-tail:visible').count(),4);
    assert.equal(await p.locator('.fox-tail:visible iframe[src], .fox-tail:visible video, a[href="/news/item"]:visible').count(),3);
    assert.equal(await p.locator('article p:visible').count(),1);
    assert.equal(r.lostControls,0);
    const rule=rulesForHost(rules,'rbc.ru').find(r=>r.selector.includes('.sticky-element'));
    assert.equal(r.unique[rule.id],2);
  });
});
test('RBC hides the timed fullscreen ad, leaving player frames and dialogs accessible',async()=>{
  const timer='<div><svg><circle stroke-dasharray="10" stroke-dashoffset="2"></circle></svg></div>';
  const frame='<div><div><div><iframe scrolling="no" marginwidth="0" marginheight="0" frameborder="0"></iframe></div></div></div>';
  const wrap=content=>'<div><div class="contain">'+content+'</div></div>';
  await fixture('rbc.ru',`
    ${wrap(timer+frame)}${wrap(frame)}
    ${wrap(timer+frame.replace('<iframe','<iframe src="about:blank"'))}
    ${wrap(timer+'<div role="dialog">Диалог</div>'+frame)}
    ${wrap(timer+'<form><input></form>'+frame)}
    ${wrap(timer+'<video controls></video>'+frame)}`,async(p,r)=>{
      assert.equal(await p.locator('.contain').first().isVisible(),false);
      assert.equal(await p.locator('.contain:visible').count(),5);
      assert.equal(await p.locator('.contain iframe:visible').count(),5);
      assert.equal(await p.locator('[role="dialog"]').isVisible(),true);
      assert.deepEqual(Object.values(r.unique),[0,0,0,0,0,1,0,0]);
      assert.equal(r.lostControls,0);
    });
});
test('RBC inline promo hides only the marked card in the article body',async()=>{
  const copy='<div class="with-button-promo-card-summary"><p>Анонс</p></div><div class="with-button-promo-card-descriptor"><p>Реклама курса</p></div>';
  const card='<div class="with-button-promo-card">'+copy+'<div class="with-button-promo-card-action"><a class="with-button-promo-card-button" href="/news/demo?erid=sample">Промо</a></div></div>';
  await fixture('rbc.ru',`<article class="article-feature-item"><div class="m-gutter-b">
    <p>Начало</p><div>${card}</div><p>Продолжение</p>
    <div>${card.replace('?erid=', '?offerId=')}</div>
    <div>${card}<p>Дополнение</p></div>
  </div></article>`,async(p,r)=>{
    assert.equal(await p.locator('.with-button-promo-card:visible').count(),2);
    assert.equal(await p.locator('article p:not(.with-button-promo-card p):visible').count(),3);
    assert.equal(r.lostControls,0);
    assert.equal(Object.values(r.unique)[4],1);
  });
});
test('RBC hides a standalone marked promo card and keeps news and mixed placements',async()=>{
  const link='<a class="with-button-promo-card-button" href="/news/demo?erid=sample">Подробнее</a>';
  const card=(action,extra='')=>`<div class="central-publisher-item"><div><div class="with-button-promo-card">
    <div class="with-button-promo-card-action">${action}</div>${extra}</div></div></div>`;
  await fixture('rbc.ru',`<main>
    ${card(link)}
    ${card(link.replace('?erid=', '?offerId='))}
    ${card(link,'<a href="/news/story">Новость</a>')}
    ${card(link,link.replace('?erid=', '?ref='))}
    ${card(link,'<video controls></video>')}
    ${card(link,'<article>Материал</article>')}
    <a href="/news/other?erid=sample">Ещё материал</a>
  </main>`,async(p,r)=>{
    assert.equal(await p.locator('.central-publisher-item').first().isVisible(),false);
    assert.equal(await p.locator('.central-publisher-item:visible').count(),5);
    assert.equal(await p.locator('main a:visible').count(),8);
    assert.equal(await p.locator('main video:visible, main article:visible').count(),2);
    assert.equal(r.lostControls,0);
    assert.deepEqual(Object.values(r.unique),[0,0,0,0,1,0,0,0]);
  });
});
test('RBC removes labelled placements and late commercial sliders, keeping the player and news',async()=>{
  const slot='<div class="fox-tail with-preloader">Баннер</div>';
  const video='<div class="video-showcase"><a class="video-showcase-card" href="/offer?erid=a">Акция</a></div>';
  const slider='<div class="content-cards"><div class="commercial-slider"><a class="content-card-action" href="/promo?a=1&amp;ERID=b">Промо</a></div></div>';
  const html=`<div class="page">
    <header class="site-header"><nav class="keep">Разделы</nav><div class="wrapper-top-line-branding"><div class="branding-block">
      <a class="branding-block-link" href="/offer?erid=c">Предложение</a>
    </div></div></header>${slot}
    <aside class="aside"><a class="styles_timer-side__sample" href="/offer?erid=d">Таймер</a>
      <div class="style_promo-aside__sample"><a class="ui-button" href="/promo?a=1&amp;erid=e">Купить</a></div>
      ${slot}<article class="keep">Новость</article></aside>
    <aside class="bside"><div class="sticky-container"><div class="BsideBannerMainPage_right-wrapper__sample">${slot}</div></div></aside>
    <main><div class="central-publisher-item">${video}</div><div class="central-publisher-item">${slider}</div>
      <div class="central-publisher-item keep"><div class="video-anons"><iframe title="Плеер"></iframe></div></div>
      <a class="keep" href="/news/sample">Материал</a></main></div>`;
  await fixture('rbc.ru',html,async(p,r)=>{
    assert.equal(r.status,'ok');
    assert.equal(r.lostControls,0);
    assert.deepEqual(Object.values(r.unique).sort(),[0,0,0,0,1,2,2,3]);
    assert.equal(await p.locator('.keep:visible').count(),4);
    assert.equal(await p.locator('iframe').isVisible(),true);
    await p.locator('main').evaluate((main,markup)=>main.insertAdjacentHTML('beforeend',markup),'<div class="central-publisher-item">'+slider+'</div>');
    assert.equal(await p.locator('.commercial-slider:visible,.fox-tail:visible').count(),0);
  });
});
test('RBC preserves mixed sliders, editorial embeds and links without a separate erid parameter',async()=>{
  await fixture('rbc.ru',`<div class="page">
    <div class="central-publisher-item keep"><div class="video-showcase">
      <a class="video-showcase-card" href="/promo?erid=x">Партнёр</a><a href="/news/item">Новость</a>
    </div></div>
    <div class="wrapper-top-line-branding keep"><div class="branding-block"><a class="branding-block-link" href="/?offerId=x">Каталог</a></div></div>
    <div class="fox-tail with-preloader keep"><article>Материал</article></div>
    <aside class="aside"><a class="styles_timer-side__test keep" href="/schedule">Расписание</a>
      <div class="style_promo-aside__test keep"><input type="search"><a class="ui-button" href="/?erid=x">Поиск</a></div></aside>
    </div>`,async p=>assert.equal(await p.locator('.keep:visible').count(),5));
});
test('Unknown ads produce review. Navigation is ignored. Detail URL is sanitized.',async()=>{
  await fixture('pikabu.ru','<nav><span>Реклама</span></nav><button>Реклама</button><a href="https://example.org/story/link">Чужая</a><a href="https://pikabu.ru/story/post?click=123#x">Пост</a>',async(p,r,s)=>{
    assert.equal(r.status,'review');assert.equal(r.signalsAfter,1);
    assert.equal(await nextPage(p,s),'https://pikabu.ru/story/post');
  });
});
test('Only independent visible hiding targets justify a rule',async()=>{
  await fixture('pikabu.ru','<aside class="promo"><span class="badge">Акция</span></aside><div class="extra">Блок</div>',async(p,r,s)=>{
    const hide=(id,selector)=>({id,selector,css:selector+' { display:none !important; }'});
    const observed=await compare(p,s,[hide('outer','.promo'),hide('inner','.badge'),
      hide('extra','.extra'),hide('same','div.extra')]);
    assert.deepEqual(observed.hits,{outer:1,inner:1,extra:1,same:1});
    assert.deepEqual(observed.unique,{outer:1,inner:0,extra:0,same:0});
  });
});
test('CSS corrections must change a computed property with the rest of the list active',async()=>{
  await fixture('pikabu.ru','<div class="box"><div class="tile">Текст</div></div><aside class="promo"><p>Скрытый текст</p></aside>',async(p,_,s)=>{
    const fix=(id,selector,style)=>({id,selector,style,css:selector+' { '+style+' }'});
    const rules=[
      {id:'hide',selector:'.promo',css:'.promo {display:none !important}'},
      fix('invisible','aside p','color: red !important;'),
      fix('same','.tile','margin-top: 0 !important;'),
      fix('earlier','.tile','color: red !important;'),
      fix('later','div.tile','color: blue !important;'),
      fix('wrapper','.box','display: contents !important;')
    ];
    const r=await compare(p,s,rules);
    assert.ok(rules.every(rule=>r.hits[rule.id]===1));
    assert.deepEqual(r.styleEffects,{invisible:0,same:0,earlier:0,later:1,wrapper:1});
    assert.equal(await p.locator('.box').evaluate(e=>getComputedStyle(e).display),'block');
    assert.equal(await p.locator('.promo').isVisible(),true);
  });
});
test('Audit treats erid as a parameter and ignores product offerId',async()=>{
  await fixture('market.yandex.ru','<a href="/reviews?offerId=123">Отзывы</a><a href="/card?a=1&amp;offerId=123">К товару</a>',async(p,r,s)=>{
    assert.equal(r.signalsAfter,0);
    await p.setContent('<p>'+'Товар '.repeat(30)+'</p><input id="header-search"><a href="/?erid=x">Один</a><a href="/?a=1&amp;ERID=y">Два</a>');
    const marked=await compare(p,s,[]);
    assert.equal(marked.unresolved.erid,2);
    assert.equal(marked.status,'review');
  });
});
test('4PDA follows the public headline, not a teaser or a comment link',async()=>{
  const site=sites.find(s=>s.domain==='4pda.to');
  assert.deepEqual(site.pages,['https://4pda.to/','https://4pda.to/forum/']);
  const base=site.pages[0]+'2026/01/01/';
  await fixture(site.domain,`<article class="post"><a href="${base}1/#comments">Комментарии</a>
    <h2><a href="${base}2/?src=test">Материал</a></h2></article>
    <a href="/forum/index.php?showforum=1">Раздел</a>`,async(p,r,s)=>{
    assert.equal(await nextPage(p,s),base+'2/');
    assert.equal(await p.locator(s.controls).count(),2);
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

test('Daily compares matching viewports, including lost access and new signals',()=>{
  const sample={site:'example.org',page:1,width:1120,pos:'top',status:'ok',signalsAfter:0,hits:{a:1}};
  const wide={...sample,width:1500};
  assert.deepEqual(changesSince([sample,wide],[wide,sample]),[]);
  const effects={...sample,unique:{a:1},styleEffects:{b:0}};
  assert.deepEqual(changesSince([effects],[{...effects,unique:{a:0},styleEffects:{b:1}}])[0].changed,
    ['unique','styleEffects']);
  const changes=changesSince([sample,wide],[
    {...wide,hits:{a:0},signalsAfter:1,status:'review'},
    {site:sample.site,page:1,width:1120,status:'unavailable',http:403},
  ]);
  assert.equal(changes.length,2);
  assert.deepEqual(changes[0].changed,['status','signalsAfter','hits']);
  assert.equal(changes[1].from,'ok');
  assert.equal(changes[1].to,'unavailable');
  assert.equal(withScroll({...sample,status:'regression'},'uncertain').status,'regression');
  assert.equal(withScroll(sample,'uncertain').status,'review');
  assert.equal(withScroll({status:'unavailable'},'blocked').status,'unavailable');
});

test('Daily measures real wheel input with CSS and isolates a new scroll lock',async()=>{
  await fixture('pikabu.ru','<article>Публикация</article>',async(p,r)=>{
    assert.equal(await scrollWithRules(p,[],500,0),'moved');
    assert.equal(await scrollWithRules(p,[],-500,0),'moved');
    const locked=await scrollWithRules(p,[{css:'html { overflow: hidden !important }'}],500,0);
    assert.equal(locked,'blocked');
    assert.equal(withScroll(r,locked).status,'regression');
    assert.equal(await p.evaluate(()=>getComputedStyle(document.documentElement).overflowY),'visible');
    await p.addStyleTag({content:'html { overflow: hidden }'});
    await p.evaluate(()=>scrollTo(0,0));
    assert.equal(await scrollWithRules(p,[],500,0),'uncertain');
  });
});

test('A delayed scroll or one consumed wheel event does not implicate the filter',async()=>{
  await fixture('pikabu.ru','<article>Публикация</article>',async p=>{
    const css=[{css:'.promo { display:none !important }'}];
    await p.evaluate(()=>{
      window.addEventListener('wheel',e=>{
        e.preventDefault();
        setTimeout(()=>window.scrollBy(0,240),650);
      },{passive:false,once:true});
    });
    assert.equal(await scrollWithRules(p,css,500,700),'moved');
    assert.equal(await p.evaluate(()=>scrollY),240);
    await p.evaluate(()=>window.addEventListener('wheel',e=>e.preventDefault(),{passive:false,once:true}));
    assert.equal(await scrollWithRules(p,css,500,0),'moved');
  });
});

test('A sticky header is only harmless when centering makes the same link reachable',async()=>{
  const base='<header class="wdp-header-module__header" style="position:fixed;inset:0 0 auto;height:90px;background:white;z-index:2">Шапка</header>';
  await fixture('rutube.ru',base+'<main><a href="/video/test" style="position:absolute;top:760px">Ролик</a></main>',async(p,r,s)=>{
    await p.evaluate(()=>window.scrollTo(0,720));
    const compareWith=css=>compare(p,s,[{id:'cover',selector:'header',style:css,css:'header{'+css+'}'}]);
    await p.addStyleTag({content:'header{height:1px!important}'});
    const normal=await compareWith('height:90px!important');
    assert.equal(normal.covered,0);
    assert.equal(await p.evaluate(()=>scrollY),720);
    const stuck=await compareWith('height:100vh!important');
    assert.equal(stuck.covered,1);
    assert.equal(stuck.status,'review');
    assert.equal(await p.evaluate(()=>scrollY),720);
  });
});

test('Daily recognizes an inner scroller and short content',async()=>{
  await fixture('pikabu.ru','<div id="list" style="position:fixed;inset:0;overflow:auto"><div style="height:2500px"></div></div>',async p=>{
    assert.equal(await scrollWithRules(p,[],500,0),'moved');
    assert.equal(await p.evaluate(()=>scrollY),0);
    await p.evaluate(()=>document.querySelector('#list').scrollTop=0);
    await p.addStyleTag({content:'html,body {overflow:hidden; height:100%; min-height:0; margin:0}'});
    const lock=[{css:'#list {overflow-y:hidden !important}'}];
    assert.equal(await scrollWithRules(p,lock,500,0),'blocked');
    await p.setContent('<p>Короткая страница</p>');
    assert.equal(await scrollWithRules(p,[],500,0),'edge');
  });
});

test('Unexpected page widening, covered controls and loss of interaction prevent a clean result',async()=>{
  await fixture('pikabu.ru','<div id="box">Контент</div><div id="cover"></div>',async(p,r,s)=>{
    const check=css=>compare(p,s,[{css,selector:'#box',style:css,id:'example'}]);
    const wider=await check('#box { width: 4000px }');
    assert.equal(wider.status,'regression');
    assert.ok(wider.overflow>8);
    const covered=await check('#cover {position:fixed;inset:0;z-index:10}');
    assert.ok(covered.covered>0);
    assert.equal(covered.status,'review');
    const disabled=await check('input { display: none }');
    assert.equal(disabled.status,'regression');
    assert.equal(disabled.lostInteraction,true);
    assert.equal(await p.locator('input').isVisible(),true);
  });
});

test('Only the two agreed Music close buttons and time limits are allowed',()=>{
  const raw=readFileSync('filter.txt','utf8');
  const actions=rules.filter(r=>r.scriptlet);
  assert.deepEqual(actions.map(r=>r.scriptlet.args.slice(1)),[
    ['clickType:native','','','60'],['clickType:native','','','10'],
  ]);
  for (const action of actions) {
    assert.deepEqual(action.domains,['music.yandex.ru']);
    assert.equal(action.css,undefined);
    assert.equal(action.scriptlet.args[0],action.selector);
    const source=raw.split(/\r?\n/)[action.line-1];
    for (const unsafe of [
      source.replace('music.yandex.ru','yandex.ru'),source.replace('Закрыть','Купить'),
      source.replace('trusted-click-element','trusted-set-cookie'),source.replace(action.selector,'button'),
      source.replace(action.scriptlet.args.at(-1),'90'),source.replace('music.yandex.ru','music.yandex.ru,mail.yandex.ru'),
    ]) assert.throws(()=>load(raw.replace(source,unsafe)));
  }
  const [action]=actions;
  const line=raw.split(/\r?\n/)[action.line-1];
  for (const unsafe of [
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

test('Music: a short page needs usable search and player controls even when the Plus copy disappears',async()=>{
  const p=await browser.newPage({viewport:{width:1120,height:810}});
  try {
    const site=sites.find(s=>s.domain==='music.yandex.ru');
    const active=rulesForHost(rules,site.domain);
    const ui='<a href="/search">Поиск</a><main><section class="VibePlayerBar_root__test"><button aria-label="Воспроизведение">Играть</button></section></main>';
    const plus='<div class="VibePageFreemiumBlock_root__test">'+'Подписка '.repeat(15)+'</div>';
    await p.setContent(ui+plus);
    const r=await compare(p,site,active);
    assert.equal(r.status,'ok');
    assert.equal(r.blockedAfter,false);
    assert.equal(r.lostControls,0);
    const selector='main button';
    assert.equal((await compare(p,site,[...active,{id:'bad',selector,css:selector+' {display:none!important}'}])).status,'regression');
    for (const html of [ui.replace('<button ','<button disabled '),ui.replace('<main>','<main inert>'),
      ui.replace('<a ','<a aria-hidden="true" '),ui.replace('/search','/other'),ui+'Проверка браузера']) {
      await p.setContent(html);
      assert.equal((await compare(p,site,active)).status,'unavailable');
    }
  } finally { await p.close() }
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

const musicOffer=`<div data-floating-ui-portal><div role="dialog" aria-modal="true" class="PaywallModal_root__demo">
  <div class="PaywallModal_content__demo">
    <header class="PaywallModal_header__demo"><button type="button" class="PaywallModal_closeButton__demo" aria-label="Закрыть">×</button></header>
    <div class="PaywallRU_root__demo"><ul class="TopSectionRU_services__demo"><li>Сервисы</li></ul><button>Подключить</button></div>
  </div></div></div>`;
const musicAction=rules.find(r=>r.scriptlet && r.selector.includes('PaywallModal_closeButton'));
test('Music: close only the introductory Plus offer, leave forms and later offers alone',async()=>{
  const other=[
    musicOffer.replace('TopSectionRU_services','Account'),
    musicOffer.replace('<ul','<form></form><ul'),musicOffer.replace('<ul','<input><ul'),
    musicOffer.replace('Закрыть','Купить'),musicOffer.replace('type="button"','type="submit"'),
    musicOffer.replace('type="button"','type="button" form="billing"'),
    musicOffer.replace('PaywallModal_root','CommunicationModal_root'),
    musicOffer.replace('aria-modal="true"','aria-modal="false"'),
  ].join('');
  await fixture('music.yandex.ru','<main><a href="/search">Поиск</a><button aria-label="Воспроизведение">Играть</button></main>'+other,async(p,r,site)=>{
    assert.equal(r.hits[musicAction.id],0);
    await p.evaluate(()=>{
      document.body.dataset.clicks='';
      document.addEventListener('click',e=>{
        document.body.dataset.clicks+=e.target.textContent;
        if (!e.target.matches('#intro button[aria-label="Закрыть"]')) return;
        document.querySelector('#intro').remove();
        document.querySelector('main').removeAttribute('aria-hidden');
        document.querySelector('main button').focus();
      });
    });
    await p.addScriptTag({content:scriptlets.invoke(musicAction.scriptlet)});
    await p.evaluate(html=>{
      document.querySelector('main').setAttribute('aria-hidden','true');
      document.body.insertAdjacentHTML('beforeend','<div id="intro">'+html+'</div>');
    },musicOffer);
    await p.locator('#intro').waitFor({state:'detached',timeout:2200});
    assert.equal(await p.locator('main button:focus').count(),1);
    assert.equal(await p.locator('main').getAttribute('aria-hidden'),null);
    await p.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),musicOffer);
    const repeated=await compare(p,site,[musicAction]);
    assert.equal(repeated.status,'review');
    assert.equal(repeated.hits[musicAction.id],1);
    assert.equal(await p.locator('body').getAttribute('data-clicks'),'×');
  });
});
test('Music: an offer that first appears after the ten-second window receives no click',async()=>{
  await fixture('music.yandex.ru','<a href="/search">Поиск</a>',async p=>{
    await p.clock.install();
    await p.evaluate(()=>document.addEventListener('click',()=>document.body.dataset.clicked='yes'));
    await p.addScriptTag({content:scriptlets.invoke(musicAction.scriptlet)});
    await p.clock.runFor(10100);
    await p.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),musicOffer);
    await p.clock.runFor(500);
    assert.equal(await p.locator(musicAction.selector).count(),1);
    assert.equal(await p.locator('body').getAttribute('data-clicked'),null);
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
  await fixture('e1.ru','<div>Реклама</div>',async(p,r,site)=>{
    assert.equal(r.status,'review');
    assert.equal(r.signalsAfter,1);
    const noRules=await compare(p,site,[]);
    assert.equal(noRules.status,'review');
    assert.equal(noRules.signalsAfter,1);
    assert.deepEqual(noRules.hits,{});
  });
});

const orb='<a data-testid="orb-global-bar-monetization-item" href="https://360.yandex.ru/premium-plans?from=menu">+1 ТБ</a>';
const storage='<div data-test-id="space-promo-block"><a data-testid="space-promo-block-button">Место</a></div>';
const quota='<button data-testid="space-bar-block">Свободное место</button>';
const accountPages={
  '360.yandex.ru':['','<button>Выбор тарифа</button>'],
  'forms.yandex.ru':['','<button>Создать форму</button>'],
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
for (const [host,[promo,keep]] of Object.entries(accountPages))
for (const domain of [host,host.replace('.yandex.ru','.ya.ru')]) test(domain+' preserves account controls',async()=>{
  const ads=domain===host ? orb+promo : (orb+promo).replaceAll('360.yandex.ru','360.ya.ru');
  await fixture(domain,`<div id="ads">${ads}</div><div id="keep">${keep}
    <button data-testid="orb-global-bar-user-button">Аккаунт</button>
    <a data-testid="orb-global-bar-monetization-item" href="https://360.yandex.ru/my-space">Управлять тарифом</a>
    <a href="https://360.yandex.ru/premium-plans">Тарифы в настройках</a></div>`,async(p,r)=>{
    assert.equal(r.lostControls,0);
    assert.equal(await p.locator('#ads > :visible').count(),0);
    assert.equal(await p.locator('#keep *').filter({visible:false}).count(),0);
    const direct=rules.filter(rule=>rule.domains.includes(domain) && !rule.style);
    assert.ok(direct.length && direct.every(rule=>r.hits[rule.id]===1));
  });
});

test('Short hosts share rules and stay inside their own service',async()=>{
  for (const site of JSON.parse(readFileSync('sites.json','utf8')).filter(s=>s.aliases)) {
    for (const alias of site.aliases) {
      const short=sites.find(s=>s.domain===alias);
      assert.ok(short);
      const ids=host=>rules.filter(r=>r.domains.includes(host)).map(r=>r.id);
      assert.deepEqual(ids(alias),ids(site.domain));
      if (site.manual) {
        assert.equal(short.manual,true);
        assert.equal(short.pages,undefined);
      } else {
        assert.equal(new URL(short.pages[0]).hostname,alias);
        assert.ok(validDestination(short,site.pages[0]));
        assert.ok(!validDestination(short,'https://'+site.domain+'.example.com/'));
      }
    }
  }
  assert.throws(()=>publicUrl('https://eda.yandex.ru/search?query=food&uid=1',{domain:'eda.yandex.ru'}));
  assert.throws(()=>publicUrl('https://eda.yandex.ru/account?query=food',{domain:'eda.yandex.ru'}));
  await fixture('market.ya.ru',`<div data-auto="searchOrganic">
    <a href="https://other.example/card/a">Чужой сайт</a>
    <a href="https://market.yandex.ru/card/a?track=123">Товар</a></div>
    <div id="HeaderDesktop" style="margin-top:8px">Поиск</div>
    <div data-apiary-widget-name="@monetize/HeaderContent">Доставка</div>`,async(p,r,s)=>{
    assert.equal(await nextPage(p,s),'https://market.yandex.ru/card/a');
    assert.equal(await p.getByText('Доставка').isVisible(),true);
    assert.equal(await p.locator('#HeaderDesktop').evaluate(e=>getComputedStyle(e).marginTop),'8px');
  });
});

for (const domain of ['eda.yandex.ru','eda.yandex']) test(domain+' preserves restaurants and address dialog',async()=>{
  const late='<div><div data-skip-visibility><button data-skip-visibility>Реклама</button></div><a data-show-uid="demo" rel="nofollow" href="/promo">Акция</a></div>';
  const banner='<div><div class="urbanads-dark"><button>Реклама</button></div></div>';
  const place='<article><span data-testid="place-snippet-title">Кафе</span><i data-testid="snippet-advertisement-icon">i</i></article>';
  await fixture(domain,`<main><input data-testid="search-input">
    <div id="late"><div><section>${late}</section><button>Назад</button></div></div>
    <div id="carousel"><div><section>${banner.repeat(10)}</section><button>Вперёд</button></div></div>
    <div><div><section>${banner}${place}</section></div></div>
    <div role="dialog">Адрес доставки</div><button>Корзина</button>
    <div data-testid="place-header-title">Выдача</div></main>
    <footer><div data-footer-slot="appDownload"><section>Скачать</section></div>
    <div data-footer-slot="staticLinks"><a href="/help">Помощь</a></div></footer>`,async(p,r)=>{
    assert.equal(r.lostControls,0);
    assert.equal(await p.locator('#carousel').isVisible(),false);
    assert.equal(await p.locator('#late').isVisible(),false);
    await p.locator('#late section').evaluate((n,html)=>n.insertAdjacentHTML('beforeend',html),place);
    assert.equal(await p.locator('#late article').isVisible(),true);
    await p.locator('#late article').evaluate(n=>n.remove());
    assert.equal(await p.getByText('Скачать').isVisible(),false);
    assert.equal(await p.locator('article:visible, [role=dialog]:visible, footer a:visible').count(),3);
    assert.equal(await p.getByText('Корзина').isVisible(),true);
    assert.equal(await p.getByText('Реклама',{exact:true}).filter({visible:true}).count(),1);
    assert.equal(r.status,'review');
  });
});

for (const [domain,width,height] of [['disk.yandex.ru',2064,1297],['disk.ya.ru',1120,810]])
test(domain+' keeps profile and quota in view while scrolling a long listing',async()=>{
  const p=await browser.newPage({viewport:{width,height}});
  try {
    await p.setContent(`<!doctype html><html class="m-client"><style>
      html,body{margin:0;overflow:auto}body,.root__wrapper{display:flex}#app{width:100%}
      [data-testid=mf-smart-global-bar],.LeftColumn__Content{position:sticky;top:0;height:100vh;width:64px}
      button{position:absolute;bottom:32px;width:32px;height:32px}article{height:54px}
      </style><body><div id="app"><div class="root root_page_listing"><div class="root__wrapper">
      <div data-testid="mf-smart-global-bar"><button data-testid="orb-global-bar-user-button">Я</button></div>
      <div class="LeftColumn__Content"><button data-testid="space-bar-block">ГБ</button></div>
      <main>${'<article>Файл</article>'.repeat(70)}</main></div></div></div></body></html>`);
    const y=()=>p.locator('button').evaluateAll(buttons=>buttons.map(e=>e.getBoundingClientRect().top));
    const initial=await y();
    await p.evaluate(()=>window.scrollTo(0,innerHeight));
    assert.ok((await y()).every(top=>top<0));
    await p.addStyleTag({content:rulesForHost(rules,domain).map(r=>r.css).join('\n')});
    for (const offset of [0,height,3500]) {
      await p.evaluate(pos=>window.scrollTo(0,pos),offset);
      assert.deepEqual(await y(),initial);
    }
    assert.ok(await p.locator('article').last().evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
    await p.evaluate(()=>document.body.style.overflow='hidden');
    assert.equal(await p.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
    await p.evaluate(()=>{document.body.removeAttribute('style');document.querySelector('.root').classList.remove('root_page_listing')});
    assert.equal(await p.evaluate(()=>getComputedStyle(document.body).overflowY),'auto');
  } finally { await p.close() }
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
