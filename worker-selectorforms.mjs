// BAS toolbox GetPath, selector version 1.0, CSS only. The worker stores
// Selector alongside its typed values. The exported block stores it in Dat.p.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';

// Hash both the stock UI and code template, with normalized indentation.
// A changed form cannot silently select a different output or browser script.
const approved={
  text:'dnfxvVyubMNFrK5f9pjuZpijCqyJo5pRHoUPHHrR_MA',
  linkurl:'b6_EzSU1rpNdv6KDNbHqk0Bf6mpJWLIXT7MHWmGB9Wc',
  xml:'o02SRXfHBJ_2Pk0sZ0HGMAMEjvBuCoiOzay7H6m1H_4',
  attr:'zlSYWaKh7TG9n_iU81Voxoi5TM2HCNKWo1HfUXcFoL8',
  style:'06TxWnw4ShbZFPaqtdenVgHbbI6f54r_U0g3WdWsmR8',
  exist:'QWdGtTqHINo9icRIAh5cwO8Y3vVb_ocFknYorYfE7xQ',
  length:'QASmdupLmZZFctSd9rdiLq2p1r9_UedxThS4b5CwgzQ',
  waitelement:'Qo-po_yv8m6FXmkQwsvN1sC6WKmQQ_KbeWd0DGvVC9U',
  screenshot:'HDzhyR3dehvBV7uAHy9R023eTfQ_YRMHzBxdBFyfAqE',
  coordinates:'5y_nIq3eix1zPfIXJCmhhu1xmpBt-MxBDdcZDI2d48c'
};
const stringField=id=>({id,type:'constr',class:'string',classes:['string'],data:'',required:true});
const normalize=s=>s.trim().split('\n').map(l=>l.trim()).join('\n');

function controls(html) {
  const fields=[stringField('Selector')];
  for (const [,type,body] of html.matchAll(/\$\(['"]#(variable_constructor|input_constructor|checkbox)['"]\)\.html\(\)\)\(\s*\{([\s\S]*?)\}\s*\)\s*%>/g)) {
    const id=/\bid\s*:\s*"(\w+)"/.exec(body)?.[1];
    if (!id || fields.some(f=>f.id===id)) return;
    if (type==='variable_constructor') {
      const data=/\bdefault_variable\s*:\s*"([A-Z_0-9]+)"/.exec(body)?.[1];
      if (!data) return;
      fields.push({id,type:'var',data,required:true});
    } else if (type==='checkbox') fields.push({id,type:'check',data:/\bchecked\s*:\s*true/.test(body)});
    else fields.push(stringField(id));
  }
  return fields;
}

function render(action,source,fields) {
  const variable=fields.find(f=>f.type==='var')?.id;
  const path='get_element_selector(_SELECTOR, '+(action==='length')+')'+(action==='exist'?'.nowait()':'');
  let waiter='_SELECTOR = {{Selector}};\nwait_element(_SELECTOR)!';
  if (action==='waitelement') {
    // BAS selects the waiter when compiling the checkbox. In the worker
    // either branch may run, so both need native BAS continuations.
    waiter='_SELECTOR = {{Selector}};\n'+
      '_if({{Check}}, function(){\nwait_element_visible(_SELECTOR)!\n})!\n'+
      '_if(!{{Check}}, function(){\nwait_element(_SELECTOR)!\n})!';
  } else if (action==='exist') {
    source=source.replace(/<% if\(imagesearch\)\{ %>[\s\S]*?<% }else if\(query\)\{ %>/,'')
      .replace('<% if(isvisible){ %>','')
      .replace('_if(<%= variable %>,','_if({{Check}} && <%= variable %>,')
      .replaceAll('<% } %>','');
  } else if (action==='length') {
    source=source.replace('<% if(query){ %>','').replace('<% } %>','');
  } else if (action==='coordinates') {
    source=source.replace(/<% if\(_SelectorModel\.get\("is_image"\)\)\{ %>[\s\S]*?<% }else\{ %>/,'')
      .replace('<% } %>','');
  }
  const slots={waiter,path,query:'{{Selector}}',attr:'{{Value}}',style:'{{Value}}',
    variable:'{{'+variable+'}}',x:'{{X}}',y:'{{Y}}',width:'{{Width}}',height:'{{Height}}',
    absolute_x:'{{AbsoluteX}}',absolute_y:'{{AbsoluteY}}'};
  const code=source.replace(/<%=\s*(\w+)\s*%>/g,(expr,key)=>slots[key]??expr);
  const keys=new Set(Array.from(code.matchAll(/\{\{(\w+)\}\}/g),m=>m[1]));
  if (/<%|%>/.test(code) || fields.length!==keys.size || fields.some(f=>!keys.has(f.id))) return;
  return code;
}

export async function selectorForms(root) {
  const file=join(root,'html','toolbox','index_prepared.html');
  let html;
  try {
    const info=await lstat(file);
    if (!info.isFile() || info.size>16*1024*1024) return [];
    html=await readFile(file,'utf8');
  } catch (e) {
    if (e.code==='ENOENT') return [];
    throw e;
  }
  const templates=new Map();
  for (const [,key,content] of html.matchAll(/<script\s+type="text\/template"\s+id="(\w+)"\s*>([\s\S]*?)<\/script>/gi)) {
    if (!Object.hasOwn(approved,key.replace(/_code$/,''))) continue;
    templates.set(key,templates.has(key)?null:normalize(content));
  }
  const forms=[];
  for (const [action,digest] of Object.entries(approved)) {
    const ui=templates.get(action);
    const source=templates.get(action+'_code');
    if (!ui || !source || createHash('sha256').update(ui+'\n'+source).digest('base64url')!==digest) continue;
    const fields=controls(ui);
    if (!fields) continue;
    const code=render(action,source,fields);
    if (code) forms.push({action,module:'BAS',fields,code,selectorId:'Selector'});
  }
  return forms;
}
