import {readFileSync} from 'node:fs';
import {checkEngine} from './engine.mjs';
import { load } from './lists.mjs';
import { checkBudget } from './budget.mjs';
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
const source=readFileSync('filter.txt','utf8');
const registry=load(source);
const {version,rules,sites}=registry;
checkEngine(source,registry);
const browser = await chromium.launch({channel:process.env.CLEARWEB_CHANNEL || undefined});
try {
  const page = await browser.newPage();
  if (rules.some(r=>r.extended))
    await page.addScriptTag({path:createRequire(import.meta.url).resolve('@adguard/extended-css')});
  const selectors=await page.evaluate(list=>list.map(({selector:s,extended})=>{
    if (extended) {
      const result=window.ExtendedCss.ExtendedCss.validate(s);
      if (!result.ok) throw Error(result.error);
      return s;
    }
    if (!CSS.supports('selector('+s+')')) throw Error('Invalid selector '+s);
    const sheet=new CSSStyleSheet();
    sheet.insertRule(s+' {}');
    return sheet.cssRules[0].selectorText;
  }),rules);
  const counts=checkBudget({rules,sites},selectors);
  console.log(counts.total+' rules • peak '+counts.max+' on '+counts.host);
  for (const selector of sites.flatMap(s=>[s.guard,s.controls,s.preserve,s.paidPosts,s.sticky,s.follow?.link,...(s.signals||[])]).filter(Boolean)) {
    // querySelector accepts comma-separated control groups, unlike CSS.supports('selector(...)').
    if (!await page.evaluate(s=>{
      try { document.querySelector(s); return true } catch { return false }
    },selector)) throw Error('Invalid selector '+selector);
  }
  const trusted=rules.filter(r=>r.scriptlet).length;
  const extended=rules.filter(r=>r.extended).length;
  console.log('Clearweb '+version+' • '+sites.length+' domains • '+(rules.length-trusted-extended)+' CSS • '+extended+' ExtendedCss • '+trusted+' trusted scriptlet(s) • 0 network rules');
} finally { await browser.close() }
