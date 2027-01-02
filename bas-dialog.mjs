import {spawn} from 'node:child_process';
import {desktopCommand,desktopShell} from './background-desktop.mjs';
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

export const studioActions=['record','run','stop','confirm_resources','cancel_resources','dismiss_report'];

function controls(result,actions,id=result.controlId) {
  const valid=typeof id==='string' && dialogIdPattern.test(id);
  const name=result.projectName;
  return {studioConnected:true,availableActions:valid?actions:[],...(valid?{controlId:id}:{}),
    ...(typeof name==='string' && /^[^\\/:*?"<>|\x00-\x1f]{1,251}\.xml$/i.test(name)?{projectName:name}:{})};
}

export function describeDialog(result) {
  if (Number.isSafeInteger(result?.pid) && result.pid>0 && dialogIdPattern.test(result.controlId)) {
    if (result.state==='toolbar' && ['run','stop'].includes(result.action) && result.projectName) {
      const running=result.action==='stop';
      const path=typeof result.projectPath==='string'?result.projectPath.replaceAll('\\','/'):'';
      const known=/^[a-z]:\/[^:*?"<>|\x00-\x1f]+\.xml$/i.test(path)&&path.split('/').pop().toLowerCase()===result.projectName.toLowerCase();
      return {...controls(result,!running&&result.canRecord===true?['run','record']:[result.action]),
        ...(known?{project:path,toolbarPathVerified:true}:{}),state:running?'running':'studio_ready',basPid:result.pid,
        mode:running?'run':'studio',blocked:false,dialog:null,dialogCheck:'clear',busy:running,running,
        connected:false,editorReady:false,canEditNative:false,next:running?'monitor_run':'ready_to_run'};
    }
    if (result.state==='run_report' && [result.successes,result.failures].every(n=>Number.isSafeInteger(n) && n>=0)) {
      return {...controls(result,['dismiss_report']),state:'run_report',basPid:result.pid,mode:'run',blocked:true,
        connected:false,editorReady:false,canEditNative:false,busy:false,running:false,dialogCheck:'blocked',
        report:{successes:result.successes,failures:result.failures},
        dialog:{kind:'run_report',pid:result.pid,message:'BAS завершил выполнение и показывает отчёт.',
          buttons:['OK'],requiresUserChoice:true},next:'review_run_report'};
    }
  }
  if (result?.state==='resource_input' && Number.isSafeInteger(result.pid) && result.pid>0) {
    return {...controls(result,['confirm_resources','cancel_resources'],result.resourceId),
      state:'resource_input',basPid:result.pid,blocked:true,dialogCheck:'blocked',busy:true,running:false,canEditNative:false,
      dialog:{kind:'resource_input',pid:result.pid,message:'BAS ожидает настройки ресурсов проекта',
        buttons:['OK','Cancel'],requiresUserChoice:true,resourceId:result.resourceId},
      next:'wait_for_resource_confirmation',reconnectState:'waiting_for_resources'};
  }
  if (result?.state!=='candidate' || !Number.isSafeInteger(result.pid) || result.pid<1 || !Array.isArray(result.hits)) {
    const state=['clear','ambiguous'].includes(result?.state)?result.state:'unavailable';
    const gate={blocked:state==='clear'?false:null,dialog:null,dialogCheck:state};
    if (state==='clear' && Number.isSafeInteger(result.pid) && result.pid>0) gate.basPid=result.pid;
    if (gate.basPid && typeof result.recordModified==='boolean') gate.recordModified=result.recordModified;
    if(gate.basPid && result.recordName)gate.recordName=result.recordName;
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

function startReader(exe,desktop) {
  // Resource forms and native modal dialogs belong to their Studio desktop.
  const args=desktop?desktopCommand('dialog',desktop):['-NoLogo','-NoProfile','-NonInteractive','-File',script];
  const child=spawn(desktopShell(),args,{
    shell:false,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,BAS_DIALOG_EXE:exe}
  });
  child.stderr.resume();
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
    if (buffer.length>512*1024 || !pending) return close();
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
    child.stderr.unref?.();
    child.stdin.unref?.();
  });
  let cold=true;
  return {exe,desktop,close,check(pid,port,action) {
    if (closed) return unavailable;
    clearTimeout(idle);
    child.ref();
    child.stdout.ref?.();
    child.stdin.ref?.();
    return new Promise(resolve=>{
      pending=resolve;
      timer=setTimeout(close,cold && desktop?8500:3000);
      cold=false;
      child.stdin.write(JSON.stringify({pid,port,terms,...action})+'\n');
    });
  }};
}

async function queryDialog(dir,pid,action,previousSession) {
  if (process.platform!=='win32') return unavailable;
  const exe=join(dir,'BrowserAutomationStudio.exe');
  const session=previousSession||await recordSession(dir);
  const desktop=session?.background?session.id:undefined;
  if (action?.studio && session?.mode==='record')
    action={...action,recordFile:session.working,recordPid:session.pid};
  const port=Number(await readFile(join(session?.cwd||dir,'remote_debugging_port.txt'),'utf8').catch(()=>0));
  const check=async()=>{
    if (reader?.exe!==exe || reader.desktop!==desktop) {
      stopDialogReader();
      reader=startReader(exe,desktop);
    }
    return reader.check(pid,Number.isInteger(port)&&port>=1024&&port<=65535?port:0,action);
  };
  queue=queue.then(check,check).catch(()=>{stopDialogReader();return unavailable;});
  return queue;
}

export async function probeDialog(dir,pid=0,previousSession) {
  return describeDialog(await queryDialog(dir,pid,undefined,previousSession));
}

export async function formResources({controlId,offset=0,limit=60}) {
  const result=await queryDialog(await runtime(),0,{readForm:true,controlId});
  if (result.state!=='form' || result.controlId!==controlId || !Array.isArray(result.form?.fields) ||
      !Array.isArray(result.form.sections))
    throw Error('Форма изменилась или её структура не распознана. Сверьте bas_status. Схема сохранённого XML доступна по project.');
  const {sections,fields}=result.form;
  const end=offset+limit;
  return {source:'form',basPid:result.pid,controlId,sections,total:fields.length,
    fields:fields.slice(offset,end),nextOffset:end<fields.length?end:null};
}

export async function probeStudio(dir) {
  return describeDialog(await queryDialog(dir,0,{studio:true}));
}

// Internal operation only. No path, window handle or command comes from MCP input.
export async function recordSaveControl(dir,expected,saveId) {
  const session=await recordSession(dir);
  if (!session || session.mode!=='record' || session.id!==expected.id || session.pid!==expected.pid ||
      session.working!==expected.working || session.source!==expected.source ||
      (saveId!==undefined && !dialogIdPattern.test(saveId))) return {state:'not_started'};
  const r=await queryDialog(dir,session.pid,{recordPid:session.pid,recordFile:session.working,recordSaveId:saveId},session);
  if (saveId!==undefined) {
    if (r.state==='invoked' && r.pid===session.pid && r.controlId===saveId) return {state:'invoked'};
    return {state:['result_unknown','unavailable','invoked'].includes(r.state)?'result_unknown':'not_started'};
  }
  if (r.state!=='clear' || r.pid!==session.pid || typeof r.recordModified!=='boolean' ||
      !dialogIdPattern.test(r.controlId)) return {state:'unavailable'};
  return {state:'ready',modified:r.recordModified,controlId:r.controlId};
}

// Read again in the Windows helper immediately before invoking the single
// allowed control. A timeout after dispatch must never trigger a second click.
export async function invokeStudio(dir,status,action) {
  if (!studioActions.includes(action) || !status.availableActions?.includes(action) ||
      !dialogIdPattern.test(status.controlId) || !status.basPid) return 'not_started';
  const reply=await queryDialog(dir,0,{studio:true,studioAction:action,targetPid:status.basPid,
    controlId:status.controlId,projectName:status.projectName});
  if (reply.state==='invoked' && reply.controlId===status.controlId) return 'invoked';
  return ['unavailable','result_unknown','invoked'].includes(reply.state)?'result_unknown':'not_started';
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

export async function editorGate({dir,pid,probe=probeDialog,previousSession}={}) {
  dir??=await runtime();
  const gate={runtime:basename(dir),...await probe(dir,pid,previousSession)};
  if (probe===probeDialog || probe===probeStudio) {
    const session=previousSession||await recordSession(dir);
    const owner=gate.dialog?.pid||gate.basPid;
    if (owner) gate.background=!!session?.background && (owner===session.pid || !!previousSession);
    if (!gate.dialog?.pid && !gate.studioConnected) return gate;
    if (session && session.pid===(gate.dialog?.pid||gate.basPid) &&
        (!gate.project || gate.project.toLowerCase()===session.working.replaceAll('\\','/').toLowerCase()) &&
        (!gate.projectName || basename(session.working).toLowerCase()===gate.projectName.toLowerCase())) {
      if (gate.state==='resource_input') gate.mode=session.mode;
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
