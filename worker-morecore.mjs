// BAS 31.3.4 and 31.5.0, ordinary CSS interaction and coordinate forms. Inspect only
// the pinned toolbox markup. Never evaluate underscore or selector scripts.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeControl,loopExits} from './worker-controls.mjs';
import {jumpTemplates,verifiedJumps} from './worker-jumps.mjs';
import {browserDigests,browserForm} from './worker-browserforms.mjs';
import {endDigests,endForm} from './worker-endforms.mjs';
import {acquisitionForm} from './worker-resourceforms.mjs';

const approved={
  reset:'Rvts3aokQ-H5-y9bNSTpf8oD70P-YysxJvZqmX4zHAM',
  getallcache:'XsxVnBhfxhR21qG3VlegoVg7IyR-EftZv28AgA-8wKU',
  getfromcache:'7NeDGWJOmunrEOz_q6p2EGDFIiBzNBxMJmoQG6gY27E',
  cleardata:'oyyurBycsHidKUmAw7qApBbsvxzM8dWIrTQQdILBMFI',
  setheader:'IJyTNm9EGzlBFgM67X_gOUu814zUk_BS1XveuSK_yDQ',
  httpclientgetheader:'fWiTKXx89RJ_q7r9aWYRymqCZzMiTE4UAz-N51-9Rhw',
  clearmasks:'5J6GAzQYmFH98NtYYw67tS0Z6LtiTSPMy0Hw8QORh5E',
  loopelement:'K7BfcMMY4IlQrmUeOyB_dThdD_DBBIuenwZAwqcSwmc',
  ignoreerrors:'j6pLIEn0DlDpPxCVpNG5S5PGud8n4Jh38iD6C1CVFjI',
  if:'8nCvWkiOj5yDYgLGFMF3YZgNBWsyncYoGgXSS1ZMILk',
  while:'1TgLLv4UXmyE2YK-ZcgRb7uvGTzV9bgMPlDZs8-6pA8',
  for:'lQzkQaCmsGH4t1VyGlZHL3qAKQ6xDz-I9uZOLTJCV8g',
  foreach:'mX6Sjgb8zzCrc1b7M8AdQIeD975byxycw2r9Khxgua8',
  allowpopups:'K_DUe7zUQgI9fEsPbJ5kB1C9r0sgRb3zNYrx5wUQNZw',
  allowdownloads:'69BeaatYRDwCEcgVbbkf2LT9JPgs8kvRXgq4GgCh-ig',
  httpclientreset:'fontRMJ56puAf4mcYcHFTyvgBNOVzHkOGYWsq47U58g',
  openbrowser:'K6dB5IwWvubEUX2HRbX4Q8JwxSU4WWOU591YtBDYQtQ',
  closebrowser:'H_JIJj3TqhC4gyQwoofFOG5ufM5g-3XCwVLWb6EDdog',
  getfunctionparameter:'4ovPeLQ1ExDW1m85chYRbjzU1io91MVF7qxWY7f_gj0',
  set:'n3FQSU7AqncrEsd0_T3lwuHucdZH3upyf55cbNP6YwU',
  check:'5Tr0ZaPWUqBuuFlSPXuzrCA1u4VBeoJl5FDt0FejCik',
  clear:'B7iWcpV3J15GyN5bGCWGUFCg6rXX-z4lLl2YCztUyJM',
  clickelement:'ZCI9PBSlZ_SeK190OcVqa-rA4Djif4HLWqUke4sR5SE',
  drag:'SFS9aNTRS81GiObO0E5aOMZaqevfU1OCN7PDwfZ1PEs',
  dragelement:'-OUGj2MVhun0G7hvBakXfLyLrGTotI4P9tyyympb2lY',
  dropelement:'txn-5_skEmBDi-JhXAr4zH_4XShOwoLA1bUmDPYkcTM',
  focus:'VByd24WeuxtPBfhs2svTv0IO_tXa8Y7MDxQbAaQWXAo',
  move:'FI5_vNNkVreiQZ1iqyVz10p28F_XKifAQzvIoAVFZJA',
  moveandclick:'WJfcs3Itn2r9cMPmhgMtGYQxf2q0z8974fuW1Q6p_Ls',
  moveandclickelement:'xDMdqLaogOS-K9YWZvMvxvrFKqb1vdPfxlEYCGoFpYk',
  moveelement:'VRdWVy0bLtAQioefdF7YS21TMTNgDQXPoR5RZRQqpmU',
  set_integer:'hxhutper1s8nePKCQhKrYWrA_pwuUuzwABBaNk5jwSM',
  set_random:'uFplXdKB341v_MBESnPT6UVIPr7scl486BFpfdGKxCQ',
  typeelement:'5XquAzqJBNH1TWD_meMu_Oij-3yahJwd-0YySt8K8gc',
  set_attr:'Z1RmwfuZmgewKFP5lOuJlQb57lrvNNboetR0y9rHy7Q',
  waitfiledownload:'7Ekrw7L6WhHxRepWO6iW6iWH87K5gaV2BPMYUsqYZKc',
  result:'b_Vy-5aKnntB8zozrqtjzSjqSiN4cp3PDqAsIPre5Fc',
  timeout:'gYNom3SmPWph1MtWegRoaH8Ijay3XyEy0iFRy1j8e_o'
};

