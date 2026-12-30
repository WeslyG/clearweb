import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkEngine} from '../src/engine.mjs';
import {load} from '../src/lists.mjs';
import {collectSite,chromeQueue,pageIds,siteVerdict} from '../src/coverage.mjs';
import {assessRelease,dailySizes,proofKey,linesWithoutEffect} from '../src/release.mjs';
import {changesSince,changeSummary} from '../src/daily.mjs';
import {checkBudget,limits} from '../src/budget.mjs';

const {sites,rules}=load();
const site=domain=>sites.find(s=>s.domain===domain);
const good=site('habr.com'), bad=site('ozon.ru');
const ok=(s,id)=>dailySizes.flatMap(({width})=>pageIds(s).flatMap(page=>
  (s.domain==='pikabu.ru'?['top','scroll','deep']:['top','scroll']).map(pos=>({
    site:s.domain,page,width,pos,status:'ok',hits:{[id]:1},unique:{[id]:1},
    ...(pos==='scroll' && {scroll:'moved',returnScroll:'moved'}),
  }))));

for (const domain of ['e1.ru','pikabu.ru']) test(domain+' needs the lazy region and a working return scroll on every page',()=>{
  const site={domain,pages:['https://'+domain+'/'],follow:{from:0}};
  const sizes=[{width:1120}];
  const rows=[1,'detail'].flatMap(page=>['top','scroll','deep'].map(pos=>({
    site:site.domain,width:1120,page,pos,hits:{},status:'ok',
    ...(pos==='scroll' && {scroll:'moved',returnScroll:'moved'}),
  })));
  assert.equal(siteVerdict(site,rows,sizes),'ok');
  assert.equal(siteVerdict(site,rows.slice(0,-1),sizes),'incomplete');
  delete rows[1].returnScroll;
  assert.equal(siteVerdict(site,rows,sizes),'incomplete');
});

test('AdGuard selects every rule on the intended hosts and rejects unsupported states',()=>{
  const text=readFileSync('filter.txt','utf8');
  checkEngine(text);
  assert.throws(()=>checkEngine(text+'\nmarket.ya.ru##input:indeterminate'),/AdGuard skipped/);
});

test('A short page needs no return trip, a long page must scroll back',()=>{
  const s=site('rutube.ru');
  const rows=ok(s,'example');
  for (const {width} of dailySizes) rows.push({site:s.domain,page:1,width,pos:'late',status:'ok',hits:{}});
  assert.equal(siteVerdict(s,rows.slice(0,-1),dailySizes),'incomplete');
  const middle=rows.find(r=>r.pos==='scroll');
  assert.equal(siteVerdict(s,rows,dailySizes),'ok');
  delete middle.returnScroll;
  assert.equal(siteVerdict(s,rows,dailySizes),'incomplete');
  middle.scroll='edge';
  assert.equal(siteVerdict(s,rows,dailySizes),'ok');
});

function assertOzonRecovery(rows,failure) {
  const pages=[1,2,3,'detail'];
  assert.deepEqual(rows.map(r=>[r.width,r.page,r.status,r.pos]),[
    ...pages.map(page=>[1500,page,failure,undefined]),
    ...pages.flatMap(page=>['top','scroll'].map(pos=>[1120,page,'ok',pos])),
  ]);
}

test('Browser failure is isolated per viewport and never leaks an exception',async()=>{
  const results=await collectSite(bad,dailySizes,async(s,size,rows)=>{
    if (size.width===1500) throw Error('private payload');
    rows.push(...ok(s,'a').filter(r=>r.width===size.width));
  });
  assertOzonRecovery(results,'error');
  assert.ok(!JSON.stringify(results).includes('private payload'));
  assert.equal(siteVerdict(bad,results,dailySizes),'incomplete');
  const other=await collectSite(good,dailySizes,async(s,size,rows)=>{
    rows.push(...ok(s,'b').filter(r=>r.width===size.width));
  });
  assert.equal(siteVerdict(good,other,dailySizes),'ok');
});

test('A hung viewport times out and the second width is still sampled',async()=>{
  let closed=false;
  const rows=await collectSite(bad,dailySizes,async(s,size,result,signal)=>{
    if (size.width===1500) {
      signal.addEventListener('abort',()=>{closed=true});
      return new Promise(()=>{});
    }
    result.push(...ok(s,'b').filter(r=>r.width===size.width));
  },30);
  assert.ok(closed);
  assertOzonRecovery(rows,'timeout');
});

