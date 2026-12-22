// These are typed selections from pinned Studio forms. The data passed to
// the BAS callback is an index. It can never become new page source text.
import {browserSample} from './worker-localfiles.mjs';
export const browserDigests=Object.freeze({
  browsersettings:'-_1Szl24Mefb9tdl3Tfk_UrUS7YD9-l9-zV_y7rBlWs',
  openfile:'FTYIjgqWdzcvxmUJn5BxDMWONaxS1uzdH9i8twBEIXA',
  dragfile:'nxdcDum_9utGFZ4F1nCXFh-FlGThvtvOKRIjCsKr784',
  script:'n553iAK17FcKh4lh0cRCus18wCKq3XLJHwcvB8oNtfQ',
  browserscript:'nX5xZpLtitXsFz0W-3h4mXzStF0-a5jdaSdNTWMzn-Q',
  javascript:'dkC5FhA3EUcOYtEYhvdhnd6VzPZoFhikygGG7WG7xO0',
  browserjavascript:'gKcEB_G1c-gpTWpKcuAzS0DNlmXqQnS_r3EQEimtn4k',
  onloadjavascript:'Ahs25drgGxXmvXQBB2M1BX4Njnl9zSLTepOh4i6JCWY',
  disablerules:'bEGygfTjOmZ6oDbQ_TvcSGYCixTX-xePG83jRUBfBqo'
});
export const browserActions=Object.freeze(Object.keys(browserDigests));
const marks=['BAS_page_start','BAS_render'];
const page=['document.links.length','document.images.length','document.forms.length','document.body.childElementCount'];
const element=['self.childElementCount','self.tagName.length','self.children.length'];
const metrics={
  javascript:['document.title','document.readyState',...page,...marks.map(name=>'performance.getEntriesByName("'+name+'").length')],
  script:['self.tagName','self.nodeName',...element],
  onloadjavascript:marks.map(name=>'performance.mark("'+name+'")'),
  browserjavascript:page.map(expr=>'[[MCP_PAGE_METRIC]] = '+expr+';'),
  browserscript:element.map(expr=>'[[MCP_ELEMENT_METRIC]] = '+expr+';')
};
function selected(index,values) {
  if(typeof index!=='number' || Math.floor(index) !== index || index<0 || index>=values.length)
    throw Error("Unknown browser measurement");
  return values[index];
}
function measurement(raw,key) {
  var result=JSON.parse(raw);
  if(!result.is_success) throw Error("Page measurement failed");
  var value=JSON.parse(result.variables)[key.slice(4)];
  if(typeof value!=='number' || Math.floor(value) !== value || value<0 || value>2147483647)
    throw Error("Invalid page measurement");
  return value;
}

// A cache mask may only be removed by the worker that installed it, while
// the same browser is alive. Never forward a list, wildcard or ALL to BAS.
function cacheRule(id,remember) {
  var owner=thread_number()+":"+_get_browser_process_id(), rules=GLOBAL._basCacheRules;
  if(!rules || rules.owner !== owner) rules=GLOBAL._basCacheRules={owner:owner,ids:[]};
  if(typeof id==="string" && /^CACHECTRL_[0-9]{1,20}$/.test(id)) {
    var index=rules.ids.indexOf(id);
    if(remember) {
      if(index<0) rules.ids.push(id);
      if(rules.ids.length>128) rules.ids.shift();
      return;
    }
    if(index>=0) return rules.ids.splice(index,1)[0];
  }
  if(!remember) throw Error("Use a cache mask created in this browser by this worker");
}
export const rememberCacheRule='('+cacheRule.toString()+')({{Save}},true);';

function frameLimit(value) {
  if(value !== 15 && value !== 30 && value !== 60) throw Error("Unsupported frame rate");
  return {MaxFPS:value};
}

export function browserForm(action) {
  const base={action,module:'BAS',reviewedBrowser:true};
  if(action==='browsersettings') return {...base,fields:[
    {id:'MaxFPS',type:'constr',class:'int',classes:['int'],data:'30',required:true,literalChoices:[15,30,60],
      label:'Максимум кадров в секунду для браузера потока (15, 30 или 60).'}
  ],code:'_settings(('+frameLimit.toString()+')({{MaxFPS}}))!'};
  if (action==='openfile'||action==='dragfile') return {...base,...browserSample(action)};
  if (action==='disablerules') return {...base,fields:[
    {id:'ids',type:'constr',class:'string',classes:['string'],data:'[[REPLACEMENT_ID_CACHE_ALLOW]]',required:true,ownedCacheRule:true}
  ],code:'/*Browser*/\n_disable_rules(('+cacheRule.toString()+')({{ids}},false))!'};
  const choices=metrics[action];
  const scoped=action==='script'||action==='browserscript';
  const advanced=action==='browserjavascript'||action==='browserscript';
  const id=advanced?'Code':scoped?'ScriptValue':'Value', mode=advanced?'expression':'string';
  const fields=[{id,type:'constr',class:mode,classes:[mode],data:choices[0],required:true,
    metricIndex:true,literalChoices:choices,literalText:true}];
  const arg='('+selected.toString()+')({{'+id+'}},'+JSON.stringify(choices)+')';
  if(action==='onloadjavascript') return {...base,fields,code:'/*Browser*/\nonloadjavascript('+arg+')!'};
  if(scoped) fields.unshift({id:'Selector',type:'constr',class:'string',classes:['string'],data:'',required:true});
  const path=scoped?'_SELECTOR = {{Selector}};\nwait_element_visible(_SELECTOR)!\nget_element_selector(_SELECTOR, false)':'page()';
  let code;
  if (advanced) {
    const out=scoped?'VAR_MCP_ELEMENT_METRIC':'VAR_MCP_PAGE_METRIC';
    // No inbound BAS value is sent to the page. Only the expected number
    // can return, even if a page supplies additional variable names.
    code=path+'.script2('+arg+',JSON.stringify({'+out+':0}))!\n'+
      out+' = ('+measurement.toString()+')(_result(),"'+out+'");';
  } else {
    const save=scoped?'SaveScript':'Save';
    fields.push({id:save,type:'var',data:scoped?'MCP_ELEMENT':'MCP_PAGE',required:true});
    code=path+'.script('+arg+')!\n{{'+save+'}} = _result();';
  }
  return {...base,fields,code,...(scoped?{selectorId:'Selector'}:{})};
}
