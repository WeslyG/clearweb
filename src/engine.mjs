import {CosmeticOption,Engine,Request,RequestType} from '@adguard/tsurlfilter';
import {load,rulesForHost} from './lists.mjs';

// Chrome may accept a selector that AdGuard silently discards during conversion.
// Compare exact content on every host, including aliases and inherited rules.
export function checkEngine(content,registry=load(content)) {
  const {rules,sites}=registry;
  for (const ignoreJS of [false,true]) {
    const engine=Engine.createSync({filters:[{id:1,content,ignoreJS,ignoreUnsafe:ignoreJS}]});
    for (const {domain} of sites) {
      const url='https://'+domain+'/';
      const request=new Request(url,url,RequestType.Document);
      const result=engine.getCosmeticResult(request,CosmeticOption.CosmeticOptionAll);
      const expected=rulesForHost(rules,domain);
      for (const rule of expected) {
        if (rule.scriptlet) continue;
        const actual=rule.style ? result.CSS.specific :
          rule.extended ? result.elementHiding.specificExtCss : result.elementHiding.specific;
        if (!actual.some(item=>item.content===(rule.style ? rule.css : rule.selector)))
          throw Error('AdGuard skipped or changed filter.txt:'+rule.line+' on '+domain);
      }
      if (result.JS.specific.length!==(ignoreJS ? 0 : expected.filter(r=>r.scriptlet).length))
        throw Error('Unexpected AdGuard scriptlet count on '+domain);
    }
  }
}
