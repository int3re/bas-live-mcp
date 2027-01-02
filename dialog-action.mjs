import {win32} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {connect,discoverEditor,runtime} from './connection.mjs';
import {editorGate,invokeDialog} from './bas-dialog.mjs';
import {current,selectProject,withLaunchLock} from './open.mjs';
import {bindRecord,recordSession} from './record-session.mjs';

const same=(a,b)=>win32.normalize(a).toLowerCase()===win32.normalize(b).toLowerCase();
const checkStatus='Не повторяйте нажатие. Проверьте bas_status, проект и revision.';
const unavailable={connected:false,editorReady:false,canEditNative:false};
let lastProject,pending;

// A startup prompt can precede both the port file and the first status reply.
export function rememberProject(status) {
  const pid=status.dialog?.pid ?? status.basPid;
  const path=status.expectedProject || status.project;
  if (pid && path && win32.isAbsolute(path)) lastProject={pid,path};
  if (pid && status.dialog && lastProject?.pid===pid) return {...status,expectedProject:lastProject.path};
  return status;
}

export function reconnecting() {
  return pending;
}

// BAS owns the restart. Only poll the local record editor. Never spawn a second
// instance, rerun a script or replay a write when the socket disappears.
export async function reconnect({dir,project,dialog,choice,previous,previousSession},
  {read=current,attach=connect,sleep=delay,now=Date.now,timeout=40000}={}) {
  const until=now()+timeout;
  while (now()<until) {
    await sleep(400);
    let status,identity;
    try {
      status=await read({dir,previousSession,attach:async()=>{
        const c=await attach({dir,previousSession});
        identity=c.identity;
        return c;
      }});
    } catch { continue; } // Port, socket and page may disappear independently.
    if (!status) continue;
    if (status.blocked) {
      if (status.dialog.dialogId===dialog.dialogId) continue;
      return {...status,...unavailable,reconnectState:'blocked'};
    }
    if (status.dialogCheck!=='clear' || !status.basPid || !status.editorReady ||
        !status.project || !status.revision) continue;
    if (choice==='restart') {
      // The old editor may still answer for several seconds after Invoke().
      if (previous && previous===identity) continue;
      if (!previous && status.basPid===dialog.pid) continue;
    } else if (status.basPid!==dialog.pid) {
      return {...unavailable,reconnectState:'process_changed',next:checkStatus};
    }
    if (!same(project,status.project)) {
      return {...unavailable,reconnectState:'project_mismatch',next:'Открыт другой проект. '+checkStatus};
    }
    if (previousSession && previousSession.pid!==status.basPid) {
      if (!status.workingProject || !same(previousSession.working,status.workingProject)) continue;
      await bindRecord(dir,previousSession,status.basPid);
    }
    return {...status,connected:true,reconnectState:'ready',next:'Перечитайте bas_read перед правками. Используйте актуальную revision.'};
  }
  return {...unavailable,reconnectState:'timeout',next:checkStatus};
}

export async function answerDialog(input,{dir,probe,select=selectProject,discover=discoverEditor,
  invoke=invokeDialog,wait=reconnect,lock=withLaunchLock,onRestart=()=>{}}={}) {
  dir??=await runtime();
  return lock(async()=>{
    const gate=rememberProject(await editorGate({dir,probe}));
    const {dialog}=gate;
    if (!dialog?.dialogId || dialog.dialogId!==input.dialogId || !dialog.choices.includes(input.choice))
      throw Error('Окно BAS изменилось или кнопка недоступна. Нажатие не отправлено. Проверьте bas_status.');
    if (!input.project) throw Error('Укажите полный путь к XML проекта.');
    const project=await select(dir,input.project);
    if (gate.expectedProject && !same(project,gate.expectedProject))
      throw Error('Указан другой проект. Нажатие не отправлено. Сверьте expectedProject.');
    const {choice,dialogId}=input;
    const binding=choice==='restart'?await recordSession(dir):null;
    const previousSession=binding?.pid===dialog.pid && same(binding.source,project)?binding:undefined;
    const previous=choice==='restart' ? (await discover(dir).catch(()=>null))?.identity : undefined;
    const details={expectedProject:project,choice,dialogId};
    pending={...unavailable,...details,reconnectState:'waiting',busy:true,blocked:null,
      next:'MCP ожидает редактор BAS. Не повторяйте команду.'};
    try {
      const operationState=await invoke(dir,{choice,dialogId});
      if (operationState==='not_started') throw Error('Окно BAS изменилось. Нажатие не отправлено. Проверьте bas_status.');
      if (choice==='restart') onRestart();
      const state=await wait({dir,project,dialog,choice,previous,previousSession});
      if (state.reconnectState==='ready') rememberProject(state);
      return {...details,operationState,...state};
    } finally { pending=undefined; }
  });
}