test('Chrome queue prioritizes both Market hosts and auto.ru, deduplicates pages and skips private services',()=>{
  const manual=site('disk.ya.ru');
  const rows=['ozon.ru','auto.ru','market.ya.ru','market.yandex.ru','disk.ya.ru','unknown.example']
    .map(site=>({site,page:1,status:'unavailable',http:500}));
  rows.push({site:'auto.ru',page:1,status:'timeout'},{site:'auto.ru',page:'detail',status:'no-detail'});
  const result=chromeQueue(sites,rows);
  assert.deepEqual(result.map(r=>r.domain),['market.yandex.ru','market.ya.ru','auto.ru','ozon.ru']);
  assert.deepEqual(result[2].pages,[1,'detail']);
  assert.equal(siteVerdict(manual,[],dailySizes),'manual');
  assert.equal(siteVerdict(site('auto.ru'),rows,dailySizes),'incomplete');
});

test('Pikabu requires complete isolated and Chrome visits even when the ad only appears with an extension',()=>{
  const s=site('pikabu.ru'),domain=s.domain;
  const rule=rules.find(r=>r.domains.includes(domain)&&r.selector.includes('img[alt=""]'));
  const base={rules:rules.filter(r=>r!==rule)}, candidate={rules,sites};
  const now=Date.now(),run=new Date(now).toISOString(),key=proofKey(s,rules);
  const rows=ok(s,'other');
  const samples=dailySizes.flatMap(({width})=>[1,'detail'].map(page=>({
    visit:width+'/'+page,scroll:'both',effects:{[rule.id]:1}
  })));
  const confirmation={status:'ok',run,key,checkedAt:run,samples};
  const check=(chrome,data=rows)=>assessRelease(base,candidate,
    new Map([[domain,{key,completedAt:run,rows:data,chrome}]]),now);
  assert.deepEqual(chromeQueue(sites,rows),[{domain,pages:[1,'detail']}]);
  assert.deepEqual(chromeQueue(sites,[{site:domain,page:1,status:'timeout'}]),[{domain,pages:[1,'detail']}]);
  assert.deepEqual(chromeQueue(sites,ok(good,'other')),[]);
  assert.deepEqual(check(undefined,ok(s,rule.id)).hold,[domain]);
  assert.deepEqual(check({status:'ok'}).hold,[domain]);
  assert.deepEqual(check({...confirmation,samples:samples.slice(1)}).hold,[domain]);
  assert.deepEqual(check(confirmation,rows.slice(1)).hold,[domain]);
  for (const status of ['unavailable','review','regression'])
    assert.deepEqual(check(confirmation,[{...rows[0],status},...rows.slice(1)]).hold,[domain]);
  assert.deepEqual(check({...confirmation,samples:samples.map(v=>({...v,effects:{}}))}).unproven,[rule.line]);
  assert.deepEqual(check(confirmation),{ready:[domain],hold:[],unproven:[],viaChrome:[domain]});
});

test('Morning comparison names changed sites and distinguishes missing history from stable samples',()=>{
  const before={site:good.domain,page:1,width:1500,status:'ok',signalsBefore:1};
  const previous={date:'2026-12-30',verdicts:{[good.domain]:'ok',[bad.domain]:'incomplete'}};
  const verdicts={...previous.verdicts,[bad.domain]:'ok'};
  const changes=changesSince([before],[{...before,signalsBefore:2}]);
  const lines=changeSummary(previous,changes,verdicts);
  assert.ok(lines.some(line=>line.includes(good.domain) && line.includes('signalsBefore')));
  assert.ok(lines.some(line=>line.includes(bad.domain) && line.includes('incomplete → ok')));
  assert.match(changeSummary(previous,[],previous.verdicts).join(' '),/изменений нет/i);
  assert.match(changeSummary(null,[],verdicts).join(' '),/нет предыдущего/i);
  assert.match(changeSummary(previous,[],{...previous.verdicts,'new.ru':'ok'}).join(' '),/new\.ru.*нет сравнения/i);
});

