import { RuleParser } from '@adguard/agtree';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const scope = (host, domain) => host === domain || host.endsWith('.' + domain);
export const rulesForHost = (rules, host) => rules.filter(r => r.domains.some(d => scope(host,d)));

// Exact allowlist. Each approved dialog has its own target and time limit.
const closeMusicAd = '[data-floating-ui-portal] [role="dialog"][aria-modal="true"][class*="CommunicationModal_root__"]:has([class*="CommunicationModal_disclaimer__"]) button[aria-label="Закрыть"][class*="CommunicationModal_closeButton__"]';
export const closeMusicOffer = '[data-floating-ui-portal] [role="dialog"][aria-modal="true"][class*="PaywallModal_root__"]:has([class*="PaywallRU_root__"] [class*="TopSectionRU_services__"]):not(:has(form)):not(:has(input)) > [class*="PaywallModal_content__"] > header[class*="PaywallModal_header__"] > button[type="button"][aria-label="Закрыть"][class*="PaywallModal_closeButton__"]:only-child:enabled:not([form]):not([aria-disabled="true"])';
const musicActions = new Map([[closeMusicAd,60],[closeMusicOffer,10]].map(([selector,seconds])=>[
  `music.yandex.ru#%#//scriptlet('trusted-click-element', '${selector}', 'clickType:native', '', '', '${seconds}')`,selector,
]));

// Exact text protects counters. The sidebar and the avatar dropdown have separate layouts.
const avitoBadges=new Map([
  ['avito.ru#?#[data-marker="profile-sidebar"] a.js-sidebar-menu-list-item-link + div:last-child:not([role]):not(:has(*)):contains(/^Новое$/)','menu'],
  ['avito.ru#?#[data-marker="header/tooltip-list-item"] > a > span > div:only-child:not([role]):has(> span:only-child:not([role])):not(:has(> span > *)):contains(/^Новое$/)','dropdown'],
]);
const manualHosts=new Map([['market.yandex.ru','orders'],['market.ya.ru','orders'],['avito.ru','profile'],
  ['app.mail.ru','inbox'],['e.mail.ru','inbox']]);

// Only the two known Market feed layouts may lose their wrapper boxes.
const loader='[data-apiary-widget-name="@yandex-market/LazyLoader-market"] > div > div';
const batch='[data-apiary-widget-name="@light/CommonWidgetsFeedDataWrapper"]';
const layout='[data-apiary-widget-name="@light/CommonWidgetsFeedLayout"]';
const feed=`${loader}:has(> ${batch} > div > ${layout} > [data-auto="SerpGrid"] [data-apiary-widget-name="@marketfront/RecomContentVideoSnippet"]):not(:has(> :not(script, ${batch})))`;
const wrappers=`${feed} :is(${batch}, ${batch} > div, ${layout}, ${layout} > [data-auto="SerpGrid"])`;
const recom='[data-apiary-widget-name="@marketfront/RecomLayout"]';
const recomFeed=`${loader}:has(> ${recom} > div > div > [data-apiary-widget-name="@marketfront/RecomEntity"] [data-zone-name="recomMadv"]):not(:has(> :not(script, ${recom}), > ${recom} > :not(script, div:only-of-type)))`;
const recomWrappers=`${recomFeed} :is(${recom}, ${recom} > div:only-of-type)`;
const video='[data-apiary-widget-name="@marketfront/RecomContentVideoSnippet"]';
const serpGrids=`[data-auto="SerpGrid"]:has([data-zone-name="recomMadv"], ${video}), div:has(> ${batch} ${video}) > ${batch} [data-auto="SerpGrid"]`;
const recomGrid=`${loader}:has(> ${recom} [data-zone-name="recomMadv"]) > ${recom} > div:only-of-type`;
const cells=grids=>`:is(${grids}) > [style*="grid-row"][style*="grid-column"]`;
const columns='display: grid !important; grid-template-columns: repeat(6, minmax(0, 1fr)) !important;';
const marketStyles=new Map([
  // ready also parses the previously published list for comparison.
  [cells(serpGrids),'grid-area: auto !important;'],
  [cells(`${recomGrid}, ${serpGrids}`),'grid-area: auto !important;'],
  [feed,columns+' column-gap: 2px !important;'],
  [recomFeed,columns],
  [wrappers,'display: contents !important;'],
  [recomWrappers,'display: contents !important;'],
  ['body:has([data-zone-name="fomoPopup"] [data-zone-name="confirmButton"])','overflow-y: auto !important; padding-right: 0 !important;'],
  ['#HeaderDesktop:has(~ [data-apiary-widget-name="@monetize/HeaderContent"] [data-zone-name="headerPromoStreamer"])','margin-top: 0 !important;'],
]);

