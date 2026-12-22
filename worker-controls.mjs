// BAS control containers with one level of synchronous native child actions.
// The outer loop/condition is compiled by BAS. Worker plans only carry data.
import {compileWorkerBlock,workerForms,typedControls} from './worker-forms.mjs';
import {jumpFields,jumpBlock,bodySchedule} from './worker-jumps.mjs';
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';

export const bodyActions=workerForms.map(f=>f.action).filter(id=>id!=='sleep');
export const loopExits={break:'_break("function")',continue:'_next("function")'};
export function bodyActionsFor(form) {
  return form.loopExits ? [...bodyActions,...Object.keys(loopExits),
    ...(form.loopJumps?Object.keys(jumpFields):[])] : bodyActions;
}
const expression=id=>({id,type:'constr',class:'expression',classes:['expression'],data:'',required:true});
const number=id=>({id,type:'constr',class:'int',classes:['int','expression'],data:'1',required:true});
const definitions={
  if:[expression('IfExpression')],
  while:[expression('WhileExpression')],
  for:[number('ForFrom'),number('ForTo')],
  foreach:[expression('ForArray')]
};

export async function syncForms(root) {
  const dir=join(root,'modules','ThreadSync');
  try {
    const hash=createHash('sha256');
    let source;
    for (const suffix of ['interface','select','code']) {
      const file=join(dir,'ThreadSync_Semaphore_'+suffix+'.js');
      const stat=await lstat(file);
      if (!stat.isFile() || stat.size>100000) return [];
      source=await readFile(file);
      hash.update(source);
    }
    if (hash.digest('base64url')!=='XfQKF7v537TdPOUFFHxqpgbS1wd-qkNeTHjWN8j46Xw') return [];
    const code=source.toString('utf8').replace(/^\uFEFF/,'').split('section_insert()')[0]
      .replace(/<%if\(logging\)\{%>.*?<%}%>/,'').replace(/<%= (\w+) %>/g,'{{$1}}');
    const integer=(id,data)=>({...number(id),classes:['int'],data:String(data)});
    return [{action:'ThreadSync_Semaphore',module:'ThreadSync',body:true,code,
      fields:[{id:'name',type:'constr',class:'string',classes:['string'],data:'MCP_QUEUE',required:true},
        integer('maxThreads',1),integer('interval',1000),integer('timeout',300)]}];
  } catch {return [];}
}

export function nativeControl(action,source) {
  if (action==='ignoreerrors') return {action,module:'BAS',fields:[],body:true,code:source.split('section_insert()')[0]};
  if (action==='loopelement') {
    const code=source.split('section_insert()')[0]
      .replace(/<%if\(queryxpath\)\{%>.*?<% } %>/,'')
      .replace(/<% if\(queryxpath\)\{ %>[\s\S]*?<% } %>/,'')
      .replace('<%=query%>','{{Selector}}').replace('<%= path %>','get_element_selector(_SELECTOR, true)')
      .replace('<%= querycss %>','{{Selector}}').replace('<%= querymatch %>','""');
    return {action,module:'BAS',fields:[{id:'Selector',type:'constr',class:'string',classes:['string'],data:'',required:true}],
      body:true,selectorId:'Selector',code};
  }
  if (!Object.hasOwn(definitions,action)) return;
  const slots={expression:action==='if'?'IfExpression':'WhileExpression',
    expression_from:'ForFrom',expression_to:'ForTo',for_array:'ForArray'};
  const [prefix,suffix]=source.split('section_insert()');
  if (suffix?.trim().split('\n')[0] !== '})!') return;
  const code=prefix.replace('<%= additional %>\n','').replace(/<%= (\w+) %>/g,(_,name)=>'{{'+slots[name]+'}}');
  return {action,module:'BAS',fields:definitions[action],code,body:true};
}
function ending(action) {
  if (action==='ignoreerrors') return '},null)!';
  return action==='loopelement'?'})!\nVAR_CYCLE_INDEX = 0;':'})!';
}

export function compileBody(form,head,dat,f,body) {
  if (!Array.isArray(body) || !body.length || body.length>32)
    throw Error('Для этого контейнера нужен массив body из 1–32 вложенных действий.');
  if (form.action==='foreach' && (!Array.isArray(f.ForArray) || f.ForArray[0]!=='ref'))
    throw Error('Для ForArray нужна переменная списка [[LIST]].');
  if (form.action==='ThreadSync_Semaphore' && (typeof f.name!=='string' || !/^[\w.-]{1,100}$/.test(f.name) ||
      f.maxThreads<1 || f.maxThreads>999999 || f.interval<100 || f.interval>999999 || f.timeout<0 || f.timeout>999999))
    throw Error('Проверьте имя семафора, число потоков, период и таймаут.');
  const allowed=bodyActionsFor(form);
  const blocks=body.map(item=>{
    if (!item || !allowed.includes(item.action) || Object.keys(item).some(k=>!['action','fields'].includes(k)))
      throw Error('Выберите вложенное действие из bodyActions. Передайте только action и fields.');
    if (Object.hasOwn(loopExits,item.action)) {
      const {dat,f}=typedControls(item.action,[],item.fields);
      return {code:loopExits[item.action],dat,op:{action:item.action,f}};
    }
    if (Object.hasOwn(jumpFields,item.action)) return jumpBlock(item.action,item.fields);
    return compileWorkerBlock(item.action,item.fields);
  });
  const children=blocks.map((_,i)=>i+1);
  const code=head+'section_insert()\n'+blocks.map((block,i)=>[
    'section_start("", '+children[i]+')!',
    '/*Dat:'+Buffer.from(JSON.stringify(block.dat),'utf8').toString('base64')+'*/',
    block.code,'section_end()!'
  ].join('\n')).join('\n')+'\n'+ending(form.action);
  return {dat,code,head,children,body,container:true,template:form.key,selector:form.selectorId,
    op:{action:'__template',key:form.key,f,body:bodySchedule(blocks)}};
}

export function liveBody(form,head) {
  // Break bounded live loops before a subsequent iteration if the body
  // failed. BAS's normal _break transfers control to the continuation.
  if (['if','ThreadSync_Semaphore','ignoreerrors'].includes(form.action)) return head+'__basMcpBody()\n'+ending(form.action);
  return head+'if(!__basMcpBody())_break();\n'+ending(form.action);
}
