import { scope, publicUrl } from './lists.mjs';

// This function runs inside an isolated test page. Return counts, never page text or URLs.
function inspect({site,rules,measureUnique=false}) {
  const visible = el => {
    if (!el || !el.checkVisibility({opacityProperty:true, visibilityProperty:true})) return false;
    const r = el.getBoundingClientRect();
    // The E1 floating player has a zero-height host. Its visible frame is
    // positioned independently in the open shadow root.
    if (site.domain==='e1.ru' && el.matches('body > #moevideo:empty') && el.shadowRoot)
      return [...el.shadowRoot.querySelectorAll('iframe')].some(visible);
    return r.width > 1 && r.height > 1;
  };
  const all = s => [...document.querySelectorAll(s)];
  const text = document.body?.innerText.trim() || '';
  const gate = /(?:я не робот|докажите, что вы не робот|подтвердите, что вы (?:человек|не робот)|проверка браузера|доступ ограничен|just a moment|verify you are human)/i;
  const blocked = gate.test(document.title+' '+text.slice(0,380)) ||
    /\/(showcaptcha|captcha|challenge)(?:[/?]|$)/i.test(location.pathname) ||
    text.length<100 || (site.guard && !all(site.guard).some(visible));
  const markers = all('button,span,small,div,p,label,[aria-label]').filter(e=>{
    if (e.children.length>1 || e.closest('footer,nav,[data-marker="footer"]')) return false;
    const value=(e.getAttribute('aria-label') || e.textContent).trim();
    if (e.closest('a[href*="/mediakit/"],a[href="/ads"],a[href="/adbook/"],a[href^="//ads.vk.ru/"]')) return false;
    return value.length<120 && /^(?:(?:соц)?реклама|спонсорские товары|промо|sponsored|advertisement|о рекламодателе|информация о рекламе|реклама\s*[·•].*erid.*)$/i.test(value) && visible(e);
  });
  // A substring match also flags ordinary product links with offerId.
  const signals = [...(site.signals||[]),'a:is([href*="?erid=" i],[href*="&erid=" i])', 'iframe[src*="/banners/"]'];
  const matches=signals.map(s=>all(s).filter(visible));
  const candidates = new Set([...markers,...matches.flat()]);
  const hits={}, unique={};
  const hiding=new Map(), owners=new Map();
  for (const rule of rules) {
    const nodes=all(rule.selector);
    const shown=nodes.filter(visible);
    hits[rule.id]=shown.length;
    if (!measureUnique || rule.style || rule.scriptlet) continue;
    hiding.set(rule.id,shown);
    // An element matched by multiple hiding rules has no exclusive owner.
    for (const node of nodes) owners.set(node,owners.has(node) ? null : rule.id);
  }
  for (const [id,nodes] of hiding) {
    unique[id]=nodes.filter(node=>{
      for (let el=node;el;el=el.parentElement)
        if (owners.has(el) && owners.get(el)!==id) return false;
      return true;
    }).length;
  }
  const essential = 'h1,input[type="search"],#header-search,[id^="wishlist-toggle-"],[data-marker="item-title"],[data-ftid="bull_title"],[data-marker="item-view/item-price"],a[href="/my/cart"],[data-auto="cartButton"],.ListingItemTitle__link,.CardTitle,.story__title';
  // Both sites use editorial markup for paid headlines. Only exempt
  // explicitly labelled feed ads, never a standalone story or its discussion.
  const controls=all(site.controls ? essential+','+site.controls : essential).filter(el=>{
    if (!visible(el)) return false;
    if (site.domain==='e1.ru' &&
        el.matches('[data-creative^="inread"] [class*="creativeContainer_"] > h1:not([id])')) return false;
    if (site.domain==='pikabu.ru' && el.matches('.story__title, .story__content, .story__footer')) {
      const card=el.closest('article.story');
      if (card?.matches('.stories-feed__container > article.story[data-comments="0"]') &&
          card.querySelector('.story__header .story__labels > a.story__sponsor') &&
          card.querySelector('.story__sponsor_disclaimer, .story__advert-info')) return false;
    }
    return true;
  });
  const covered=controls.filter(el=>{
    if (!el.matches('a,button,input,[role="button"]')) return false;
    const {left,top,width,height}=el.getBoundingClientRect();
    const x=left+width/2, y=top+height/2;
    if (x<0 || x>=innerWidth || y<0 || y>=innerHeight) return false;
    const hit=document.elementFromPoint(x,y);
    if (!hit || el.contains(hit) || hit.contains(el)) return false;
    if (site.domain==='e1.ru' && el.matches('a[href*="/text/"]')) {
      // The headline is also a link over the clickable image on the same card.
      if (hit.closest('a')?.href===el.href) return false;
      // A partially scrolled link may still be actionable below the sticky bar.
      const bar=hit.closest('header [class*="sticky_"]');
      if (bar) {
        const edge=bar.getBoundingClientRect().bottom;
        const bottom=Math.min(top+height,innerHeight);
        if (bottom-edge>=4 && el.contains(document.elementFromPoint(x,(edge+bottom)/2))) return false;
      }
    }
    return true;
  }).length;
  return {blocked:!!blocked,hits,unique,signals:candidates.size,
    signalCounts:{labels:markers.length,site:matches.slice(0,-2).map(m=>m.length),erid:matches.at(-2).length,frames:matches.at(-1).length},
    controls:controls.length,covered,
    overflow:Math.max(0,(document.scrollingElement||document.documentElement).scrollWidth-innerWidth),
    interactive:all('a[href],button,input,[role="button"]').some(visible),
    locked:document.body && getComputedStyle(document.body).overflowY==='hidden'};
}

