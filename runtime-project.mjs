import { randomUUID } from 'node:crypto';
import { realpath, readFile, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { clientObserver } from './traffic-client.mjs';
import { sanitizeBridge } from './runtime-sanitize.mjs';

export const runtimeHome = fileURLToPath(new URL('./.runtime/',import.meta.url));
const marker = /\/\*BAS_MCP_RUNTIME_V1:([a-f0-9]{32})\*\//;

// Runs once in each project's QtScript engine. Only synchronous BAS actions are
// safe here. A missing monitor or a failed write must never change execution.
function installBridge(root, observe, sanitize, installWorker) {
  try {
    if (_is_record()) { if (installWorker) installWorker(null); return; }
    if (GLOBAL.__basMcpRuntimeV1) return;
    var now = function() { return new Date().getTime(); };
    var pid = Number(_get_application_process_id()), thread = Number(thread_number());
    var worker = pid+'-'+thread+'-'+now()+'-'+Math.floor(Math.random()*1000000000);
    if (installWorker) installWorker(root,worker,thread,pid);
    var count = 0, last = 0, previous = '', listeners = [];
    function refresh() {
      var registry = root+'listeners.json';
      listeners = [];
      if (!JSON.parse(native('filesystem','fileinfo',registry)).exists) return;
      var rows = JSON.parse(native('filesystem','readfile',JSON.stringify({value:registry,base64:false,from:0,to:0})));
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (/^[a-f0-9]{32}$/.test(row.id) && row.until > now() && row.until < now()+30000) listeners.push(row);
      }
    }
    function send(data) {
      var browserPid = Number(_get_browser_process_id()) || 0;
      var ids = [];
      for (var i = 0; i < listeners.length; i++) ids.push(listeners[i].id);
      var state = browserPid+'-'+ids.join('-');
      if (!data && previous === state) return;
      previous = state;
      var serial = ++count;
      if (!listeners.length) return;
      var payload = JSON.stringify({worker:worker,thread:thread,pid:pid,browserPid:browserPid,
        n:serial,time:now(),data:data})+'\n';
      for (var j = 0; j < listeners.length; j++) {
        var watcher = listeners[j];
        if (watcher.until <= now()) continue;
        var path = root+watcher.id+'/'+worker+'-'+serial+'.json';
        var value = data && watcher.source === 'browser' ?
          JSON.stringify({worker:worker,thread:thread,pid:pid,browserPid:browserPid,n:serial,time:now()})+'\n' : payload;
        native('filesystem','writefile',JSON.stringify({path:path,value:value,base64:false,append:false}));
      }
    }
    function announce() {
      try { last=now(); refresh(); send(null); } catch (ignored) {}
    }
    function deliver(raw) {
      try {
        raw.clientIndex = Number(HttpClientIndex);
        send(sanitize(raw));
      } catch (ignored) {}
    }
    deliver.enabled = function() {
      try {
        refresh();
        for (var i = 0; i < listeners.length; i++) {
          if (listeners[i].source !== 'browser') return true;
        }
      } catch (ignored) {}
      return false;
    };
    // Finish the normal asynchronous browser startup once each current observer
    // has enabled Network. Never pause a debugger, reissue a request or navigate.
    var init = GLOBAL._init_browser;
    if (typeof init === 'function') GLOBAL._init_browser = function(callback) {
      announce();
      var waiters = [], browserPid = Number(_get_browser_process_id());
      for (var i = 0; i < listeners.length; i++) {
        if (listeners[i].source !== 'client' && browserPid)
          waiters.push(root+listeners[i].id+'/'+worker+'-'+browserPid+'.ready');
      }
      if (!waiters.length) return init.apply(this,arguments);
      var until = now()+4000;
      var continuation = _get_function_body(callback);
      GLOBAL.__basMcpBrowserReady = function() {
        try {
          if (now() < until) {
            for (var j = 0; j < waiters.length; j++) {
              if (!JSON.parse(native('filesystem','fileinfo',waiters[j])).exists) {
                ScriptWorker.Sleep(35,'__basMcpBrowserReady()');
                return;
              }
            }
          }
        } catch (ignored) {}
        delete GLOBAL.__basMcpBrowserReady;
        ScriptWorker.Sleep(0,continuation);
      };
      return init.call(this,function(){ __basMcpBrowserReady(); });
    };
    GLOBAL.__basMcpRuntimeV1 = true;
    announce();
    try { Browser.BrowserStarted.connect(announce); } catch (ignored) {}
    var original = GLOBAL.section_start;
    GLOBAL.section_start = function() {
      if (now()-last >= 600) announce();
      return original.apply(this,arguments);
    };
    observe('start','runtime',deliver);
  } catch (ignored) {}
}