// Avito keeps the overlay theme after its banner is hidden. Keep the selector and
// declaration paired so that a layout correction cannot be reused on another widget.
const avitoHeader='[class*="stickyHeader_overDesktopHero"]:has(+ [data-marker="main-page-hero/slot"] [data-marker="main-page-hero/promo"])';
const avitoMain='[class*="top_main"]:has(> [class*="sideContent_main"] [data-marker="side-block"] a[data-marker="side-block/business360-button"]):not(:has(> [class*="sideContent_main"] :is(form, input, button, [data-marker="item-photo"], a[href]:not([href*="/business360"])))) > [class*="mainContent_main"]';
const avitoStyles=new Map([
  ['[class*="stickyHeader_onDarkHero"][class*="stickyHeader_overDesktopHero"]:has(+ [data-marker="main-page-hero/slot"] [data-marker="main-page-hero/promo"]) :is([data-marker="search-form/logo"], [data-marker="search-bar/favorites"], [data-marker="search-bar/messenger"], [data-marker="search-bar/notifications"]) svg','filter: brightness(0) !important;'],
  [avitoHeader+' [class*="searchInputFrameRedesign"]:has(> [data-marker="search-form"])','border-color: #0af !important;'],
  [avitoHeader+' button:is([data-marker="top-rubricator/all-categories"], [data-marker="top-rubricator/all-categories-icon"]):not(:disabled)','background-color: #0af !important; color: #fff !important;'],
  [avitoMain+':has([data-marker="visual-rubricator"])','width: 100% !important;'],
  [avitoMain+' [data-marker="visual-rubricator"] [class*="gridMain"]:has(> a[data-marker^="visual-rubricator/block-"])',
    'display: grid !important; max-width: none !important; grid-template-rows: none !important;'],
]);

// Preserve every video in the mixed slider, including initially off-screen slides.
const promoLink='a.wdp-slider-item-module__link:is([href*="?erid=" i], [href*="&erid=" i]):not([href*="/video/"]):only-child';
const mixedSlider=`.wdp-slider-module__root:has(.wdp-slider-module__slide > ${promoLink}):has(.wdp-slider-module__slide > a[href*="/video/"])`;
const rutubeStyles=new Map([
  [mixedSlider+` > .wdp-slider-module__wrap`, 'overflow-x: auto !important; scrollbar-width: thin !important;'],
  [mixedSlider+` .wdp-slider-module__slides-container`, 'display: flex !important; gap: 16px !important; transform: none !important;'],
  [mixedSlider+` .wdp-slider-module__slide:not(:has(> ${promoLink}))`, 'display: block !important; position: relative !important; transform: none !important; flex: 0 0 100% !important; transition: none !important; opacity: 1 !important; pointer-events: auto !important;'],
]);

const kinopoiskOverlay='body:has(> .ReactModalPortal > .ReactModal__Overlay:only-child > .ReactModal__Content[aria-label="Коммуникация"][role="dialog"][aria-modal="true"] [class*="styles_hoverButtonAd__"] button[aria-label="Правовая информация"]):has(.ReactModal__Content button[aria-label="Закрыть коммуникацию"]):not(:has(dialog[open], [aria-modal="true"]:not(.ReactModal__Content), .ReactModalPortal :is(input, form, video), .ReactModalPortal ~ .ReactModalPortal .ReactModal__Content))';

// Navigation overlaps the image. The sticky parent scrolls by the rest of its height.
const kinopoiskStyles=new Map([
  [kinopoiskOverlay,'overflow-y: auto !important;'],
  ['[class*="styles_rootWithBranding__"] > header > [class*="styles_branding__"]:not(:has(form, nav, input, button, video, [role="dialog"])) + .header-navigation','margin-top: 0 !important;'],
  ['[class*="styles_rootWithBranding__"]:has(> header > [class*="styles_branding__"] + .header-navigation):not(:has([class*="styles_branding__"] :is(form, nav, input, button, video, [role="dialog"])))','top: 0 !important;'],
]);

