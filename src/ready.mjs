import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {load} from './lists.mjs';
import {checkBudget} from './budget.mjs';
import {assessRelease} from './release.mjs';

// Morning releases also cover fixes committed locally since the last push.
const args=process.argv.slice(2);
if (args.length && (args.length!==1 || args[0]!=='--published')) throw Error('Use npm run ready [-- --published]');
const ref=args.length ? 'origin/main' : 'HEAD';
const readBase=file=>execFileSync('git',['show',ref+':'+file],{encoding:'utf8'});
const base=load(readBase('filter.txt'),JSON.parse(readBase('sites.json')));
const candidate=load();
const counts=checkBudget(candidate);
const proofs=new Map();
for (const {domain,manualChecks=[]} of candidate.sites) {
  const file='reports/target/by-site/'+domain+'.json';
  if (existsSync(file)) {
    try {
      const proof=JSON.parse(readFileSync(file,'utf8'));
      const extra=domain==='music.yandex.ru' ? ['offer'] : [];
      for (const check of ['chrome',...manualChecks,...extra]) {
        delete proof[check];
        const receipt='reports/target/by-site/'+domain+'.'+check+'.json';
        if (existsSync(receipt)) proof[check]=JSON.parse(readFileSync(receipt,'utf8'));
      }
      proofs.set(domain,proof);
    }
    catch { /* A damaged report cannot confirm this domain. */ }
  }
}
const result=assessRelease(base,candidate,proofs);
const rulesChanged=result.ready.length+result.hold.length>0;
console.log({ref,baseVersion:base.version,rulesChanged,...result,counts,delta:candidate.rules.length-base.rules.length});
if (result.hold.length || result.unproven.length) process.exitCode=1;
