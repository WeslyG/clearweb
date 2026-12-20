import { load } from './lists.mjs';
import { checkBudget,limits } from './budget.mjs';
import { chromium } from 'playwright';
const {version,rules,sites} = load();
const browser = await chromium.launch({channel:process.env.CLEARWEB_CHANNEL || undefined});
try {
  const page = await browser.newPage();
  const selectors=await page.evaluate(list=>list.map(s=>{
    if (!CSS.supports('selector('+s+')')) throw Error('Invalid selector '+s);
    const sheet=new CSSStyleSheet();
    sheet.insertRule(s+' {}');
    return sheet.cssRules[0].selectorText;
  }),rules.map(r=>r.selector));
  const budget=checkBudget({rules,sites},selectors);
  console.log('Budget '+budget.total+'/'+limits.total+' rules • peak '+budget.max+'/'+limits.perHost+' on '+budget.host);
  for (const selector of sites.flatMap(s=>[s.guard,s.controls,s.follow?.link,...(s.signals||[])]).filter(Boolean)) {
    // querySelector accepts comma-separated control groups, unlike CSS.supports('selector(...)').
    if (!await page.evaluate(s=>{
      try { document.querySelector(s); return true } catch { return false }
    },selector)) throw Error('Invalid selector '+selector);
  }
  const trusted=rules.filter(r=>r.scriptlet).length;
  console.log('Clearweb '+version+' • '+sites.length+' domains • '+(rules.length-trusted)+' CSS • '+trusted+' trusted scriptlet(s) • 0 network rules');
} finally { await browser.close() }
