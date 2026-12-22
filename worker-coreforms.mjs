// Static toolbox reader for the built-in BAS 31.3.4 actions. Each reviewed
// _code template is pinned separately, so a missing or changed form cannot
// silently introduce code into prepared projects or disable unrelated forms.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {rememberCacheRule} from './worker-browserforms.mjs';
import {ruleForm,ruleDigests} from './worker-localrules.mjs';

const approved={
  ...ruleDigests,
  httpclientclearheader:'vVY2RPyjAoAs6VqXXgdclw_9m45R7iXvjBzErEhn5NA',
  httpclientsetheader:'6hLw7UgiY5O0XXA6CpDROkrVqg74mad5RLZMXBq-bAw',
  notification:'XPSN3M1BpjLxO2sR7dnCMRvNFgHCDgCL45l0Rr2TU9w',
  promptresult:'efVLPJfM3UeMvb-F9yb81TqbUqhwMp74YG7RV8WR_f4',
  cachemaskallow:'Mr8w3FS_scTR99zcZbB0kSaIor5Lc1SKN-6Hib_JuWs',
  cachemaskdeny:'p4GMY2QXmYCWdwWB1nG5YCMZ89p-ZWVGbR_qXPwXGmA',
  requestmaskallow:'pJ4KRFqPiTH-lV7aAJVa9ZttdRIyzqFHQDGFk8r3h9U',
  requestmaskdeny:'sbmpwe6BEJMl1v_Zg9LWMzf8e0LPskZg5TCHlqrTeRU',
  clearlog:'mbWXFItSrX5eLgXTyNNM9vALFcPeQO2fHypOv_Nc2gw',
  httpclienturl:'RSO3FZCqCZ11mvUq9hHTFEHHtEqMnIUx1tUYTU3mF_I',
  httpclientcontent:'CPrYDnP9xBUt3-4vg-HaC-VeF5IwqGeZW_P4oN72xl4',
  httpclientstatus:'v91g50_69wcl2xo-GLYntRsU_omDp_O7G3G5Rz94tgE',
  httpclientiserror:'dyOAo0b4PRaqNf0oYQwub7quvpvwgDHGjJeKrFsD3UA',
  httpclientgeterrorstring:'czze2oMUGvkAWMECmLINrU0cAgXv40Dy0ADUmuB1LeA',
  httpclientxpathcount:'I89G5Zva0VkMNoV0AMf9iO3L5flI_KB9zO56C-zATUM',
  httpclientxpathexists:'oVGUd-we3QZSTXxA8fINmXpPwUK-F7nc1XZ_Q-CrW0c',
  httpclientxpathtext:'oBgozw67PTBHODKysoTZS6xhSW_2pu8prNk449Hbg88',
  httpclientxpathtextlist:'Ws8KIIN_GopSoSTe6rA-b3orPQRiXFd-Dp29xWT88Dw',
  httpclientxpathxml:'3BYxd9BGLREZjNR7VYHN_Wox4sYLSe5WRCG4alyoWHU',
  httpclientxpathxmllist:'q3Bl5cfGAmVl1fk91CGG4YSMlUxH_q9Dp0QDwA2MwHI',
  httpclientfailonerror:'FZjM2TQASJkkgJiOgiatXv21czT8JPYyEkOyttgHG_M',
  url:'bFnb3ij39BiivpAg_lYw-pua04h4v-LAQU8_F4LQZuo',
  html:'6seS6Ee9WupSdjzMcz149SAj-v14R6ph94s23Ia9XS0',
  tabinfo:'yN0cIlYLY-1EtHRTFlpGdv2ZIVVuyYYa8psgQA4rfWE',
  navigateback:'uzD2Za1WEI-iqkCNn6psiCS2FCjbW3OG0jBxA8AMbNY',
  resize:'u6ur3FStp59QnAz5ngTMU7NUgXmLPXB2QwdgbaOi5ic',
  selecttab:'MYsgr0_8IcgDSCLoVKvAQKB110XvVdGyEUdSYT3qlqM',
  closetab:'8QvjE7ste7nAdjINFO6ZpSNDpx3Fw8lY7nZkILEBz5g',
  screen:'5p6wh5a9Q4Z-XoM9bolTCub_5XwFY6V2czT5kFGEskI',
  getcurrentbrowserversion:'VZNnxve9mJn9AOMY76BBX_QN6Ku6Bvi3IRH2oMtsi2Q',
  getbrowserversionlist:'A-XcPtx4tkVr_OZZj21JGRFHgrtwA75V0YmFJSQ9QgE',
  getstatus:'gzfBcRloNn1GsM5LvP4XtXI7v_NHNUjm4NJx1P40ZyY',
  isloaded:'1glZgCqpnBuRo8rzA9vamPQ5lvL37T_gYejGS2cW7_E',
  waitload:'e8MNkmaYv4wlsRxWYTlJtyQlmtKNqMXTKpryebcJJjg',
  waiturl:'Ifh2Q5OWP9nv8OEbdjnipBkyy_CAOcU2vgil4tGZQDA',
  waitcontent:'sj_eUpBkqHeed4h_p7TrXmSCDNcdjRD_XYfn4oISoy8',
  waitcss:'sNS4oDHJy60QUTV2emNom44IHe2-J0_xd5rI_XrWpsY',
  waitfullload:'PLPt4CfphXicZ__lFzklx_k1AfxKmE4wGv1lvVRCWq4',
  getrulestats:'0s0b3PJn8neLiLf424MSiQAnGE4FyjvyeW1wxsLqQR4',
  mousesettings:'gLAu1IAhKwjwxCTriz4B5nA1u8fCVtzBVd9MGv-kK4s',
  click:'gp4EACDFXvc_vCkSPUnegtpmUP9fKUO2e27wUnp9KwY',
  type:'ftJcyvSVw0S7svcB3W2wxwrBwL74TO1bwzKAuJXHQdk',
  renderscreen:'dVH0O3SCOTK2hhLqhASD1bFo2oe3T_1jYJ5a00C2HF0',
  touch:'LHjaUpD_Qg00ysqk8JgmI4ap3_RwKrhrYh7yhNodGXc',
  restrictdownloads:'khIOmv-3f8llZalJm16Jb3s3x4rrDPHfY6Uckph_FoU',
  restrictpopups:'uxezis0qr0X-WLK-PxXwkxm-xwviYsVaJPVOF374VAc',
  scroll:'_QZOmOJ4WwvHMBxoEwQM9UOYs7HbsuYYOtJ7TIqGv5k',
  drop:'KbbZF7YvVx_--ePWs-x_VYlNWfLirJfHqiAU15s42fs'
};

