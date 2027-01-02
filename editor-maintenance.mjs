import {randomUUID} from 'node:crypto';
import {connect} from './connection.mjs';
import {recordSession,samePath} from './record-session.mjs';
import {autoSave} from './autosave.mjs';

const watching=new Map();
const inProgress=state=>['preparing','backup','updating','validating'].includes(state.actionUpdate?.phase);
function bound(c,s) {
  return c.session?.mode==='record' && samePath(c.session.source,s.project) &&
    samePath(c.session.working,s.workingProject) && !!s.revision;
}

// The job runs inside the editor, independently of the requesting stdio client.
// Observe completion only. Never replay a mutation on timeout or a lost reply.
function observe(c,s,upgrade) {
  const {dir,session}=c;
  const key=session.id;
  const guard={};
  watching.set(key,guard);
  const started=Date.now();
  const schedule=()=>setTimeout(tick,upgrade?700:1500).unref();
  async function tick() {
    if (watching.get(key)!==guard) return;
    let client,scheduled=false;
    try {
      if ((await recordSession(dir))?.id!==session.id) return;
      client=await connect({dir,previousSession:session});
      const next=await client.request('status');
      if (!bound(client,next) || (!upgrade && s.revision!==next.revision)) return;
      if (inProgress(next) || next.busy || next.running) {
        if (Date.now()-started<3600000) {scheduled=true;schedule();return;}
      } else if ((!upgrade || (next.actionUpdate.phase==='complete' &&
        next.actionUpdate.revision===next.revision)) && !next.autoSave?.verified) {
        await autoSave(client,next,{upgrade:upgrade && next.actionUpdate.cacheable===true});
      }
    } catch { /* No retry of a change or an uncertain save. */ }
    finally {
      client?.close();
      if (!scheduled && watching.get(key)===guard) watching.delete(key);
    }
  }
  schedule();
}

export async function saveChange(c,result) {
  if (c.session && (!bound(c,result) || c.session.autoSave===false)) return {...result,autoSave:{state:'disabled',verified:false}};
  const saved=await autoSave(c,result);
  if (saved.state==='deferred' && c.session) observe(c,result,false);
  return {...result,autoSave:saved};
}

export async function startUpgrade(c,s,{force=false,automatic=false}={}) {
  if (!bound(c,s) || (automatic && !c.session.autoUpdateActions)) {
    if (automatic) return s;
    throw Error('Для обновления нужна рабочая копия MCP в режиме записи.');
  }
  if (automatic) {
    if (s.actionUpdate?.method==='native_batch' && c.session.autoSave!==false && !s.autoSave &&
        !watching.has(c.session.id) && (inProgress(s) || s.actionUpdate.phase==='complete')) observe(c,s,true);
    if (s.busy || s.running || !['pending','check_scope'].includes(s.actionUpdate?.phase)) return s;
  }
  const updated=await c.request('upgrade',{project:s.project,revision:s.revision,
    runtime:c.version,requestId:randomUUID(),force},15000);
  if (c.session.autoSave!==false && bound(c,updated)) {
    if (inProgress(updated)) observe(c,updated,true);
    else if (updated.actionUpdate.phase==='complete' && !updated.autoSave?.verified) {
      updated.autoSave=await autoSave(c,updated,{upgrade:updated.actionUpdate.cacheable===true &&
        updated.actionUpdate.revision===updated.revision});
    }
  }
  return {...s,...updated};
}
