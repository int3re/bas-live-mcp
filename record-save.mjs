import {setTimeout as delay} from 'node:timers/promises';
import {inspectWorkerXml} from './worker-xml.mjs';
import {recordSaveControl} from './bas-dialog.mjs';
import {recordSession,samePath} from './record-session.mjs';
import {createHash} from 'node:crypto';
import {lstat,realpath,readFile} from 'node:fs/promises';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const normalize=script=>script.replace(/\r\n?/g,'\n');

async function checkPath(file) {
  const stat=await lstat(file);
  if (!stat.isFile() || stat.nlink!==1 || !samePath(await realpath(file),file)) throw Error('unsafe_file');
  return stat;
}

// BAS owns this XML and its dirty flag. Never copy a snapshot over the file or
// change the caption. Only the exact toolbar button of this Record window can save.
export async function syncRecordSave(c,live,{
  control=recordSaveControl, getSession=recordSession, sleep=delay, attempts=28
}={}) {
  const session=c.session;
  let operation='not_started', modified=null;
  const failure=reason=>({state:'unconfirmed',verified:false,operation,modified,reason});
  const valid=s=>s && s.project===live.project && s.workingProject===session.working &&
    s.revision===live.revision && s.running===false && s.busy===false && !s.blocked;
  async function current() {
    const active=await getSession(c.dir);
    if (!active || active.id!==session.id || active.pid!==session.pid || active.mode!=='record' ||
        active.source!==session.source || active.working!==session.working ||
        active.sourceStamp!==session.sourceStamp) return false;
    await checkPath(session.source);
    await checkPath(session.working);
    return hash(await readFile(session.source))===session.sourceStamp && valid(await c.request('status'));
  }
  try {
    if (!session?.pid || session.mode!=='record' || !live.revision || !live.script ||
        !samePath(session.source,live.project) || samePath(session.source,session.working) ||
        !valid(live) || !await current()) return failure('session_changed');
    let bar=await control(c.dir,session);
    if (bar.state!=='ready' || !bar.controlId) return failure('record_toolbar_unavailable');
    const identity=bar.controlId;
    const expected=normalize(live.script);
    let lastMismatch;
    for (let i=0;i<attempts;i++) {
      if (i) {
        await sleep(150);
        bar=await control(c.dir,session);
      }
      if (bar.state!=='ready' || bar.controlId!==identity || typeof bar.modified!=='boolean')
        return failure('record_window_changed');
      modified=bar.modified;
      if (modified) {
        if (operation!=='not_started') continue;
        if (!await current()) return failure('session_changed');
        // An unknown reply can still mean the button was invoked. Poll only.
        operation='result_unknown';
        const reply=await control(c.dir,session,identity);
        operation=reply.state;
        if (!['invoked','result_unknown'].includes(operation)) return failure('save_not_invoked');
        continue;
      }
      // The title can change before Qt has finished writing the file.
      let bytes;
      try {
        const info=await checkPath(session.working);
        const fingerprint=info.size+':'+info.mtimeMs+':'+info.ino;
        if (lastMismatch===fingerprint) continue;
        bytes=await readFile(session.working);
        const script=inspectWorkerXml(bytes.toString('utf8'),{includeFunctions:true}).script;
        if (normalize(script)!==expected) {lastMismatch=fingerprint;continue;}
      } catch (e) {
        if (e.message==='unsafe_file') return failure('unsafe_file');
        continue;
      }
      if (!await current()) return failure('session_changed');
      const final=await control(c.dir,session);
      if (final.state!=='ready' || final.controlId!==identity || final.modified!==false)
        return failure('record_changed');
      return {state:operation==='not_started'?'already_saved':'saved',verified:true,modified:false,
        operation,workingStamp:hash(bytes)};
    }
    return failure(modified?'still_modified':'working_file_mismatch');
  } catch (e) {return failure(e.message==='unsafe_file'?'unsafe_file':'verification_failed');}
}
