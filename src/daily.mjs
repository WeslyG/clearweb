// Measure actual wheel input. A nested list can scroll while the window stays put.
async function wheel(page,delta,settleMs,documentOnly,wheelX) {
  const {width,height}=page.viewportSize();
  const x=wheelX ?? Math.floor(width/2), y=Math.floor(height/2);
  await page.mouse.move(x,y);
  const probe=await page.evaluateHandle(({x,y,down,documentOnly})=>{
    const elements=new Set([document.scrollingElement||document.documentElement]);
    for (let el=documentOnly ? null : document.elementFromPoint(x,y);el;el=el.parentElement) {
      if (/auto|scroll|hidden/.test(getComputedStyle(el).overflowY)) elements.add(el);
    }
    const starts=[...elements].filter(Boolean).map(el=>[el,el.scrollTop]);
    const room=starts.some(([el,top])=>down ? el.scrollHeight-el.clientHeight-top>2 : top>2);
    return ()=>({
      room,
      moved:starts.some(([el,top])=>el.isConnected && (down ? el.scrollTop>top : el.scrollTop<top)),
    });
  },{x,y,down:delta>0,documentOnly});
  try {
    await page.mouse.wheel(0,delta);
    await page.waitForTimeout(500);
    const early=await probe.evaluate(read=>read());
    if (settleMs) await page.waitForTimeout(settleMs);
    return early.moved || !settleMs ? early : await probe.evaluate(read=>read());
  } finally { await probe.dispose() }
}

export async function scrollWithRules(page,rules,delta,settleMs=1100,documentOnly=false,wheelX) {
  const content=rules.filter(r=>r.css).map(r=>r.css).join('\n');
  const style=content ? await page.addStyleTag({content}) : null;
  const move=ms=>wheel(page,delta,ms,documentOnly,wheelX);
  let result;
  try {
    result=await move(settleMs);
    // Wait for late movement and retry with CSS still active before blaming it.
    if (!result.moved && result.room && style) result=await move(0);
  } finally { if (style) await style.evaluate(el=>el.remove()) }
  if (result.moved) return 'moved';
  if (!result.room) return 'edge';
  // A pre-existing dialog or a map can consume the wheel. Compare without our CSS.
  if (style && (await move(0)).moved) return 'blocked';
  return 'uncertain';
}

export function withScroll(row,scroll) {
  if (!scroll || !row.hits) return row;
  const status=scroll==='blocked' ? 'regression' :
    scroll==='uncertain' && row.status==='ok' ? 'review' : row.status;
  return {...row,status,scroll};
}

// Compare like-for-like samples. Changed counts are leads for review, never edits.
export function changesSince(previous,current) {
  const key=r=>[r.site,r.page,r.width,r.pos||'top'].join('/');
  const index=new Map(previous.map(row=>[key(row),row]));
  const changes=[];
  for (const row of current) {
    const old=index.get(key(row));
    if (!old || row.status==='manual') continue;
    const fields=['status','signalsBefore','signalsAfter','remaining','lostControls','lostPreserved','preserved','lostInteraction','covered','overflow','scroll','returnScroll','e1Ad','http'];
    const changed=fields.filter(k=>row[k]!==old[k]);
    if (JSON.stringify(old.unresolved)!==JSON.stringify(row.unresolved)) changed.push('unresolved');
    for (const field of ['hits','unique','styleEffects']) {
      if (Object.keys(row[field]||{}).some(id=>Object.hasOwn(old[field]||{},id) &&
          Boolean(old[field][id])!==Boolean(row[field][id]))) changed.push(field);
    }
    if (changed.length) changes.push({sample:key(row),changed,from:old.status,to:row.status});
  }
  return changes;
}

// A different measurement is a lead, not proof that a website changed its layout.
export function changeSummary(previous,changes,verdicts) {
  if (!previous) return ['Нет предыдущего полного прогона для сравнения.'];
  const fields=new Map();
  for (const {sample,changed} of changes) {
    const domain=sample.split('/')[0];
    if (!fields.has(domain)) fields.set(domain,new Set());
    for (const key of changed) fields.get(domain).add(key);
  }
  const lines=[];
  for (const [domain,status] of Object.entries(verdicts)) {
    if (status==='manual') continue;
    const old=previous.verdicts?.[domain];
    const details=[...(fields.get(domain)||[])];
    if (!old || old==='manual') details.unshift('нет сравнения');
    else if (old!==status) details.unshift(old+' → '+status);
    if (details.length) lines.push('- '+domain+' — '+details.join(', '));
  }
  return lines.length ? lines : ['В сопоставимых замерах изменений нет.'];
}
