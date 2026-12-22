// Release checks only. BAS can reuse a previous XML with the same ScriptVersion.
import {readFile,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';

export async function checkDemoEngine(dist,project,pid) {
  async function local(path) {
    if ((await realpath(path)).toLowerCase()!==resolve(path).toLowerCase())
      throw Error('Unexpected link in the demo package.');
    return readFile(path);
  }
  const startup=pid===undefined;
  const optional=e=>{if (!startup || e.code!=='ENOENT') throw e;};
  const log=await local(join(dist,'data','debug.txt')).catch(optional);
  if (!log) return;
  const text=log.toString('utf8');
  const app=[...text.matchAll(/AppPath "(appslocal\/[a-f0-9]+\/SID[a-f0-9]+\/engine)\/FastExecuteScript\.exe"/gi)].at(-1);
  if (!app) {
    if (startup) return;
    throw Error('No BAS demo AppPath record.');
  }
  const engine=join(dist,app[1]);
  if (!startup) {
    const lastPid=[...text.slice(app.index).matchAll(/\bPID=\s*(\d+)/g)].at(-1);
    if (Number(lastPid?.[1])!==pid) throw Error('BAS launcher PID does not match the two demo workers.');
  }
  const xml=await local(join(engine,'project.xml')).catch(optional);
  if (xml && !xml.equals(project))
    throw Error('BAS cached a different project.xml. Create a fresh demo package with pack before testing.');
  return engine;
}
