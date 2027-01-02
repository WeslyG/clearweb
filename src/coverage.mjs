const missed=new Set(['unavailable','timeout','no-detail','error']);
export const needsChrome=row=>missed.has(row.status);
const priority=['market.yandex.ru','market.ya.ru','auto.ru'];

export function pageIds(site) {
  const ids=site.pages.map((_,i)=>i+1);
  if (site.follow) ids.push('detail');
  return ids;
}

// Only carry public catalogue coordinates across the browser boundary.
// Never copy a URL, page text, exception or redirect from a failed navigation.
export function chromeQueue(sites,results) {
  const queue=[];
  for (const site of sites) {
    if (site.manual) continue;
    const own=results.filter(r=>r.site===site.domain);
    if (!own.length) continue; // A focused report can omit the whole site.
    const pages=pageIds(site).filter(id=>site.requireChrome || own.some(row=>row.page===id && needsChrome(row)));
    if (pages.length) queue.push({domain:site.domain,pages});
  }
  const rank=x=>priority.includes(x.domain) ? priority.indexOf(x.domain) : priority.length;
  return queue.sort((a,b)=>rank(a)-rank(b));
}

// A failed context (including launch or cleanup) must not reject another worker.
export async function collectSite(site,sizes,visit,timeoutMs) {
  if (site.manual) return [{site:site.domain,page:'—',status:'manual'}];
  const rows=[];
  const limit=timeoutMs ?? (30+40*pageIds(site).length+(site.recheckHomeSeconds||0))*1000;
  for (const size of sizes) {
    const sample=[];
    const controller=new AbortController();
    let timer;
    try {
      const deadline=new Promise((_,reject)=>{
        timer=setTimeout(()=>{
          controller.abort();
          reject(new Error('Viewport timeout'));
        },limit);
      });
      await Promise.race([visit(site,size,sample,controller.signal),deadline]);
    } catch {
      const status=controller.signal.aborted ? 'timeout' : 'error';
      const missed=pageIds(site).filter(page=>!sample.some(r=>r.page===page));
      // Even a cleanup error must prevent an unqualified pass.
      for (const page of missed.length ? missed : [1])
        sample.push({site:site.domain,width:size.width,page,status});
    } finally { clearTimeout(timer) }
    for (const page of pageIds(site)) {
      if (!sample.some(r=>r.page===page))
        sample.push({site:site.domain,width:size.width,page,status:'error'});
    }
    rows.push(...sample);
  }
  return rows;
}

// Extra wheel distance after the first scroll to load late placements.
export function deepScrollDistance(site,page) {
  if (site.domain==='e1.ru') return page==='detail' ? 10500 : 4800;
  if (site.domain==='pikabu.ru') return 11000;
  if (site.domain==='rbc.ru') return page==='detail' ? 1750 : 2050;
  return 0;
}

export function siteVerdict(site,rows,sizes) {
  if (site.manual) return 'manual';
  const own=rows.filter(r=>r.site===site.domain);
  if (own.some(r=>r.status==='regression')) return 'regression';
  if (own.some(needsChrome)) return 'incomplete';
  if (own.some(r=>r.status!=='ok')) return 'review';
  for (const {width} of sizes) {
    for (const page of pageIds(site)) {
      const positions=['top','scroll'];
      if (deepScrollDistance(site,page)) {
        positions.push('deep');
        if (site.domain==='rbc.ru' && page==='detail') positions.push('back');
        const middle=own.find(r=>r.width===width && r.page===page && r.pos==='scroll');
        if (middle?.scroll!=='moved' || middle.returnScroll!=='moved') return 'incomplete';
      }
      if (site.roundTrip) {
        const middle=own.find(r=>r.width===width && r.page===page && r.pos==='scroll');
        if (middle?.scroll!=='edge' && (middle?.scroll!=='moved' || middle.returnScroll!=='moved')) return 'incomplete';
      }
      if (page===1 && site.recheckHomeSeconds) positions.push('late');
      for (const pos of positions) {
        if (!own.some(r=>r.width===width && r.page===page && r.pos===pos && r.hits)) return 'incomplete';
      }
    }
  }
  return 'ok';
}