test('Release checks include replacements with zero delta and deletions, ignoring metadata and order',()=>{
  const a={id:'a',domains:[good.domain],line:1}, b={...a,id:'b',line:2};
  const base={rules:[a,b],version:'1.0.0.0'};
  const check=rules=>assessRelease(base,{rules,sites:[good],version:'1.0.1.0'},new Map());
  assert.deepEqual(check([b,{...a,line:9}]).hold,[]);
  assert.deepEqual(check([a]).hold,[good.domain]);
  assert.deepEqual(check([a,{...b,id:'replacement'}]).hold,[good.domain]);
  assert.deepEqual(check([a,b,{...b,id:'new',line:3}]).hold,[good.domain]);
});

test('A 500 blocks only that domain. Removing its edit preserves a verified fix',()=>{
  const a={id:'a',domains:[good.domain],line:1}, b={id:'b',domains:[bad.domain],line:2};
  const base={rules:[]}, candidate={rules:[a,b],sites:[good,bad]};
  const now=Date.now(),completedAt=new Date(now).toISOString();
  const proof={key:proofKey(good,candidate.rules),completedAt,rows:ok(good,'a')};
  const failed={key:proofKey(bad,candidate.rules),completedAt,rows:[{site:bad.domain,page:1,status:'unavailable',http:500}]};
  const proofs=new Map([[good.domain,proof],[bad.domain,failed]]);
  const mixed=assessRelease(base,candidate,proofs,now);
  assert.deepEqual(mixed.ready,[good.domain]);
  assert.deepEqual(mixed.hold,[bad.domain]);
  const clean={...candidate,rules:[a]};
  assert.deepEqual(assessRelease(base,clean,proofs,now),{ready:[good.domain],hold:[],unproven:[]});
  assert.deepEqual(assessRelease(base,clean,proofs,now+14400001).hold,[good.domain]);
  assert.deepEqual(assessRelease(base,{...clean,rules:[{...a,id:'edited'}]},proofs,now).hold,[good.domain]);
  proof.rows=ok(good,'a').map(row=>({...row,unique:{a:0}}));
  assert.deepEqual(assessRelease(base,clean,proofs,now).unproven,[1]);
  proof.rows.pop();
  assert.deepEqual(assessRelease(base,clean,proofs,now).hold,[good.domain]);
});

test('Only complete, current Chrome checks supplement a missed public page',()=>{
  const s=site('avito.ru'), domain=s.domain;
  const fix=rules.find(r=>r.domains.includes(domain) && r.style);
  const base={rules:rules.filter(r=>r!==fix)}, candidate={rules,sites};
  const now=Date.now(),run=new Date(now-1500).toISOString(),key=proofKey(s,rules);
  const missing={site:domain,width:1500,page:1,status:'unavailable',http:439};
  const rows=[missing,...ok(s,'old').filter(r=>r.width!==1500 || r.page!==1)];
  const samples=dailySizes.flatMap(({width})=>[1,2,'detail'].map(page=>({
    visit:width+'/'+page,scroll:'both',effects:page===1?{[fix.id]:4}:{}
  })));
  const receipt={status:'ok',run,key,checkedAt:new Date(now).toISOString(),samples};
  const check=(chrome,data=rows,stamp=now)=>assessRelease(base,candidate,
    new Map([[domain,{key,completedAt:run,rows:data,chrome}]]),stamp);
  assert.deepEqual(check(receipt),{ready:[domain],hold:[],unproven:[],viaChrome:[domain]});
  for (const difference of [{status:'partial'},{status:'review'},{key:'stale'},{run:'old'},
    {checkedAt:new Date(now+1000).toISOString()},{samples:samples.slice(1)},
    {samples:[...samples,samples[0]]},{samples:samples.map(o=>({...o,scroll:'down'}))},
    {samples:samples.map(o=>({...o,effects:{other:1}}))}])
    assert.deepEqual(check({...receipt,...difference}).hold,[domain]);
  assert.deepEqual(check({status:'ok'}).hold,[domain]);
  assert.deepEqual(check(receipt,rows,now+14400001).hold,[domain]);
  for (const status of ['review','regression'])
    assert.deepEqual(check(receipt,[...rows,{...missing,status}]).hold,[domain]);
  const noHits=samples.map(o=>({...o,effects:{}}));
  assert.deepEqual(check({...receipt,samples:noHits}).unproven,[fix.line]);
});

