// Parameterless project functions with plain, typed native bodies. No
// function text, lookup path or additional code is supplied by the worker.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {compileWorkerBlock,typedControls} from './worker-forms.mjs';
import {taskForms} from './worker-tasks.mjs';

const hash=s=>createHash('sha256').update(s).digest('base64url');
const normalize=s=>s.trim().split('\n').map(l=>l.trim()).join('\n');
const approved={
  executefunction:'QnrdOiYlqflH4IqW1H3rDO7Uxe6sTZrkhCNM45sqNLM',
  executefunction_code:'RbEYEI2RbyUDENVtZQXhqo2YyfrXfgiaecARYXDHU3g',
  return:'uWFacTpwitXedPBRDHWbFChGdxpjNosA9X9cCmH0xIM',
  return_code:'MKwGkBKbQdddOIveIBP5_i_VnTv85XyIGmTqS9_X7S4'
};
async function read(path,size) {
  const stat=await lstat(path);
  if (!stat.isFile() || stat.size>size) throw Error('Unsupported BAS template');
  return (await readFile(path,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
}
async function matchCore(root) {
  const html=await read(join(root,'html','toolbox','index_prepared.html'),16*1024*1024);
  const seen=new Set(),parallel=[];
  for (const [,name,body] of html.matchAll(/<script\s+type="text\/template"\s+id="(\w+)"\s*>([\s\S]*?)<\/script>/gi)) {
    if(/^executefunctioninseveralthreads(?:_code)?$/.test(name)) parallel.push(normalize(body));
    if (!Object.hasOwn(approved,name)) continue;
    if (seen.has(name) || hash(normalize(body))!==approved[name]) return false;
    seen.add(name);
  }
  const begin=html.indexOf('State == "executefunction"');
  const end=html.indexOf('}else if(State == "executefunctioninseveralthreads")',begin);
  if(seen.size!==4 || begin<0 || end<=begin ||
    hash(normalize(html.slice(begin,end)))!=='hbTT-QWy6Jr79pK4y5OGh0vwrIovDrC4rnkomoBkrzk') return false;
  return {parallel:parallel.length===2 && hash(parallel.join('\n'))==='RqI4FDovMCmcFwg3NuKIbAX9oXX_LxRn44OOLRkXufU'};
}

const input=(id,data,mode='string')=>({id,type:'constr',data,class:mode,classes:[mode],required:true});
const output=(id,data)=>({id,type:'var',data,required:true});
const resultControl=(data,mode)=>({...input('ReturnValue',data,mode),terminalValue:true});
const secret=/passw|passwd|secret|token|key$|cookie|credential|session|bearer|login|otp|password|auth|proxy|captcha|fingerprint|__|пароль|токен|секрет/i;
const reserved=/^(?:main|initialize|global|log|require|eval|function|constructor|prototype|native|scriptworker|arguments|object|array|date|number|string|regexp|math|json|error|boolean|return|var|void|if|else|try|catch|this|new|throw|for|in|of|switch|case|break|continue|null|true|false|while|do|with|delete|typeof|instanceof|finally|default|class|let|const|super|import|export|yield|async|await|extends|debugger|enum|package|static|interface|implements|private|public|protected|goto|int|synchronized|abstract|volatile|long|float|byte|short|char|double|final|throws|transient|NaN|Infinity|undefined)$/i;
function plain(v) {
  return Number.isSafeInteger(v) || (typeof v==='string' && v.length>0 && v.length<=256 &&
    /^[\w\u0400-\u04ff .,;:-]+$/.test(v) && !secret.test(v));
}
function safeBody(row,terminal) {
  if (!row.dat || row.container || row.dat.role || row.dat.p || row.dat.f?.length ||
      !Array.isArray(row.dat.d) || row.dat.d.length>4 || Object.keys(row.metadata).some(k=>k!=='n') ||
      ['uw','ut','uto','ue','usp','um'].some(k=>row.dat[k]==='1')) return;
  if (terminal) {
    if (row.action!=='return' || row.dat.d.length!==1) return;
    const field=row.dat.d[0];
    if (field.id!=='ReturnValue' || field.type!=='constr' || !['int','string'].includes(field.class)) return;
    const def=resultControl(field.data,field.class);
    const {f,js}=typedControls('return',[def],{},row.dat);
    if (!plain(f.ReturnValue) || row.code!=='_function_return('+js.ReturnValue+')') return;
    return {action:'return',module:'BAS',sourceId:row.id,updateOnly:true,
      fields:[def],code:'_function_return({{ReturnValue}})'};
  }
  if(row.action==='sleep') {
    const b=compileWorkerBlock('sleep',{},row.dat);
    return b.code===row.code && !b.op.f.sleeprandom && Number.isInteger(b.op.f.sleepfromto) &&
      b.op.f.sleepfromto>=1 && b.op.f.sleepfromto<=5000;
  }
  if (!['setvariable','log'].includes(row.action)) return;
  const block=compileWorkerBlock(row.action,{},row.dat);
  if (row.code!==block.code || !Object.values(block.op.f).every(plain)) return;
  return true;
}
function verify(script,group) {
  const first=group[0],name=first.functionName;
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(name) || reserved.test(name) || secret.test(name) ||
      /^VAR_|^BrowserAutomationStudio/i.test(name) || group.length>32) return;
  // Accept one ordinary function wrapper with an exact statement list. Any
  // extra interleaved source, nested blocks or second declaration disqualify it.
  const header=new RegExp('^section_start\\(\\s*("(?:\\\\.|[^"\\\\\\r\\n])*")\\s*,\\s*'+first.functionId+
    '\\s*\\)!\\s*function\\s+'+name+'\\s*\\(\\s*\\)\\s*\\{\\s*section_insert\\(\\s*\\)\\s*$');
  const intro=script.slice(0,first.at).trimEnd();
  const marker=intro.lastIndexOf('section_start(');
  const match=marker<0?null:header.exec(intro.slice(marker));
  if(!match) return;
  const title=JSON.parse(match[1]);
  if(title && title!==name && JSON.parse(title)?.n!==name) return;
  if (
      (script.match(new RegExp('\\bfunction\\s+'+name+'\\s*\\(','g'))||[]).length!==1 ||
      new RegExp('\\b'+name+'\\s*=(?!=)').test(script)) return;
  let end=first.at,ret;
  for (const [i,row] of group.entries()) {
    if (row.functionId!==first.functionId || row.parentId!==first.functionId ||
        script.slice(end,row.at).trim() || !/^\s*section_start\(/.test(script.slice(row.at,row.headerEnd))) return;
    ret=safeBody(row,i===group.length-1);
    if (!ret) return;
    end=row.end;
  }
  const tail=/^\s*\}\s*section_end\(\)![ \t]*(?:\r?\n|$)/.exec(script.slice(end));
  if(!tail) return;
  return {name,ret,start:marker,end:end+tail[0].length};
}
function verified(text,rows) {
  const groups=new Map();
  for (const row of rows) if (row.functionId) {
    if (!groups.has(row.functionId)) groups.set(row.functionId,[]);
    groups.get(row.functionId).push(row);
  }
  if (!groups.size || groups.size>128) return [];
  const script=/<Script\s*>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/Script\s*>/.exec(text)?.[1];
  if (!script) return [];
  const list=[];
  for (const group of groups.values()) {
    try {
      const match=verify(script,group);
      if (match) list.push(match);
    } catch { /* Invalid native controls never become callable targets. */ }
  }
  return list;
}

export function validateFunction(form,f,dat) {
  const name=form.fields.find(x=>x.functionName);
  if (name) {
    const control=dat.d.find(d=>d.id==='FunctionName');
    if (!name.choices.some(c=>c.value===f.FunctionName)) throw Error('Выберите функцию из списка проекта.');
    control.type='text';
  }
  if (form.fields.some(x=>x.terminalValue) && !plain(f.ReturnValue)) throw Error('Нужен целочисленный или текстовый результат.');
}

// Studio emits a literal identifier for a parameterless call. Only accept
// two whole statements whose target and output agree with both Dat and the
// project-specific form. Compilation always uses the checked form itself.
export function matchesNativeFunction(form,dat,code) {
  if (form?.action!=='executefunction' || dat?.s!=='executefunction' || dat.d?.length!==2) return false;
  const target=form.fields.find(f=>f.id==='FunctionName' && f.functionName);
  const output=form.fields.find(f=>f.id==='Save' && f.type==='var');
  if (!target || !output || !target.choices.some(c=>c.value===target.data)) return false;
  const name=dat.d.find(d=>d.id==='FunctionName' && d.type==='text');
  const save=dat.d.find(d=>d.id==='Save' && d.type==='var');
  const match=/^\s*_call_function\(\s*([a-zA-Z]\w{0,62})\s*,\s*\{\s*\}\s*\)!\s*;?\s*VAR_([A-Z_][A-Z_0-9]{0,127})\s*=\s*_result_function\(\s*\)\s*;?\s*$/.exec(code);
  return !!match && match[1]===target.data && match[1]===name?.data &&
    match[2]===output.data && match[2]===save?.data;
}

export async function functionForms(root,text,rows) {
  const targets=verified(text,rows);
  const core=targets.length && await matchCore(root).catch(()=>false);
  if (!core) return [];
  const choices=targets.map(t=>({value:t.name,label:t.name}));
  const name={id:'FunctionName',type:'select',functionName:true,required:true,choices,data:targets[0].name};
  const select='(function(v){'+targets.map(t=>'if(v==="'+t.name+'")return '+t.name+';').join('')+
    'throw Error("Unknown local function");})({{FunctionName}})';
  const sync={action:'executefunction',module:'BAS',trustedCall:true,fields:[name,output('Save','FUNCTION_RESULT')],
    code:'_call_function('+select+',{})!\n{{Save}} = _result_function()'};
  const tasks=await taskForms(root,text,rows,targets,name,select,core.parallel);
  return [sync,...tasks,...targets.map(t=>t.ret)];
}

// Plain native sections for the isolated demo only. Insert immediately
// after Initialize, before the first top-level action.
export function demoFunctions(tasks=false) {
  function sample(id,block) {
    return ['  section_start("", '+id+')!',
      '  /*Dat:'+Buffer.from(JSON.stringify(block.dat),'utf8').toString('base64')+'*/',
      '  '+block.code,'  section_end()!'];
  }
  return ['BasDemoOne','BasDemoTwo',...(tasks?['BasDemoSlow']:[])].map((name,i)=>{
    const value=String((i+1)*11);
    const {dat,js}=typedControls('return',[resultControl(value,'int')]);
    return ['section_start("'+name+'", '+(201+i)+')!','function '+name+'()','{','section_insert()',
      ...(tasks?sample(221+i,compileWorkerBlock('log',{LogText:'Entered '+name})):[]),
      ...(i===2?sample(230,compileWorkerBlock('sleep',{sleepfromto:4500})):[]),
      '  section_start("", '+(211+i)+')!',
      '  /*Dat:'+Buffer.from(JSON.stringify(dat),'utf8').toString('base64')+'*/',
      '  _function_return('+js.ReturnValue+')',
      '  section_end()!','}','section_end()!'].join('\n');
  }).join('\n');
}
