// Only for a public E1 article in the isolated Chromium audit. The ad controls
// live in a closed shadow root. Never send a mouse event to the creative.
const article=/^https:\/\/(?:www\.)?e1\.ru\/text\/[\w-]+\/20\d{2}\/\d{2}\/\d{2}\/\d+\/?$/;

// Runs on the shadow root. Check the target and dispatch synchronously so a
// timer or layout change cannot redirect an input to the slot underneath.
function dismiss(url) {
  const host=this.host;
  const visible=el=>el?.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    el.offsetWidth>0 && el.offsetHeight>0;
  if (location.href!==url || !host.isConnected || !visible(document.querySelector('h1')) ||
      getComputedStyle(document.body).overflowY!=='hidden' ||
      document.elementFromPoint(innerWidth/2,innerHeight/2)!==host ||
      [...document.querySelectorAll('dialog[open],[role="dialog"],[aria-modal="true"],iframe[src*="captcha" i]')].some(visible))
    return;
  const roots=this.querySelectorAll('[data-container="outer"] [data-fullscreen-element="root"]');
  const root=roots[0];
  if (roots.length!==1 || !visible(root) || root.offsetWidth<innerWidth*.9 || root.offsetHeight<innerHeight*.9 ||
      root.querySelector('dialog, [role="dialog"], form, input, [aria-modal="true"]')) return;
  const slots=root.querySelectorAll('[data-fullscreen-element="slot"]');
  const slot=slots[0];
  if (slots.length!==1 || !visible(slot) || !slot.querySelector('a[data-asset-click]')) return;
  // Some carousels mark each creative instead of labelling the outer shell.
  const labelled=[...root.querySelectorAll('span')].some(n=>
    !slot.contains(n) && n.textContent.trim()==='Реклама' && visible(n));
  if (!labelled && slot.querySelectorAll('[data-ad-id]:has(a[data-asset-click])').length<2) return;
  const buttons=root.querySelectorAll('[data-fullscreen-element="close"]');
  const close=buttons[0];
  const unsafe='a,button,form,[role="link"],[data-asset-click],[data-fullscreen-element="slot"]';
  if (buttons.length!==1 || close.tagName!=='DIV' || !close.querySelector('svg path') ||
      close.closest(unsafe) || close.querySelector(unsafe) || close.matches('[aria-disabled="true"],[disabled]')) return;
  const timer=root.querySelector('[data-fullscreen-element="close-timer"]');
  const early=visible(timer) && !slot.contains(timer);
  if (!early && !visible(close)) return;
  close.click();
  return early ? 'closed-early' : 'closed';
}

async function shadowRoot(session) {
  const {result}=await session.send('Runtime.evaluate',{
    expression:'document.elementFromPoint(innerWidth/2,innerHeight/2)'
  });
  if (!result.objectId) return;
  const {node}=await session.send('DOM.describeNode',{objectId:result.objectId,depth:1,pierce:true});
  const shadow=node.shadowRoots?.find(r=>r.shadowRootType==='closed');
  if (!shadow) return;
  const {object}=await session.send('DOM.resolveNode',{backendNodeId:shadow.backendNodeId});
  return object.objectId;
}

export async function closeE1Ad(page) {
  const url=page.url();
  if (!article.test(url)) return 'skipped';
  let session;
  try {
    // The lock can appear shortly after the article. No generic dialog fallback.
    const locked=()=>page.evaluate(()=>getComputedStyle(document.body).overflowY==='hidden');
    for (let i=0;i<6 && !await locked();i++) await page.waitForTimeout(200);
    if (page.url()!==url) return 'unresolved';
    if (!await locked()) return 'absent';
    session=await page.context().newCDPSession(page);
    // The page can lock before the creative and its label have been painted.
    // Retry identification only. Never repeat a click, even on an exception.
    let objectId,phase;
    for (let i=0;i<9;i++) {
      if (i) await page.waitForTimeout(175);
      if (page.url()!==url) return 'unresolved';
      objectId=await shadowRoot(session);
      if (!objectId) continue;
      const {result,exceptionDetails}=await session.send('Runtime.callFunctionOn',{
        objectId,functionDeclaration:dismiss.toString(),arguments:[{value:url}],returnByValue:true
      });
      if (exceptionDetails) return 'unresolved';
      phase=result.value;
      if (phase) break;
    }
    if (!['closed-early','closed'].includes(phase)) return 'unresolved';
    const gone=function(){
      return getComputedStyle(document.body).overflowY!=='hidden' &&
        (!this.host.isConnected || !this.host.checkVisibility({opacityProperty:true,visibilityProperty:true}));
    };
    for (let i=0;i<10;i++) {
      await page.waitForTimeout(150);
      const check=await session.send('Runtime.callFunctionOn',{objectId,functionDeclaration:gone.toString()});
      if (page.url()===url && check.result.value===true) return phase;
    }
  } catch {
    // A detached frame or changed DOM supplies no proof of dismissal.
  } finally {
    await session?.detach().catch(()=>{});
  }
  return 'unresolved';
}
