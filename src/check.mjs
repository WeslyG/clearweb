import { load } from './lists.mjs';
import { chromium } from 'playwright';
const {version,rules,sites} = load();
const browser = await chromium.launch({channel:process.env.CLEARWEB_CHANNEL || undefined});
try {
  const page = await browser.newPage();
  for (const selector of [...rules.map(r=>r.selector),...sites.flatMap(s=>[s.guard,s.follow?.link,...(s.signals||[])])].filter(Boolean)) {
    if (!await page.evaluate(s=>CSS.supports('selector('+s+')'),selector)) throw Error('Invalid selector '+selector);
  }
  console.log('Clearweb '+version+' • '+sites.length+' domains • '+rules.length+' cosmetic rules • 0 network rules');
} finally { await browser.close() }
