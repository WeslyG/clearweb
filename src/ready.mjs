import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {load} from './lists.mjs';
import {checkBudget} from './budget.mjs';
import {assessRelease} from './release.mjs';

const head=file=>execFileSync('git',['show','HEAD:'+file],{encoding:'utf8'});
const base=load(head('filter.txt'),JSON.parse(head('sites.json')));
const candidate=load();
const counts=checkBudget(candidate);
const proofs=new Map();
for (const {domain,manualChecks=[]} of candidate.sites) {
  const file='reports/target/by-site/'+domain+'.json';
  if (existsSync(file)) {
    try {
      const proof=JSON.parse(readFileSync(file,'utf8'));
      for (const check of ['chrome',...manualChecks]) {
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
console.log({...result,counts,delta:candidate.rules.length-base.rules.length});
if (result.hold.length || result.unproven.length) process.exitCode=1;
