// The generated BAS _on_start call is the dispatch boundary between the
// declarations and Main. Without it a child can repeat the entire project.
import {reviewedModules} from './worker-reviewed.mjs';

export const taskActions=['executefunctioninseveralthreads','asyncfunction_call','asyncfunction_stop'];

export function hasDispatcher(text,rows,targets) {
  const script=/<Script\s*>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/Script\s*>/.exec(text)?.[1];
  const main=rows.find(row=>!row.functionId && !row.parentId);
  if(!script || !main || !targets.length || (script.match(/\b_on_start\b/g)||[]).length!==1) return false;
  const init=/^\s*section\(\s*(?:\d+\s*(?:\/\*\d+\*\/\s*)?,\s*){3}0\s*,\s*function\s*\(\s*\)\s*\{\s*section_start\(\s*("(?:\\.|[^"\\\r\n])*")\s*,\s*0\s*\)!\s*section_end\(\)!/.exec(script);
  if(!init) return false;
  try {
    const title=JSON.parse(init[1]);
    if(title!=='' && title!=='Initialize' && JSON.parse(title)?.n!=='Initialize') return false;
  } catch {return false;}
  let pos=init[0].length;
  for(const t of targets) {
    if(t.start<pos || script.slice(pos,t.start).trim()) return false;
    pos=t.end;
  }
  return pos<=main.at && /^\s*_call\(\s*_on_start\s*,\s*null\s*\)!\s*$/.test(script.slice(pos,main.at));
}
const count=(id,data,choices)=>({id,type:'constr',class:'int',classes:['int'],data:String(data),required:true,literalChoices:choices});
const save=(id,data)=>({id,type:'var',data,required:true});
const fixed=(id,data)=>({id,type:'constr',class:'string',classes:['string'],data,required:true,literalChoices:[data]});

// The BAS task ID is allocated in the parent and cannot be supplied by a
// revision. Do not reuse a completed task or stop any unrelated thread.
function reserveTask(limit,desired,close,idle) {
  var t=Number(thread_number()),p=Number(_get_application_process_id());
  if(!(t>0 && t<=10000 && Math.floor(t)===t && p>0) || [2,4,8].indexOf(limit)<0 ||
     desired !== 0 || close !== "true" || idle !== "wait") throw Error("Invalid task options");
  var s=GLOBAL._basOwnedTasks;
  if(!s) s=GLOBAL._basOwnedTasks={t:t,p:p,serial:0,ids:{}};
  if(s.t !== t || s.p !== p || s.serial>=1024) throw Error("Invalid task owner or limit");
  for(var i=0;i<32;i++) {
    var id=1000000000+t*65536+Math.floor(Math.random()*65536);
    if(s.ids[id]) continue;
    var state=_thread_get_status(id);
    if(state && (state.is_running || state.was_running_at_least_once)) continue;
    s.serial++;
    s.ids[id]="reserved";
    s.current=id;
    return id;
  }
  throw Error("Unable to allocate an independent task");
}
function taskList(previous,id) {
  if(typeof previous==="undefined") return [id];
  if(!Array.isArray(previous) || previous.length>=1024) throw Error("Expected a task list");
  return previous.concat([id]);
}
function stopOwned(id) {
  var s=GLOBAL._basOwnedTasks;
  if(!s || s.t !== Number(thread_number()) || s.p !== Number(_get_application_process_id()) ||
     typeof id !== "number" || s.ids[id] !== "started") throw Error("Expected this worker's active task ID");
  var state=_thread_get_status(id);
  if(!state || !state.is_running) throw Error("Task already finished");
  _thread_stop(id);
  s.ids[id]="stopped";
}
function bounded(v) {
  if(v !== 1 && v !== 2 && v !== 3 && v !== 4) throw Error("Invalid section limit");
  return v;
}

export async function taskForms(root,text,rows,targets,name,select,parallel) {
  if(!hasDispatcher(text,rows,targets)) return [];
  const forms=[];
  const arg=id=>'('+bounded.toString()+')({{'+id+'}})';
  if(parallel) forms.push({action:'executefunctioninseveralthreads',module:'BAS',taskDispatch:true,
    fields:[name,count('ThreadNumber',2,[1,2,3,4]),count('SuccessNumber',2,[1,2,3,4]),count('FailNumber',1,[1,2,3,4])],
    code:'_call_section('+select+','+['ThreadNumber','SuccessNumber','FailNumber'].map(arg).join(',')+')!'});
  const meta=/<ModulesMetaJson>([\s\S]*?)<\/ModulesMetaJson>/.exec(text)?.[1];
  if(meta?.trim()) {
    try {
      const flags=JSON.parse(meta.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/,'$1').replaceAll('&quot;','"').replaceAll('&amp;','&'));
      if(flags?.FunctionAsyncCall===false) return forms;
    } catch {return forms;}
  }
  const verified=await reviewedModules(root,'FunctionAsyncCall');
  if(verified.length!==2) return forms;
  const base={module:'FunctionAsyncCall',taskDispatch:true};
  forms.push({...base,action:'asyncfunction_call',fields:[name,save('ResultThreadId','TASK_ID'),save('ThreadList','TASK_LIST'),
    count('DesiredThreadId',0,[0]),fixed('CloseThreadAfterFunctionEnds','true'),count('MaxThreads',4,[2,4,8]),fixed('OnIdle','wait')],
    code:[
      'var taskName=('+select+').name;',
      '{{ResultThreadId}}=('+reserveTask.toString()+')({{MaxThreads}},{{DesiredThreadId}},{{CloseThreadAfterFunctionEnds}},{{OnIdle}});',
      '{{ThreadList}}=('+taskList.toString()+')(typeof {{ThreadList}}==="undefined"?undefined:{{ThreadList}},{{ResultThreadId}});',
      '_thread_start({{ResultThreadId}},true,taskName,{},true,{{MaxThreads}},false)!',
      'GLOBAL._basOwnedTasks.ids[GLOBAL._basOwnedTasks.current]="started";'
    ].join('\n')});
  forms.push({...base,action:'asyncfunction_stop',fields:[
    {id:'ThreadId',type:'constr',class:'expression',classes:['expression'],data:'[[TASK_ID]]',required:true,
      label:'Только активная задача из asyncfunction_call этого потока.'}
  ],code:'('+stopOwned.toString()+')({{ThreadId}});'});
  return forms;
}

export function validateTask(form,f) {
  if(!form.taskDispatch) return;
  if(form.action==='asyncfunction_call' && f.ResultThreadId===f.ThreadList)
    throw Error('Для идентификатора и списка задач нужны разные переменные.');
  if(form.action==='asyncfunction_stop' && (!Array.isArray(f.ThreadId) || f.ThreadId.length!==2 || f.ThreadId[0]!=='ref'))
    throw Error('Укажите ссылку на переменную с ID своей задачи.');
}
