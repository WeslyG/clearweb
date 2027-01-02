import { scope, publicUrl } from './lists.mjs';

// This function runs inside an isolated test page. Return counts, never page text or URLs.
function inspect({site,rules}) {
  // Take both measurements in one browser task. A feed can recycle dozens
  // of links between two Playwright calls, even when CSS has no effect.
  const initialY=scrollY;
  const before=sample(true);
  const css=rules.filter(r=>r.css);
  if (before.blocked || !css.length) return {before,after:before,styleEffects:{}};
  const tag=document.createElement('style');
  tag.textContent=css.map(r=>r.css).join('\n');
  document.head.append(tag);
  try {
    const after=sample();
    const styleEffects=css.some(r=>r.style) ? measureStyles(tag,css) : {};
    return {before,after,styleEffects};
  } finally {
    tag.remove();
    // Centering a link can change Chrome's scroll anchor while ads are hidden.
    // Restore the original offset only once the full layout is back.
    if (scrollY!==initialY) window.scrollTo({top:initialY,behavior:'instant'});
  }

  function sample(measureUnique=false) {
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
    // The ya.ru homepage can contain fewer than 100 characters once the feed is hidden.
    const guarded=site.guard && all(site.guard).some(visible);
    const compactHome=site.domain==='ya.ru' && guarded && all('main > .headline').some(visible);
    // During Music hydration the Plus offer can account for most of the text.
    // Require both real controls, not a sidebar link on a loading screen.
    const usable=el=>visible(el) && el.tabIndex>=0 && !el.closest('[inert],[aria-hidden="true"],[aria-disabled="true"],:disabled');
    const compactPlayer=site.domain==='music.yandex.ru' && text.length<100 &&
      all('a[href="/search"]').some(usable) &&
      all('main [class*="VibePlayerBar_root__"] button[aria-label="Воспроизведение"]').some(usable);
    const blocked = !!document.querySelector('#main-frame-error .error-code') || gate.test(document.title+' '+text.slice(0,380)) ||
      (site.domain==='wildberries.ru' && /возможно,?\s+нужно выключить VPN/i.test(text.slice(0,500))) ||
      /\/(showcaptcha|captcha|challenge)(?:[/?]|$)/i.test(location.pathname) ||
      (text.length<100 && !compactHome && !compactPlayer) || (site.guard && !guarded);
    // Keep labels and links of paid publications visible. Count them separately.
    const preserved=new Set(site.preserve ? all(site.preserve).filter(visible) : []);
    const markers = all('button,span,small,div,p,label,[aria-label]').filter(e=>{
      if (e.children.length>1 || e.closest('footer,nav,[data-marker="footer"]')) return false;
      // Wildberries inserts a WORD JOINER between letters of its ad disclosure.
      const value=(e.getAttribute('aria-label') || e.textContent).replaceAll('\u2060','').trim();
      if (e.closest('a[href*="/mediakit/"],a[href="/ads"],a[href="/adbook/"],a[href^="//ads.vk.ru/"]')) return false;
      return value.length<120 && /^(?:(?:соц)?реклама|спонсорские товары|промо|sponsored|advertisement|о рекламодателе|информация о рекламе|реклама\s*[·•].*erid.*)$/i.test(value) && visible(e);
    });
    // A substring match also flags ordinary product links with offerId.
    const signals = [...(site.signals||[]),'a:is([href*="?erid=" i],[href*="&erid=" i])', 'iframe[src*="/banners/"]'];
    const matches=signals.map(s=>all(s).filter(el=>{
      if (!visible(el)) return false;
      if (site.domain!=='gazeta.ru' || el.id!=='adfox_btf_mid') return true;
      // A home link can replace the ad. Flag any reserved space beyond the link.
      const link=el.querySelector(':scope > a[href="/"]:only-child');
      return !visible(link) || el.offsetHeight>link.offsetHeight+2;
    }));
    // Some paid articles repeat their disclosure outside the header in a wrapper
    // with generated class names. Only the exact disclosure text belongs to the post.
    if (site.paidPosts) for (const el of markers) {
      if (el.closest(site.paidPosts) && !el.closest('aside, [data-ad], .ad-slot')) preserved.add(el);
    }
    const candidates = new Set([...markers,...matches.flat()]);
    for (const el of preserved) candidates.delete(el);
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
    // Only the headline inside a dedicated E1 creative is expendable.
    const controls=all(site.controls ? essential+','+site.controls : essential).filter(el=>{
      if (!visible(el)) return false;
      // The negative overlap can move Kinopoisk's sticky search off screen without hiding it.
      if (site.domain==='kinopoisk.ru' && el.matches('.header-navigation input')) {
        const {top,bottom}=el.getBoundingClientRect();
        return top>=0 && bottom<=innerHeight;
      }
      if (site.domain==='e1.ru' &&
          el.matches('[data-creative^="inread"] [class*="creativeContainer_"] > h1:not([id])')) return false;
      return true;
    });
    function coveredAt(el,{left,top,width,height},fragment) {
      const x=left+width/2, y=top+height/2;
      if (x<0 || x>=innerWidth || y<0 || y>=innerHeight) return false;
      const hit=document.elementFromPoint(x,y);
      if (!hit || el.contains(hit) || (fragment===undefined && hit.contains(el))) return false;
      // A fixed bar may cover a card at one scroll offset. Verify an actual
      // hit on the same link after centering it, then restore the original view.
      if (site.sticky && hit.closest(site.sticky) && el.matches('a[href]')) {
        const start=scrollY;
        try {
          window.scrollBy({top:y-innerHeight/2,behavior:'instant'});
          const rect=fragment===undefined ? el.getBoundingClientRect() : el.getClientRects()[fragment];
          if (!rect || rect.width<=1 || rect.height<=1) return true;
          const target=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
          if (target && el.contains(target)) return false;
        } finally { window.scrollTo({top:start,behavior:'instant'}) }
      }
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
    }
    const covered=controls.filter(el=>{
      if (!el.matches('a,button,input,[role="button"]') &&
          !(site.domain==='ya.ru' && el.matches('textarea[name="text"]'))) return false;
      // A wrapped hh.ru headline can have its centre between lines. Recheck
      // the same fragment after scrolling, even if another line is reachable.
      if (site.domain==='hh.ru' && el.matches('a[data-qa="serp-item__title"][href]'))
        return [...el.getClientRects()].some((r,i)=>r.width>1 && r.height>1 && coveredAt(el,r,i));
      return coveredAt(el,el.getBoundingClientRect());
    }).length;
    return {blocked:!!blocked,hits,unique,signals:candidates.size,preserved:preserved.size,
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
}

export async function compare(page,site,rules) {
  // Profile-only ExtendedCss is exercised with AdGuard on offline fixtures.
  rules=rules.filter(r=>!r.extended);
  // Scriptlet targets are counted without clicking them on live pages.
  const {before,after,styleEffects}=await page.evaluate(inspect,{site,rules});
  if (before.blocked) return {status:'unavailable'};
  const remaining=rules.filter(r=>!r.style && after.hits[r.id]).length;
  const lostPreserved=Math.max(0,before.preserved-after.preserved);
  const lost=lostPreserved>0 || before.controls>after.controls || (before.interactive && !after.interactive);
  const overflow=Math.max(0,after.overflow-before.overflow);
  const covered=Math.max(0,after.covered-before.covered);
  const locked=rules.some(r=>r.style?.includes('overflow-y') && before.hits[r.id]) && after.locked;
  const status=lost || locked || after.blocked || overflow>8 ? 'regression' :
    remaining || after.signals || covered ? 'review' : 'ok';
  return {status,signalsBefore:before.signals,signalsAfter:after.signals,remaining,
    ...(before.preserved && {preserved:after.preserved,lostPreserved}),
    overflow,covered,lostInteraction:before.interactive && !after.interactive,blockedAfter:after.blocked,
    ...(after.signals && {unresolved:after.signalCounts}),
    lostControls:Math.max(0,before.controls-after.controls),locked:!!locked,hits:before.hits,unique:before.unique,styleEffects};
}

export function validDestination(site,url) {
  const u = new URL(url);
  return u.protocol==='https:' && !u.port && !u.username && !u.password &&
    [site.domain,...(site.redirects||[])].some(d=>scope(u.hostname,d));
}

// Gazeta briefly leaves the site in a fresh context. Never accept the intermediate
// page as an audit result or use it to discover the next article.
export function allowedNavigation(site,url,method) {
  if (validDestination(site,url)) return true;
  if (site.domain!=='gazeta.ru' || method!=='GET') return false;
  const u=new URL(url);
  return u.origin==='https://id.sber.ru' && !u.username && !u.password;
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
