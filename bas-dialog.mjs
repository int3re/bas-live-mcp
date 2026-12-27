import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {connect,runtime} from './connection.mjs';
import {recordSession} from './record-session.mjs';

const script=fileURLToPath(new URL('./bas-dialog.ps1',import.meta.url));
const prompts=[
  'Структура базы данных изменилась. Для применения новой конфигурации требуется перезапуск.',
  'The database structure has changed. A restart is required to apply the new configuration.'
];
const buttons=[['Перезапустить','Продолжить без перезапуска'],['Restart','Continue without restart']];
// Only indices of these fixed terms leave the Windows reader.
const terms=[...prompts,...buttons.flat()].map(s=>s.replace(/[&\s\u200B\u00AD]/g,'').toLowerCase());
const unavailable={state:'unavailable'};
const checkAgain='Дождитесь решения пользователя и снова вызовите bas_status. Сверьте проект и revision.';
export const dialogChoices=['restart','continue_without_restart'];
export const dialogIdPattern=/^[a-f0-9]{64}$/;

export function describeDialog(result) {
  if (result?.state==='resource_input' && Number.isSafeInteger(result.pid) && result.pid>0) {
    return {state:'resource_input',basPid:result.pid,blocked:true,dialogCheck:'blocked',busy:true,running:false,canEditNative:false,
      dialog:{kind:'resource_input',pid:result.pid,message:'BAS ожидает настройки ресурсов проекта',
        buttons:['OK','Cancel'],requiresUserChoice:true,resourceId:result.resourceId},
      next:'wait_for_resource_confirmation',reconnectState:'waiting_for_resources'};
  }
  if (result?.state!=='candidate' || !Number.isSafeInteger(result.pid) || result.pid<1 || !Array.isArray(result.hits)) {
    const state=['clear','ambiguous'].includes(result?.state)?result.state:'unavailable';
    const gate={blocked:state==='clear'?false:null,dialog:null,dialogCheck:state};
    if (state==='clear' && Number.isSafeInteger(result.pid) && result.pid>0) gate.basPid=result.pid;
    return gate;
  }
  const found=new Set(result.hits);
  const language=found.has(0)?0:found.has(1)?1:-1;
  const pair=found.has(2) && found.has(3)?0:found.has(4) && found.has(5)?1:-1;
  const db=language>=0;
  if (!db && pair<0 && !result.modal) return {blocked:false,dialog:null,dialogCheck:'clear'};
  const dialog={
    kind:db?'database_structure_changed':pair>=0?'restart_prompt':'native_modal',
    pid:result.pid,
    message:db?prompts[language]:pair>=0?'BAS предложил перезапуск. Причина не подтверждена.':
      'В BAS открыто модальное окно. Текст не распознан.',
    buttons:pair>=0?buttons[pair]:[],
    requiresUserChoice:true
  };
  if (db) dialog.restartRequiredToApply=true;
  if (db && pair<0) dialog.expectedButtons=buttons[language];
  if (db && pair===language && dialogIdPattern.test(result.dialogId)) {
    dialog.dialogId=result.dialogId;
    dialog.choices=dialogChoices;
    dialog.requiresUserChoice=false;
  }
  return {blocked:true,busy:true,canEditNative:false,dialogCheck:'blocked',dialog,
    next:(db?'Перезапуск применит новую конфигурацию базы. При продолжении без перезапуска она пока не применится. ':'')+
      (dialog.dialogId?'Для выбора вызовите bas_dialog_action с dialogId, choice и полным путём project. Не повторяйте запуск.':
        'Не повторяйте запуск и не закрывайте окно автоматически. '+checkAgain)};
}

// One hidden helper per MCP process. Serialize requests, never cache
// a modal state after the user has closed the dialog. A stuck provider is bounded.
let reader,queue=Promise.resolve();
export function stopDialogReader() {
  const current=reader;
  reader=undefined;
  current?.close();
}