export async function xmlFile(file) {
  if (!/^[a-z]:[\\/][^:*?"<>|\0]+\.xml$/i.test(file)) throw Error('Нужен абсолютный путь к локальному XML BAS.');
  const path=await realpath(file);
  if (!/^[a-z]:[\\/].+\.xml$/i.test(path)) throw Error('Поддерживается только локальный XML BAS.');
  const info=await stat(path);
  if (!info.isFile() || info.size>128*1024*1024) throw Error('Ожидался файл XML BAS до 128 МиБ.');
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await readFile(path));
  if (!/^\s*(?:<\?xml[^>]+>\s*)?<BrowserAutomationStudioProject(?:\s|>)/.test(text))
    throw Error('Не найден заголовок проекта BAS.');
  return {path,text};
}

export function instrument(text,key,workerSource='') {
  if (!/^[a-f0-9]{32}$/.test(key) || marker.test(text)) throw Error('Проект уже подготовлен. Используйте исходный XML.');
  const script=/<Script>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/Script>/.exec(text);
  if (!script || !/^\s*section\s*\(/m.test(script[1]))
    throw Error('Нужен исходный XML со сценарием BAS в CDATA. Пересохраните исходник в BAS.');
  // BAS 31.3.4 saves the section title as an escaped JSON object. Its
  // bundled fixtures and older versions also use "Initialize" directly.
  const init=/^[ \t]*section_start\(\s*("(?:\\.|[^"\\\r\n])*"|'(?:Initialize)?')\s*,\s*0\s*\)![ \t]*\r?$/gm;
  const found=[...script[1].matchAll(init)].filter(([,label])=>{
    if (label.startsWith("'")) return true;
    try {
      const title=JSON.parse(label);
      return !title || title==='Initialize' || JSON.parse(title)?.n==='Initialize';
    } catch { return false; }
  });
  if (found.length!==1) throw Error('Не удалось однозначно определить секцию инициализации BAS.');
  const pos=script.index+script[0].indexOf('<![CDATA[')+9+found[0].index+found[0][0].trimEnd().length;
  const root=join(runtimeHome,key).replaceAll('\\','/')+'/';
  const code='\n/*BAS_MCP_RUNTIME_V1:'+key+'*/\n;('+installBridge.toString()+')('+
    JSON.stringify(root)+','+clientObserver.toString()+','+sanitizeBridge.toString()+
    (workerSource ? ','+workerSource : '')+');\n';
  if (code.includes(']]>')) throw Error('Недопустимый путь к MCP.');
  const result=text.slice(0,pos)+code+text.slice(pos);
  return result.replace(/<UnusedModules>([^<]*)<\/UnusedModules>/,(_,s)=>
    '<UnusedModules>'+s.split(';').filter(v=>v.trim().toLowerCase()!=='filesystem').join(';')+'</UnusedModules>');
}

export async function prepareRuntime(project) {
  const {path,text}=await xmlFile(project);
  const key=randomUUID().replaceAll('-','');
  const prepared=path.slice(0,-4)+'.mcp-'+key.slice(0,8)+'.xml';
  await writeFile(prepared,instrument(text,key),{flag:'wx'});
  return {project:prepared.replaceAll('\\','/'),original:path.replaceAll('\\','/'),mode:'runtime',
    next:'Вызовите bas_traffic_start с mode=runtime и project из этого ответа. Запустите копию через «Запуск» или соберите из неё локальный проект BAS.'};
}

export async function runtimeKey(project) {
  const {text}=await xmlFile(project);
  const key=marker.exec(text)?.[1];
  if (!key || !text.includes(JSON.stringify(join(runtimeHome,key).replaceAll('\\','/')+'/')))
    throw Error('Эта копия не подготовлена текущим MCP. Используйте bas_traffic_prepare для исходного XML.');
  return key;
}