export const allowedAttribute=/^(?:title|placeholder|alt|aria-label|aria-description|aria-checked|aria-expanded)$/i;
// In 31.5.0 the three templates gained an optional StrictClick checkbox.
// Compile only their unchecked default. Existing non-default controls must
// still pass the exact Dat/fields match in worker-templates.
const click315={
  typeelement:'YhVEBzis8EEponuHqPu6uJemeNcgcWtFHSFNxSfnAoA',
  clickelement:'-NpFXHHIG3ULfpkc4Ntdic3S70m8JE2hKtRFwaBheD8',
  moveandclickelement:'gJOkeocYqD8eAuDOq-NtDOU38ZE96m_4TTixyohVeuU'
};
const normalize=s=>s.trim().split('\n').map(l=>l.trim()).join('\n');
const string=id=>({id,type:'constr',class:'string',classes:['string'],data:'',required:true});
const integer=(id,data)=>({id,type:'constr',class:'int',data,required:true});
const check=id=>({id,type:'check',data:false});
const select=(id,values)=>({id,type:'select',data:values[0],choices:values.map(value=>({value,label:value}))});

const cssMasks=['*.css','*app.css','*style.css','*theme.css','*mcp-1.css','*mcp-2.css'];
const metaMasks=[...cssMasks,'*.png','*.webp','*.jpg','*.woff','*.woff2'];
function cacheFilter(mask,choices) {
  if(choices.indexOf(mask)<0) throw Error("Unsupported static resource filter");
  return {or:false,data:[{match:true,type:"Mask",value:mask}]};
}
function cacheMetadata(raw) {
  var items=JSON.parse(raw);
  if(!Array.isArray(items)) throw Error("Unexpected cache metadata");
  var list=[];
  for(var i=0;i<items.length && i<100;i++){
    var item=items[i] || {},status=Number(item.status || item.statusCode || item.code);
    list.push({status:status>=100 && status<=599 && Math.floor(status)===status?status:null,
      method:item.method==="GET" || item.method==="HEAD"?item.method:null});
  }
  return list;
}
function stylesheet(raw) {
  if(typeof raw!=="string" || raw.length>65536 ||
     /url\s*\(|@import|data:|https?:|password|token|secret|authorization|cookie|session|bearer|credential/i.test(raw) ||
     !/^[a-z0-9\s.{}#%:;,_!()>*+~-]*$/i.test(raw)) throw Error("Expected a plain stylesheet without references");
  return raw;
}
function controls(action,ui) {
  if (action==='getallcache' || action==='getfromcache') {
    const meta=action==='getallcache';
    const off=id=>({id,type:'check',data:false,literalChoices:[false]});
    return {fields:[{...string('Value'),data:'*.css',literalChoices:meta?metaMasks:cssMasks},
      ...(meta?[{id:'withoutBody',type:'check',data:true,literalChoices:[true]}]:[off('waitItem'),off('Check')]),
      {id:'Save',type:'var',data:meta?'CACHE_META':'CACHED_CSS',required:true}]};
  }
  if (action==='setheader') return {fields:[
    {...string('Name'),data:'Accept',classes:['string'],literalChoices:['Accept']},
    {...string('Value'),data:'application/json',classes:['string'],literalChoices:['application/json','text/html','text/plain','*/*']}
  ]};
  const selector=ui.includes("$('#path')");
  const fields=selector ? [string('Selector')] : [];
  if (action==='httpclientgetheader') fields.push({...string('Value'),data:'Content-Type',
    literalChoices:['Content-Type','Content-Length','Content-Encoding','Content-Language','Cache-Control','Last-Modified','Date','Expires','Retry-After','Accept-Ranges']},
    {id:'Save',type:'var',data:'RESPONSE_META'});
  if (['move','drag','moveandclick'].includes(action)) {
    const prefix=action==='move' ? 'Move' : '';
    fields.push(integer(prefix+'X','0'),integer(prefix+'Y','0'));
  }
  if (action.startsWith('moveandclick'))
    fields.push(check('Check2'),select('Select',['left','right','double']));
  if (['focus','clickelement','moveandclickelement'].includes(action)) fields.push(check('Check'));
  if (action==='typeelement') fields.push(string('TypeData'),integer('TypeInterval','100'));
  if (action==='set_integer') fields.push(integer('Value','0'));
  if (action==='set') fields.push(string('Value'));
  if (action==='getfunctionparameter') fields.push(string('ParameterName'),{id:'Save',type:'var',data:'FUNCTION_PARAMETER'});
  if (action==='set_attr') fields.push(string('Name'),string('Value'));
  if (action==='waitfiledownload') fields.push({id:'Save',type:'var',data:'DOWNLOADED_FILE_PATH',required:true});
  if (action==='result') fields.push(string('Value'),select('Select',Array.from('123456789')));
  if (action==='timeout') fields.push(integer('Value','60000'),select('Type',['general','fullpageload']));
  return {fields,...(selector ? {selectorId:'Selector'} : {})};
}

// BrowserAutomationStudio_MouseCustom normally chooses one of these commands
// when saving a project. Compile each branch once and pass only the choice.
function click(x,y) {
  return [
    '_if_else({{Check2}},function(){',
    '_type("<CONTROL><MOUSELEFT>",100)!',
    '},function(){',
    '_if({{Select}} == "left",function(){',
    'mouse('+x+','+y+')!',
    '})!',
    '_if({{Select}} == "right",function(){',
    '_type("<MOUSERIGHT>",100)!',
    '})!',
    '_if({{Select}} == "double",function(){',
    '_type("<MOUSEDOUBLE>",100)!',
    '})!',
    '})!'
  ].join('\n');
}

function render(action,source) {
  if (action==='getallcache' || action==='getfromcache') {
    const meta=action==='getallcache';
    const filter='('+cacheFilter.toString()+')({{Value}},'+JSON.stringify(meta?metaMasks:cssMasks)+')';
    const guard=meta?'{{withoutBody}} !== true':'{{waitItem}} !== false || {{Check}} !== false';
    return '/*Browser*/\nif('+guard+') throw Error("Unsupported cache settings");\n'+
      (meta?'_cache_get_all_without_body':'cache_get_string')+'('+filter+')!\n'+
      '{{Save}} = ('+(meta?cacheMetadata:stylesheet).toString()+')(_result());';
  }
  if (action==='setheader') return 'if({{Name}} !== "Accept" || ["application/json","text/html","text/plain","*/*"].indexOf({{Value}})<0) throw Error("Invalid Accept header");\n'+
    source.replace('<%= name %>','{{Name}}').replace('<%= value %>','{{Value}}');
  const visible=!['focus','set_attr'].includes(action);
  const x=action==='move' ? '{{MoveX}}' : '{{X}}';
  const y=action==='move' ? '{{MoveY}}' : '{{Y}}';
  const target=['move','drag','moveandclick'].includes(action) ? '{x:('+x+'),y:('+y+')}' : '_SELECTOR';
  const slots={
    param_name:'{{ParameterName}}',
    x,y,move_settings:'{}',scroll_params:'{}',emulation_settings:'{useGeneral:true,target:'+target+'}',
    path:'get_element_selector(_SELECTOR, false)',
    waiter:'_SELECTOR = {{Selector}};\n'+(visible?'wait_element_visible':'wait_element')+'(_SELECTOR)!',
    click_type:'{{Select}}',holdctrl:'{{Check2}}',wait:'false',text:'{{TypeData}}',interval:'{{TypeInterval}}',
    variable:'{{Save}}',set:'{{Value}}',value:'{{Value}}',number:'(parseInt({{Select}},10) - 1)',
    name:'(function(n){if(typeof n !== "string" || !'+allowedAttribute+'.test(n)) throw Error("Invalid attribute"); return n;})({{Name}})'
  };
  // No image matching, custom timeout, or advanced emulation overrides.
  let code=source.replace(/<%= timeout_(?:waiter|general)\(\) %>\n/g,'')
    .replace(/<% if\(_SelectorModel\.get\("is_image"\)\)\{ %>[\s\S]*?<% }else\{ %>\n([\s\S]*?)\n<% } %>/g,'$1')
    .replace(/<% if\(emulation_time !== '""'\)\{ %>.*?<% } %>/g,'')
    .replace(/<% if\(additional_emulation !== '""'\)\{ %>.*?<% }else\{ %>(.*?)<% } %>/g,'$1')
    .replace(/<% if\(additional_emulation !== '""'\)\{ %>.*?<% } %>/g,'')
    .replace(/<%= BrowserAutomationStudio_GetEmulationTarget\((?:x,y)?\) %>/g,target)
    .replace('<%= BrowserAutomationStudio_MouseCustom(x,y) %>',click(x,y))
    .replace('<%= BrowserAutomationStudio_MouseCustom("X","Y") %>',click('X','Y'));
  if (action==='typeelement') {
    // Use the ordinary keyboard branch only. Never compose page JS from text.
    code=code.replace('<% if(!disableemulation){ %>\n','')
      .replace(/\n<% }else{ %>\n<%= path %>\.script_internal\("self\.value=.*\n<% } %>$/,'');
  }
  if (['focus','clickelement','moveandclickelement'].includes(action)) {
    code=code.replace('<% if(!disableemulation){ %>','_if_else(!{{Check}},function(){')
      .replace('<% if(native_emulation){ %>','_if_else({{Check}},function(){')
      .replace('<% }else{ %>','},function(){').replace('<% } %>','})!');
  }
  if (action==='timeout') {
    code=code.replace('<% if(type == "general"){ %>','if ({{Type}} == "general") {')
      .replace('<% }else if(type == "fullpageload"){ %>','} else if ({{Type}} == "fullpageload") {')
      .replace(/<% }else\{ %>[\s\S]*$/,'}').replaceAll('<%= timeout %>','{{Value}}');
  }
  return code.replace(/<%=\s*(\w+)\s*%>/g,(expr,key)=>slots[key]??expr);
}

export async function moreCore(root,includeReviewed=false) {
  const known=includeReviewed?{...approved,...browserDigests,...endDigests}:approved;
  const file=join(root,'html','toolbox','index_prepared.html');
  let html;
  try {
    const stat=await lstat(file);
    if (!stat.isFile() || stat.size>16*1024*1024) return [];
    html=await readFile(file,'utf8');
  } catch (e) {
    if (e.code==='ENOENT') return [];
    throw e;
  }
  const templates=new Map();
  for (const [,key,content] of html.matchAll(/<script\s+type="text\/template"\s+id="(\w+)"\s*>([\s\S]*?)<\/script>/gi)) {
    if (!['mouseclicksettings','break_code','continue_code','resource_code','setvariable','setvariable_code'].includes(key) && !jumpTemplates.includes(key) &&
        !Object.hasOwn(known,key.replace(/_code$/,''))) continue;
    templates.set(key,templates.has(key)?null:normalize(content));
  }
  const forms=[],jumps=await verifiedJumps(root,templates,html);
  const acquisition=includeReviewed && acquisitionForm(templates);
  if (acquisition) forms.push(acquisition);
  for (const [action,digest] of Object.entries(known)) {
    const ui=templates.get(action);
    let source=templates.get(action+'_code');
    const extra=action.startsWith('moveandclick') ? '\n'+templates.get('mouseclicksettings') : '';
    if (!source || !ui) continue;
    const signature=createHash('sha256').update(ui+'\n'+source+extra).digest('base64url');
    if (signature===click315[action]) {
      source=source.replace(/^<% var check_click_occlusion = .*\n/m,'')
        .replace(/^<% if\(check_click_occlusion\)\{ %>\n[\s\S]*?^<% \} %>\n/gm,'');
    } else if (signature!==digest) continue;
    if (Object.hasOwn(browserDigests,action)) {
      forms.push(browserForm(action));
      continue;
    }
    if (Object.hasOwn(endDigests,action)) {
      forms.push(endForm(action));
      continue;
    }
    const control=nativeControl(action,source);
    if (control) {
      if (['while','for','foreach','loopelement'].includes(action) &&
          Object.entries(loopExits).every(([name,code])=>templates.get(name+'_code')===code)) {
        control.loopExits=true;
        if (jumps) control.loopJumps=true;
      }
      forms.push(control);
      continue;
    }
    const def=controls(action,ui);
    const code=render(action,source);
    const used=new Set([...code.matchAll(/\{\{(\w+)\}\}/g)].map(m=>m[1]));
    if (/<%|%>/.test(code) || used.size!==def.fields.length || def.fields.some(f=>!used.has(f.id))) continue;
    forms.push({action,module:'BAS',...def,code,...(action==='setheader'?{safeAccept:true}:{})});
  }
  return forms;
}