function startReader(exe) {
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=spawn(shell,['-NoLogo','-NoProfile','-NonInteractive','-File',script],{
    shell:false,windowsHide:true,stdio:['pipe','pipe','ignore'],env:{...process.env,BAS_DIALOG_EXE:exe}
  });
  let pending,timer,idle,buffer='',closed=false;
  function close() {
    if (closed) return;
    closed=true;
    clearTimeout(idle);
    clearTimeout(timer);
    pending?.(unavailable);
    pending=undefined;
    if (reader?.close===close) reader=undefined;
    child.stdin.destroy();
    child.stdout.destroy();
    if (child.exitCode===null) child.kill();
  }
  child.once('error',close);
  child.once('exit',close);
  child.stdin.once('error',close);
  child.stdout.once('error',close);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    buffer+=chunk;
    if (buffer.length>2048 || !pending) return close();
    if (!buffer.includes('\n')) return;
    let value;
    try { value=JSON.parse(buffer); } catch { return close(); }
    buffer='';
    clearTimeout(timer);
    pending(value);
    pending=undefined;
    idle=setTimeout(close,30000);
    idle.unref();
    child.unref();
    child.stdout.unref?.();
    child.stdin.unref?.();
  });
  return {exe,close,check(pid,port,action) {
    if (closed) return unavailable;
    clearTimeout(idle);
    child.ref();
    child.stdout.ref?.();
    child.stdin.ref?.();
    return new Promise(resolve=>{
      pending=resolve;
      timer=setTimeout(close,3000);
      child.stdin.write(JSON.stringify({pid,port,terms,...action})+'\n');
    });
  }};
}

async function queryDialog(dir,pid,action) {
  if (process.platform!=='win32') return unavailable;
  const exe=join(dir,'BrowserAutomationStudio.exe');
  const session=await recordSession(dir);
  const port=Number(await readFile(join(session?.cwd||dir,'remote_debugging_port.txt'),'utf8').catch(()=>0));
  const check=async()=>{
    if (reader?.exe!==exe) {
      stopDialogReader();
      reader=startReader(exe);
    }
    return reader.check(pid,Number.isInteger(port)&&port>=1024&&port<=65535?port:0,action);
  };
  queue=queue.then(check,check).catch(()=>{stopDialogReader();return unavailable;});
  return queue;
}

export async function probeDialog(dir,pid=0) {
  return describeDialog(await queryDialog(dir,pid));
}

export async function confirmResourceInput(dir,dialog) {
  const session=await recordSession(dir);
  if (!session || session.pid!==dialog?.pid || !dialogIdPattern.test(dialog.resourceId)) return 'not_started';
  const reply=await queryDialog(dir,session.pid,{confirmResources:true,resourceId:dialog.resourceId});
  if (reply.state==='invoked') return 'invoked';
  return ['unavailable','result_unknown'].includes(reply.state)?'result_unknown':'not_started';
}

export async function invokeDialog(dir,{dialogId,choice}) {
  if (!dialogIdPattern.test(dialogId) || !dialogChoices.includes(choice)) throw Error('Неверные параметры окна BAS.');
  // Resolve the installation again, including ambiguity checks. Never retry
  // a write after losing the helper's response.
  const result=await queryDialog(dir,0,{dialogId,choice});
  if (result.state==='invoked' && result.dialogId===dialogId) return 'invoked';
  if (['unavailable','result_unknown'].includes(result.state)) return 'result_unknown';
  return 'not_started';
}

export async function editorGate({dir,pid,probe=probeDialog}={}) {
  dir??=await runtime();
  const gate={runtime:basename(dir),...await probe(dir,pid)};
  if (gate.dialog?.pid && probe===probeDialog) {
    const session=await recordSession(dir);
    if (session?.pid===gate.dialog.pid) {
      gate.project=session.source;
      gate.expectedProject=session.source;
      gate.workingProject=session.working;
    }
  }
  return gate;
}

export function blockedStatus(gate,{connected=false}={}) {
  return {...gate,connected:gate.state==='resource_input'?false:connected,editorReady:false};
}

// Check before touching the editor socket. A native prompt can appear before
// the port file exists or while the scenario page is still an empty shell.
export async function recordConnection({attach=connect,...options}={}) {
  const gate=await editorGate(options);
  if (gate.blocked) return {gate};
  try { return {gate,client:await attach()}; }
  catch (error) {
    const after=await editorGate(options);
    if (after.blocked || after.dialogCheck==='ambiguous') return {gate:after};
    throw error;
  }
}

export function promptResponse(gate,name,{connected=false,attempted=false}={}) {
  const status=blockedStatus(gate,{connected});
  const read=name==='bas_status' || name==='bas_wait';
  const data=read?(name==='bas_wait'?{...status,changed:null}:status):
    {...status,operation:name,operationState:attempted?'result_unknown':'not_started'};
  return {...(!read?{isError:true}:{}),content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data};
}