// Run synchronously on our temporary stylesheet. Disable one correction at a
// time, leaving all other rules in place. Only counts leave the test page.
function measureStyles(tag,rules) {
  const sheet=tag.sheet;
  const effects={};
  if (!sheet || sheet.cssRules.length!==rules.length) return effects;
  for (const [i,rule] of rules.entries()) {
    if (!rule.style) continue;
    const nodes=[...document.querySelectorAll(rule.selector)];
    effects[rule.id]=0;
    if (!nodes.length) continue;
    const entry=sheet.cssRules[i];
    const props=[...entry.style];
    const read=el=>{
      if (!el.checkVisibility({opacityProperty:true,visibilityProperty:true})) return null;
      const rect=el.getBoundingClientRect();
      if (rect.width<=1 || rect.height<=1) return null;
      const css=getComputedStyle(el);
      return props.map(name=>css.getPropertyValue(name));
    };
    const applied=nodes.map(read);
    const selector=entry.selectorText;
    try {
      entry.selectorText=':not(*)';
      effects[rule.id]=nodes.filter((el,index)=>{
        const a=applied[index],b=read(el);
        // A display:contents wrapper can lose its own box.
        return a && b ? a.some((v,k)=>v!==b[k]) : a!==b;
      }).length;
    } finally { entry.selectorText=selector }
  }
  return effects;
}

export async function compare(page,site,rules) {
  // Profile-only ExtendedCss is exercised with AdGuard on offline fixtures.
  rules=rules.filter(r=>!r.extended);
  const before = await page.evaluate(inspect,{site,rules,measureUnique:true});
  if (before.blocked) return {status:'unavailable'};
  // Never click on live pages. A matching scriptlet target remains visible for review.
  const css=rules.filter(r=>r.css);
  const content=css.map(r=>r.css).join('\n');
  let after=before,styleEffects={};
  if (content) {
    const style=await page.addStyleTag({content});
    try {
      after=await page.evaluate(inspect,{site,rules});
      if (css.some(r=>r.style)) styleEffects=await style.evaluate(measureStyles,css);
    }
    finally { await style.evaluate(el=>el.remove()) }
  }
  const remaining=rules.filter(r=>!r.style && after.hits[r.id]).length;
  const lost=before.controls>after.controls || (before.interactive && !after.interactive);
  const overflow=Math.max(0,after.overflow-before.overflow);
  const covered=Math.max(0,after.covered-before.covered);
  const locked=rules.some(r=>r.style?.includes('overflow-y') && before.hits[r.id]) && after.locked;
  const status=lost || locked || after.blocked || overflow>8 ? 'regression' :
    remaining || after.signals || covered ? 'review' : 'ok';
  return {status,signalsBefore:before.signals,signalsAfter:after.signals,remaining,
    overflow,covered,lostInteraction:before.interactive && !after.interactive,blockedAfter:after.blocked,
    ...(after.signals && {unresolved:after.signalCounts}),
    lostControls:Math.max(0,before.controls-after.controls),locked:!!locked,hits:before.hits,unique:before.unique,styleEffects};
}

export function validDestination(site,url) {
  const u = new URL(url);
  return u.protocol==='https:' && !u.port && !u.username && !u.password &&
    [site.domain,...(site.redirects||[])].some(d=>scope(u.hostname,d));
}

export async function nextPage(page,site) {
  const f=site.follow;
  const links=await page.locator(f.link).evaluateAll(nodes=>nodes.filter(a=>a.getBoundingClientRect().width>1).map(a=>a.href));
  for (const href of links) {
    try {
      const u=new URL(href);
      u.search=''; u.hash='';
      if (u.pathname.startsWith(f.prefix) && (!f.pattern || new RegExp(f.pattern).test(u.pathname))) {
        // A short host can link directly to its canonical product page.
        const domain=[site.domain,...(site.redirects||[])].find(d=>scope(u.hostname,d));
        if (domain) return publicUrl(u,{domain}).href;
      }
    } catch { /* Skip external and non-HTTP links. */ }
  }
}

export function updateHistory(previous,results,rules,date) {
  const history={...previous};
  for (const r of rules) {
    if (r.manualCheck) continue;
    const rows=results.filter(x=>r.domains.includes(x.site) && x.status!=='manual');
    if (!rows.length) continue;
    const old=previous[r.id] || {misses:0};
    if (rows.some(x=>x.hits?.[r.id]>0)) history[r.id]={date,misses:0};
    else if (!r.scriptlet && rows.every(x=>x.hits) && rows.some(x=>Object.hasOwn(x.hits,r.id)) && old.date!==date)
      history[r.id]={date,misses:old.misses+1};
  }
  return history;
}