// Only adjust the Gismeteo ad lock and the grids with known weather and media slots.
const gismeteoStyles=new Map([
  ['body[style*="overflow: hidden"]:has(> section > .extender[data-stat-type="media"] > #fullscreen):has(> div[class^="csr-uniq"] > div[id^="fa"][class^="csr-uniq"]:only-child > div:empty:not([class]):only-child):not(:has(dialog[open], [aria-modal="true"], [role="dialog"]:not([hidden]), > div[class^="csr-uniq"] :is(a, button, input, form, video)))','overflow-y: auto !important;'],
  ['main.content .section-two-columns > .extender[data-stat-type="media"]:has(> #media-bottom):first-child:not(:has(article, .feed-item, .widget, .maps, nav, form, video[controls])) + .maps:last-child','grid-column: 1 / -1 !important;'],
  ['body.page-columns-3:is(.page-index, .page-10-days) > main.content.wrap:has(> .content-column:first-child .section-two-columns > .extender[data-stat-type="media"] > #media-bottom):has(> .content-column:nth-child(2) > .section-media > .extender[data-stat-type="media"] > #media-right)','display: flex !important; justify-content: center !important;'],
  ['body.page-columns-3:is(.page-index, .page-10-days) > main.content.wrap:has(> .content-column:first-child .section-two-columns > .extender[data-stat-type="media"] > #media-bottom):has(> .content-column:nth-child(2) > .section-media > .extender[data-stat-type="media"] > #media-right) > .content-column','max-width: 320px !important; min-width: min-content !important;'],
]);

// E1 corrections apply only to the cookie notice, ad overlay and affected news rows.
const e1Styles=new Map([
  ['.notify-messages-popups:has(p > a[href="/cookie-policy/"]):has(button:only-child):not(:has(form, input, [role="dialog"], a[href]:not([href="/cookie-policy/"])))','position: static !important;'],
  ['body[style*="overflow: hidden"]:has([data-page] > [data-creative="fullscreen"]):has(> div[class^="csr-uniq"] > div[id^="fa"][class^="csr-uniq"]:only-child > div:empty:not([class]):first-child + div[class^="csr-uniq"]:empty:last-child):not(:has(dialog[open], [aria-modal="true"], [role="dialog"]:not([hidden]), > div[class^="csr-uniq"] :is(a, button, form, input, video)))','overflow-y: auto !important;'],
  ['main .gridContainer > .gridTwoThirdLaptop:has(+ .inline-adv-slot.gridOneThirdLaptop > [data-creative]:only-child)','grid-column: 1 / -1 !important;'],
  // ready also parses the previously published list for comparison.
  ['main .gridContainer > .gridOneThirdLaptop:not(.inline-adv-slot):has(+ .gridOneThirdLaptop + .inline-adv-slot.gridOneThirdLaptop > [data-creative]:only-child, + .inline-adv-slot.gridOneThirdLaptop > [data-creative]:only-child)','grid-column: span 3 !important;'],
  ['main .gridContainer > .gridOneThirdLaptop:not(.inline-adv-slot):is(:has(+ .gridOneThirdLaptop + .inline-adv-slot.gridOneThirdLaptop > [data-creative]:only-child, + .inline-adv-slot.gridOneThirdLaptop > [data-creative]:only-child), .gridTwoThirdLaptop + .gridTwoThirdLaptop + .gridOneThirdLaptop.w-100 + .w-100:has(+ .gridOneThirdLaptop.w-100 + .gridHalfLaptop + .gridHalfLaptop), .gridTwoThirdLaptop + .gridTwoThirdLaptop + .gridOneThirdLaptop.w-100 + .gridOneThirdLaptop.w-100 + .w-100:has(+ .gridHalfLaptop + .gridHalfLaptop))','grid-column: span 3 !important;'],
  ['main .gridContainer > .gridOneThirdLaptop > a[class*="mainLink_"][href*="/text/"] + [class*="textBox_"] > a[class*="title_"][href*="/text/"]:first-child:has(+ [class*="content_"]:last-child > a[class*="uiButton_"][href*="/text/"]:only-child)','align-self: stretch !important; padding-bottom: 16px !important; margin-bottom: -16px !important;'],
  ['main .gridContainer > .gridTwoThirdLaptop:has(+ .inline-adv-slot.gridOneThirdLaptop > [data-creative]:only-child) > div > article','max-width: none !important;'],
]);

export function publicUrl(url, site) {
  const u = new URL(url);
  const foodSearch = ['eda.yandex.ru','eda.yandex'].includes(u.hostname) && u.pathname==='/search';
  const wbSearch = u.hostname==='www.wildberries.ru' && u.pathname==='/catalog/0/search.aspx' &&
    u.searchParams.size===1 && u.searchParams.get('search')==='наушники';
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hash ||
      !scope(u.hostname, site.domain) ||
      (!wbSearch && [...u.searchParams.keys()].some(k => k !== 'text' && !(foodSearch && k==='query'))))
    throw Error('Invalid public URL for ' + site.domain);
  return u;
}