// Match the keys passed by the toolbox select handler to their Dat controls.
// Remaining names differ only by case and underscores (cursor_x -> CursorX).
const aliases={
  variable:'Save',variable2:'Save2',variable3:'Save3',fail:'Check',waiter:'Wait',
  variableExecutionCount:'SaveExecutionCount',variableIsActive:'SaveIsActive',
  variableAllIds:'SaveAllIds',variableActiveIds:'SaveActiveIds',variableCaptureStats:'SaveCaptureStats'
};
const local={
  notification:{enable:'AllowNotifications'},
  url:{variable:'SaveUrl'},tabinfo:{index:'CurrentIndex',urls:'UrlList',total:'TotalTabs'},
  resize:{width:'ResizeX',height:'ResizeY'},click:{x:'ClickX',y:'ClickY'},
  type:{text:'TypeData',interval:'TypeInterval'},httpclientfailonerror:{value:'SetFailed'}
};
const normalize=s=>s.replaceAll('_','').toLowerCase();
const maskActions=['cachemaskallow','cachemaskdeny','requestmaskallow','requestmaskdeny'];
const literal=(id,data,choices)=>({id,type:'constr',data,class:'string',classes:['string'],
  literalChoices:choices,required:true});
const assetMasks=['*.png','*.jpg','*.jpeg','*.webp','*.woff','*.woff2','*.css'];
function controls(action,html) {
  const fields=new Map();
  if (maskActions.includes(action)) {
    // The basic Studio variant stores one Value mask. No advanced filter,
    // destination folder or free-form replacement expression is accepted.
    const save=/\bdefault_variable\s*:\s*["'](REPLACEMENT_ID_\w+)["']/.exec(html)?.[1];
    if (!save || !/\bid\s*:\s*["']Value["']/.test(html)) return;
    fields.set('value',literal('Value','*.png',assetMasks));
    if (action.startsWith('cache')) fields.set('limit',{id:'limit',type:'constr',class:'int',
      classes:['int'],data:'1',literalChoices:[1,2,3,5,10,20,50,100],required:true});
    fields.set('save',{id:'Save',type:'var',data:save,required:true});
    return fields;
  }
  if (action==='httpclientsetheader') {
    fields.set('name',literal('Name','Accept',['Accept']));
    fields.set('value',literal('Value','application/json',['application/json','text/plain','text/html','text/csv','application/xml']));
    return fields;
  }
  if (action==='notification') {
    fields.set('allownotifications',literal('AllowNotifications','false',['true','false']));
    return fields;
  }
  const pattern=/\$\(['"]#(input_constructor|variable_constructor|checkbox)['"]\)\.html\(\)\)\(\s*\{([\s\S]*?)\}\s*\)\s*%>/g;
  for (const [,kind,body] of html.matchAll(pattern)) {
    const id=/\bid\s*:\s*["']([A-Za-z]\w*)["']/.exec(body)?.[1];
    if (!id || fields.has(normalize(id))) return;
    let field;
    if (kind==='variable_constructor') {
      const data=/\bdefault_variable\s*:\s*["']([A-Z_][A-Z_0-9]*)["']/.exec(body)?.[1];
      if (!data) return;
      field={id,type:'var',data,required:true};
    } else if (kind==='checkbox') {
      field={id,type:'check',data:/\bchecked\s*:\s*true\b/.test(body)};
    } else {
      const mode=/\bdefault_selector\s*:\s*["'](string|int|expression)["']/.exec(body)?.[1];
      if (!mode) return;
      const number=/\bvalue_number\s*:\s*(-?\d+)\b/.exec(body)?.[1];
      const text=/\bvalue_string\s*:\s*["']([\w.-]*)["']/.exec(body)?.[1];
      // Studio constructs these forms with model {x:0, y:0, index:0}.
      let data=mode==='int' ? number ?? '0' : text ?? '';
      if (mode==='expression' && !/^\d+(?:\.\d+)?$/.test(data)) return;
      if (['getstatus','isloaded','waitload'].includes(action)) data='*';
      field={id,type:'constr',class:mode,data};
      if (mode!=='string' || (id!=='id' && !data)) field.required=true;
    }
    fields.set(normalize(id),field);
  }
  return fields;
}

function render(action,source,fields) {
  // Default Studio options produce no custom timeout and no move overrides.
  let code=source.replace(/<%= timeout_(?:waiter|general)\(\) %>\n/g,'')
    .replace('<%= move_settings %>','{}');
  if (action==='getrulestats') {
    // All five output variable names are required by this form.
    code=code.replace(/^<% if\(typeof variableCaptureStats .+%>\n/m,'').replace(/\n<% } %>$/,'');
  }
  if (action==='scroll') {
    code=code.replace('<% if(native_emulation){ %>','_if_else({{Check}},function(){')
      .replace('<% }else{ %>','},function(){').replace('<% } %>','})!');
  }
  if (['getstatus','isloaded','waitload',...maskActions].includes(action)) {
    // BAS auto-upgrades its previous Value/Wait field into one URL mask.
    // Avoid encoding the filter list as an untyped JS expression.
    const mask=action==='waitload' ? 'Wait' : 'Value';
    code=code.replace('<%= urlFilters %>','{or:false,data:[{match:true,type:"Mask",value:({{'+mask+'}})}]}');
  }
  code=code.replace(/<%=\s*(\w+)\s*%>/g,(placeholder,key)=>{
    const name=local[action]?.[key] || aliases[key] || key;
    const field=fields.get(normalize(name));
    return field ? '{{'+field.id+'}}' : placeholder;
  });
  const ids=new Set([...code.matchAll(/\{\{(\w+)\}\}/g)].map(m=>m[1]));
  if (/<%|%>/.test(code) || ids.size!==fields.size || [...fields.values()].some(f=>!ids.has(f.id))) return;
  return ['cachemaskallow','cachemaskdeny'].includes(action)?code+'\n'+rememberCacheRule:code;
}

export async function coreForms(root) {
  const file=join(root,'html','toolbox','index_prepared.html');
  let html;
  try {
    const stat=await lstat(file);
    if (!stat.isFile() || stat.size>16*1024*1024) return [];
    html=await readFile(file,'utf8');
  } catch (error) {
    if (error.code==='ENOENT') return [];
    throw error;
  }
  const templates=new Map();
  for (const [,key,body] of html.matchAll(/<script\s+type="text\/template"\s+id="(\w+)"\s*>([\s\S]*?)<\/script>/gi)) {
    if (!Object.hasOwn(approved,key.replace(/_code$/,''))) continue;
    templates.set(key,templates.has(key) ? null : body.trim());
  }
  const forms=[];
  for (const [action,digest] of Object.entries(approved)) {
    const source=templates.get(action+'_code')?.split('\n').map(line=>line.trim()).join('\n');
    const template=templates.get(action);
    if (!source || !template || createHash('sha256').update(source).digest('base64url')!==digest) continue;
    if (Object.hasOwn(ruleDigests,action)) {
      forms.push(ruleForm(action));
      continue;
    }
    const fields=controls(action,template);
    if (!fields) continue;
    const code=render(action,source,fields);
    if (code) forms.push({action,module:'BAS',fields:[...fields.values()],code});
  }
  return forms;
}