test('Chrome must also verify delayed ads and cannot attest a trusted command',()=>{
  const now=Date.now(),run=new Date(now).toISOString();
  const attempt=(s,rule,late)=>{
    const key=proofKey(s,[rule]),domain=s.domain;
    const samples=dailySizes.flatMap(({width})=>[1,2,'detail'].map(page=>({
      visit:width+'/'+page,scroll:'both',effects:{[rule.id]:1},late
    })));
    const chrome={key,run,checkedAt:run,status:'ok',samples};
    const rows=[{site:domain,width:1500,page:1,status:'timeout'}];
    return assessRelease({rules:[]},{rules:[rule],sites:[s]},
      new Map([[domain,{key,completedAt:run,rows,chrome}]]),now);
  };
  const s=site('market.yandex.ru'),rule={id:'a',domains:[s.domain],line:1,css:'a { display:none }'};
  assert.deepEqual(attempt(s,rule,0).hold,[s.domain]);
  assert.deepEqual(attempt(s,rule,60).ready,[s.domain]);
  assert.deepEqual(attempt(s,{...rule,scriptlet:{}},60).hold,[s.domain]);
});

test('Signed-in order evidence is separate from public Market checks and scoped to both hosts',()=>{
  const added=rules.filter(r=>r.manualCheck==='orders');
  assert.equal(added.length,3);
  const base={rules:rules.filter(r=>r.manualCheck!=='orders')};
  const now=Date.now(),run=new Date(now).toISOString(),proofs=new Map();
  const check=()=>assessRelease(base,{rules,sites},proofs,now);
  const domains=['market.yandex.ru','market.ya.ru'];
  for (const domain of domains) {
    const s=site(domain),key=proofKey(s,rules);
    const rows=dailySizes.flatMap(({width})=>[1,2,'detail'].flatMap(page=>
      (page===1 ? ['top','scroll','late'] : ['top','scroll']).map(pos=>
        ({site:domain,width,page,pos,status:'ok',hits:{},unique:{}}))));
    const samples=dailySizes.flatMap(({width})=>[
      {visit:width+'/list',scroll:'both',effects:{[added[0].id]:1,[added[1].id]:1}},
      {visit:width+'/order',scroll:'both',effects:{[added[2].id]:1}}
    ]);
    proofs.set(domain,{key,completedAt:run,rows,orders:{key,run,checkedAt:run,status:'ok',samples}});
  }
  const first=proofs.get(domains[0]),original=first.orders;
  assert.deepEqual(check().orders,domains);
  assert.deepEqual(check().unproven,[]);
  for (const invalid of [undefined,{...original,key:'old'},{...original,samples:original.samples.slice(1)},
    {...original,samples:original.samples.map(s=>({...s,scroll:'down'}))},
    {...original,samples:original.samples.map(s=>({...s,effects:{unrelated:1}}))}]) {
    first.orders=invalid;
    assert.deepEqual(check().hold,[domains[0]]);
  }
  first.orders={...original,samples:original.samples.map(s=>s.visit.endsWith('/order')?{...s,effects:{}}:s)};
  assert.deepEqual(check().unproven,[added[2].line]);
  first.orders=original;
  first.rows[0].status='unavailable';
  assert.deepEqual(check().hold,[domains[0]]);
  first.rows[0].status='regression';
  assert.deepEqual(check().hold,[domains[0]]);
});

test('Avito profile needs its own evidence at both widths and cannot replace the catalogue',()=>{
  const s=site('avito.ru'),domain=s.domain,fix=rules.find(r=>r.manualView==='dropdown');
  const base={rules:rules.filter(r=>r!==fix)};
  const now=Date.now(),run=new Date(now).toISOString(),key=proofKey(s,rules);
  const profile={key,run,status:'ok',checkedAt:run,samples:dailySizes.flatMap(({width})=>[
    {visit:width+'/menu',scroll:'both',effects:{}},
    {visit:width+'/dropdown',scroll:'both',effects:{[fix.id]:2}}
  ])};
  const rows=ok(s,fix.id);
  const check=data=>assessRelease(base,{rules,sites},new Map([[domain,{key,completedAt:run,rows,...data}]]),now);
  assert.deepEqual(check({profile}),{ready:[domain],hold:[],unproven:[],profile:[domain]});
  assert.deepEqual(check({chrome:profile,orders:profile}).hold,[domain]);
  assert.deepEqual(check({profile:{...profile,samples:profile.samples.slice(1)}}).hold,[domain]);
  const swapped=profile.samples.map(v=>({...v,effects:v.visit.endsWith('/menu')?{[fix.id]:2}:{}}));
  assert.deepEqual(check({profile:{...profile,samples:swapped}}).hold,[domain]);
  assert.deepEqual(check({profile:{...profile,samples:profile.samples.map(v=>({...v,effects:{}}))}}).unproven,[fix.line]);
  rows[0].status='unavailable';
  assert.deepEqual(check({profile}).hold,[domain]);
});

