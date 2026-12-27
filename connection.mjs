import { readFile, readdir } from 'node:fs/promises';
import { resolve, basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { channel } from './devtools.mjs';
import {recordSession,asSource,asWorking} from './record-session.mjs';
import { controlExpression } from './traffic-client.mjs';
import { editorRequest } from './editor.mjs';
import { nativeForm } from './native-form.mjs';
import { nativeBatch } from './native-batch.mjs';
import { liveNative } from './live-native.mjs';
import { routeNext } from './live-boundary.mjs';

const apps = fileURLToPath(new URL('../apps/', import.meta.url));
export async function runtime({env = process.env, localApps = apps} = {}) {
  // An explicit choice also isolates tests from the user's BAS installation.
  if (env.BAS_RUNTIME) return resolve(env.BAS_RUNTIME);
  const roots = new Set([resolve(localApps)]);
  if (env.APPDATA) roots.add(resolve(env.APPDATA, 'BrowserAutomationStudio', 'apps'));
  async function entries(dir) {
    try { return await readdir(dir, {withFileTypes:true}); }
    catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
      throw error;
    }
  }
  for (const root of roots) {
    const versions = (await entries(root))
      .filter(x => x.isDirectory() && /^\d+(\.\d+){2}$/.test(x.name))
      .map(x => x.name).sort((a,b) => b.localeCompare(a, 'en', {numeric:true}));
    // Prefer the version verified with this bridge, then the newest installed BAS.
    const pinned = versions.indexOf('31.3.4');
    if (pinned > 0) versions.unshift(...versions.splice(pinned,1));
    for (const version of versions) {
      const dir = join(root, version);
      if ((await entries(dir)).some(x => x.isFile() && x.name.toLowerCase() === 'browserautomationstudio.exe'))
        return dir;
    }
  }
  throw Error('Не найдена установка BAS. Укажите BAS_RUNTIME — каталог версии с BrowserAutomationStudio.exe.');
}

const offline = 'Включите «Запись» в BAS. Для запуска отдельного окна с XML используйте bas_open или Open-Bas.cmd.';

export function scenarioSocket(list, port) {
  return viewSocket(list, port, 'scenario');
}
function viewSocket(list, port, view) {
  const match = list.filter(t => t.type === 'page' && typeof t.url === 'string' && t.url.split('#', 1)[0] === 'file:///html/'+view+'/index_prepared.html');
  if (match.length !== 1) throw Error('Не удалось однозначно определить окно BAS ('+view+'). ' + offline);
  const target = match[0];
  if (!/^[\da-f-]{12,64}$/i.test(target.id) ||
      target.webSocketDebuggerUrl !== 'ws://127.0.0.1:' + port + '/devtools/page/' + target.id)
    throw Error('BAS вернул неожиданный адрес редактора.');
  return target.webSocketDebuggerUrl;
}

// Only the fixed scenario and toolbox pages announced by this installation.
export async function discoverEditor(dir,previousSession) {
  const session=previousSession||await recordSession(dir);
  let port, targets;
  try {
    const raw = (await readFile(join(session?.cwd||dir, 'remote_debugging_port.txt'), 'utf8')).trim();
    if (!/^\d{1,5}$/.test(raw) || +raw < 1024 || +raw > 65535) throw Error('port');
    port = +raw;
    const r = await fetch('http://127.0.0.1:' + port + '/json/list', {
      redirect: 'error', signal: AbortSignal.timeout(2000)
    });
    if (!r.ok) throw Error('http');
    targets = await r.json();
    if (!Array.isArray(targets)) throw Error('targets');
  } catch {
    throw Error('Нет соединения с редактором BAS ' + basename(dir) + '. ' + offline);
  }
  return {identity:scenarioSocket(targets,port),targets,port,session};
}

export async function connect({onEvent,onClose,dir,previousSession}={}) {
  dir??=await runtime();
  const {identity,targets,port,session}=await discoverEditor(dir,previousSession);
  const control = await channel(identity, onEvent, onClose);
  const evaluate = async (expression,timeout) => {
    const result = await control.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},undefined,timeout);
    return result.result.value;
  };
  return {
    version:basename(dir), dir, port, identity, session, close:control.close,
    async request(op,input={},timeout=12000) {
      input=asWorking(input,session);
      const expression = '(' + editorRequest.toString() + ')(' + JSON.stringify(op) + ',JSON.parse(' +
        JSON.stringify(JSON.stringify(input)) + ')' + (op==='native' ?
          ','+[nativeBatch,liveNative,routeNext].map(fn=>fn.toString()).join(',') : '') + ')';
      return asSource(await evaluate(expression,timeout),session);
    },
    async form(input) {
      const toolbox = await channel(viewSocket(targets,port,'toolbox'));
      try {
        const expression = '('+nativeForm.toString()+')(JSON.parse('+JSON.stringify(JSON.stringify(input))+'))';
        const r = await toolbox.call('Runtime.evaluate',{expression,returnByValue:true},undefined,12000);
        return r.result.value;
      } finally { toolbox.close(); }
    },
    async observer(op, project, name) {
      project=asWorking({project},session).project;
      if (op === 'start') await control.call('Runtime.addBinding',{name});
      try { return await evaluate(controlExpression(op,project,name),6000); }
      finally { if (op === 'stop') await control.call('Runtime.removeBinding',{name}).catch(()=>{}); }
    }
  };
}