// Keep one scenario per service. Report each host independently, including redirects.
function expandSite({aliases=[],...site}) {
  if (!Array.isArray(aliases)) throw Error('Invalid aliases for '+site.domain);
  return [site,...aliases.map(domain=>{
    const copy={...site,domain};
    if (site.manual) return copy;
    copy.pages=site.pages.map(url=>{
      const u=publicUrl(url,site);
      if (u.hostname!==site.domain) throw Error('Expected canonical host for '+url);
      u.hostname=domain;
      return u.href;
    });
    copy.redirects=[site.domain,...(site.redirects||[])];
    return copy;
  })];
}

export function load(text = readFileSync('filter.txt','utf8'), sites = JSON.parse(readFileSync('sites.json','utf8'))) {
  sites=sites.flatMap(expandSite);
  const domains = new Set();
  for (const site of sites) {
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(site.domain) || domains.has(site.domain) ||
        ('manual' in site && typeof site.manual!=='boolean') ||
        (site.manual ? ('pages' in site || 'follow' in site || 'redirects' in site) :
          !Array.isArray(site.pages) || !site.pages.length))
      throw Error('Invalid or repeated site: ' + site.domain);
    domains.add(site.domain);
    if ('manualChecks' in site && (!manualHosts.has(site.domain) ||
        Boolean(site.manual)!==(manualHosts.get(site.domain)==='inbox') ||
        !Array.isArray(site.manualChecks) || site.manualChecks.length!==1 ||
        site.manualChecks[0]!==manualHosts.get(site.domain))) throw Error('Unknown manual check');
    for (const page of site.pages || []) publicUrl(page,site);
    if ('recheckHomeSeconds' in site && (site.manual || !Number.isInteger(site.recheckHomeSeconds) ||
        site.recheckHomeSeconds<1 || site.recheckHomeSeconds>120))
      throw Error('Invalid delayed check: '+site.domain);
    if (site.follow) {
      const {from,link,prefix,pattern} = site.follow;
      if (!site.pages[from] || !link || !prefix?.startsWith('/')) throw Error('Invalid follow: ' + site.domain);
      if (pattern) new RegExp(pattern);
    }
  }
  const version = text.match(/^! Version: (\d+\.\d+\.\d+\.\d+)\s*$/m)?.[1];
  if (!version || !text.startsWith('! Title: Clearweb'))
    throw Error('Subscription metadata missing');
  const expires = text.match(/^![ \t]*Expires:.*$/gim) || [];
  if (expires.length !== 1 || expires[0].trimEnd() !== '! Expires: 4 hours')
    throw Error('Expected a single "! Expires: 4 hours" header');
  const rules = [], seen = new Set();
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (/^!\s*(?:#|redirect\s*:)/i.test(line)) throw Error('filter.txt:'+(i+1)+' No directives or redirects');
    if (!line || line.startsWith('!')) continue;
    const item = RuleParser.parse(line);
    const targets = item.domains?.children?.map(d=>d.value) || [];
    const trusted = item.type === 'ScriptletInjectionRule' && musicActions.has(line);
    const badge = item.type==='ElementHidingRule' &&
      sites.some(s=>s.domain==='avito.ru' && s.manualChecks?.includes('profile')) && avitoBadges.get(line);
    const selector = trusted ? musicActions.get(line) : item.body?.selectorList?.value;
    const style = item.body?.declarationList?.value;
    const fail = msg => { throw Error('filter.txt:'+(i+1)+' '+msg) };
    if (!targets.length || targets.some(d=>!domains.has(d)) || item.exception ||
        !line.startsWith(targets.join(',')+item.separator.value) || !selector ||
        (!trusted && !badge && (!['ElementHidingRule','CssInjectionRule'].includes(item.type) ||
          !['##','#$#'].includes(item.separator.value)))) fail('Unapproved rule or domain');
    if ((!badge && /[{}]|:remove\(|:has-text\(|:contains\(|url\s*\(/i.test(selector)) ||
        /^(?:html|body|main|\*|#indexPageLayout)$/i.test(selector)) fail('Unsafe or non-native selector');
    if (item.type === 'CssInjectionRule') {
      const market=targets.every(d=>d==='market.yandex.ru'||d==='market.ya.ru');
      const disk=targets.every(d=>d==='disk.yandex.ru'||d==='disk.ya.ru');
      const marketFix=market && marketStyles.has(selector) && marketStyles.get(selector)===style;
      const diskFix=disk && selector==='html.m-client > body:not([style*="overflow"]):has(> #app > .root_page_listing > .root__wrapper > [data-testid="mf-smart-global-bar"])' &&
        style==='overflow: visible !important;';
      const avitoFix=targets.length===1 && targets[0]==='avito.ru' &&
        avitoStyles.has(selector) && avitoStyles.get(selector)===style;
      const habrFix=targets.length===1 && targets[0]==='habr.com' &&
        selector==='.tm-page.has-p-shaped:has(> .p-shaped-container > .adfox-banner-background)' &&
        style==='padding-top: 0 !important;';
      const e1Fix=targets.length===1 && targets[0]==='e1.ru' && e1Styles.get(selector)===style && e1Styles.has(selector);
      const vkFix=targets.length===1 && targets[0]==='vk.ru' &&
        selector==='#spa_layout_content [class*="CatalogPage__installed--"]:first-child:has(+ div:last-child a[href^="/"] [class*="GamesHeroBanner__contentContainer--"]):not(:has(+ div:last-child :is(nav, form, input, article, [data-post-id], a:not([href^="/"])))) > div:only-child' &&
        style==='flex-basis: auto !important;';
      const pikabuFix=targets.length===1 && targets[0]==='pikabu.ru' &&
        ((selector==='body > div:has(> [class*="PopoverBase__popover--"]:only-child [class*="Popover__popover--"] a[href$="/go/cookie"]):has(button):not(:has(form, input, [role="dialog"], a[href]:not([href$="/go/cookie"])))' &&
          style==='position: static !important; transform: none !important; width: fit-content !important; margin-inline: auto !important;') ||
          (selector==='body:has(#ya-one-tap-container.visible > iframe[src^="https://autofill.yandex.ru/suggest"]) .sidebar.sidebar_right[style*="sticky"]:has(> .sidebar__inner > .sidebar-footer)' && style==='top: auto !important;'));
      const rutubeFix=targets.length===1 && targets[0]==='rutube.ru' &&
        rutubeStyles.has(selector) && rutubeStyles.get(selector)===style;
      const kinopoiskFix=targets.length===1 && targets[0]==='kinopoisk.ru' &&
        kinopoiskStyles.has(selector) && kinopoiskStyles.get(selector)===style;
      const gismeteoFix=targets.length===1 && targets[0]==='gismeteo.ru' &&
        gismeteoStyles.has(selector) && gismeteoStyles.get(selector)===style;
      const gazetaFix=targets.length===1 && targets[0]==='gazeta.ru' &&
        selector==='._s_added_article aside.b_aside > ._sticky > #adfox_btf_mid:has(> a[href="/"]:only-child)' &&
        style==='min-height: 0 !important;';
      if (!vkFix && !gazetaFix && !gismeteoFix && !kinopoiskFix && !rutubeFix && !marketFix && !diskFix && !avitoFix && !habrFix && !e1Fix && !pikabuFix) fail('Review new CSS declarations before enabling them');
    }
    for (const domain of targets) {
      const key = domain + '\n' + selector;
      if (seen.has(key)) fail('Duplicate selector');
      seen.add(key);
    }
    const id = createHash('sha256').update(line).digest('hex').slice(0,12);
    const rule = {domains:targets,selector,style,id,line:i+1};
    if (targets.length===1 && manualHosts.get(targets[0])==='inbox') rule.manualCheck='inbox';
    // Shared home and order widgets still require a separate signed-in order check.
    if (!trusted && !style && selector.includes('[data-zone-name="insuranceWidget"]') &&
        (/^\[data-auto="(?:order-group|orders|order-item)"\]/.test(selector) ||
          selector.startsWith(':is([data-auto="orders"], [data-apiary-widget-name="@light/IndexPageLight"]) [data-zone-name="widgetsCarouselBlock"]')) &&
        targets.every(d=>sites.find(s=>s.domain===d)?.manualChecks?.includes('orders')))
      rule.manualCheck='orders';
    if (badge) {
      rule.manualCheck='profile';
      rule.manualView=badge;
      rule.extended=true;
    } else if (trusted) {
      const [name,...args]=item.body.children[0].children.map(p=>p.value.slice(1,-1));
      rule.scriptlet={name,args};
    } else rule.css=selector+' { '+(style || 'display: none !important;')+' }';
    rules.push(rule);
  }
  if (!rules.length) throw Error('Empty list');
  return {version,sites,rules};
}