test('A CSS match alone cannot justify release. A measured change on one width can',()=>{
  const fix={id:'fix',domains:[good.domain],style:'display: contents !important;',line:7};
  const candidate={rules:[fix],sites:[good]};
  const now=Date.now(),rows=ok(good,'fix');
  const proof={key:proofKey(good,candidate.rules),completedAt:new Date(now).toISOString(),rows};
  const check=()=>assessRelease({rules:[]},candidate,new Map([[good.domain,proof]]),now);
  assert.deepEqual(check().unproven,[7]);
  for (const row of rows) row.styleEffects={fix:0};
  assert.deepEqual(check().unproven,[7]);
  assert.deepEqual(linesWithoutEffect([fix],rows,{[good.domain]:'ok'}),[7]);
  rows[0].styleEffects.fix=1;
  assert.deepEqual(check().unproven,[]);
  assert.deepEqual(linesWithoutEffect([fix],rows,{[good.domain]:'ok'}),[]);
});

test('Daily review flags only observed redundant rules and skips incomplete coverage',()=>{
  const rule={id:'a',domains:[good.domain],line:4};
  const rows=ok(good,'a').map(r=>({...r,unique:{a:0}}));
  const flagged=(samples,entry=rule)=>linesWithoutEffect([entry],samples,
    {[good.domain]:siteVerdict(good,samples,dailySizes)});
  assert.deepEqual(flagged(rows),[4]);
  assert.deepEqual(flagged(rows.slice(1)),[]);
  assert.deepEqual(flagged([...rows,{site:good.domain,status:'timeout'}]),[]);
  assert.deepEqual(flagged(rows,{...rule,domains:[good.domain,bad.domain]}),[]);
  assert.deepEqual(flagged(rows.map(r=>({...r,hits:{a:0}}))),[]);
  assert.deepEqual(flagged(rows,{...rule,scriptlet:{}}),[]);
  rows[0].unique.a=1;
  assert.deepEqual(flagged(rows),[]);
});

test('More than 64 different rules pass and totals are reported',()=>{
  const many=Array.from({length:100},(_,i)=>({domains:['test'+(i%10)+'.example'],selector:'.slot'+i,line:i+1}));
  const catalog=Array.from({length:10},(_,i)=>({domain:'test'+i+'.example'}));
  assert.deepEqual(checkBudget({sites:catalog,rules:many}),{total:100,max:10,host:'test0.example'});
});

test('Quality checks count inherited selectors and reject complex or redundant rules',()=>{
  assert.equal(checkBudget({sites,rules}).total,rules.length);
  const rule=(selector,host='yandex.ru')=>({domains:[host],selector,line:1});
  const list=Array.from({length:100},(_,i)=>rule('.item'+i));
  const counts=checkBudget({sites,rules:[...list,rule('.extra','market.yandex.ru')]});
  assert.deepEqual(counts,{total:101,max:101,host:'market.yandex.ru'});
  assert.throws(()=>checkBudget({sites,rules:[rule('.'+'x'.repeat(limits.length))]}),/Simplify/);
  assert.throws(()=>checkBudget({sites,rules:[rule(Array(limits.commas+2).fill('i').join(','))]}),/Simplify/);
  assert.throws(()=>checkBudget({sites,rules:[rule('a:has(i)'.repeat(4))]}),/Simplify/);
  assert.throws(()=>checkBudget({sites,rules:[rule('.x'),rule('.x','auto.ru')]}),/Merge/);
});
