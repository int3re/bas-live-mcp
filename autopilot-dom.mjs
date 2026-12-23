import {win32} from 'node:path';
import {recordConnection} from './bas-dialog.mjs';
import {browserAddress} from './traffic-browser.mjs';
import {channel} from './devtools.mjs';
import {parseWorkerXml} from './worker-xml.mjs';
import {cssOf,validCss} from './autopilot-plan.mjs';

export async function countSelectors(socket,page,selectors) {
  const {targetInfos}=await socket.call('Target.getTargets',{});
  const pages=targetInfos.filter(t=>t.type==='page' && t.url===page);
  if (pages.length!==1) throw Error('Для проверки нужна одна вкладка BAS с указанным URL.');
  const {sessionId}=await socket.call('Target.attachToTarget',{targetId:pages[0].targetId,flatten:true});
  const call=(op,input={})=>socket.call(op,input,sessionId);
  const {root}=await call('DOM.getDocument',{depth:0});
  if (!root.nodeId || root.documentURL!==page) throw Error('Вкладка BAS изменилась.');
  const count=async selector=>(await call('DOM.querySelectorAll',{nodeId:root.nodeId,selector})).nodeIds.length;
  const challenge='#challenge-form,#cf-challenge-running,#cf-chl-widget,iframe[src*="challenges.cloudflare.com"]';
  const check=async()=>{
    if (await count(challenge)) throw Error('На странице проверка Cloudflare. Правки селекторов приостановлены.');
  };
  await check();
  const result={};
  for (const css of new Set(selectors)) {
    if (!validCss(css)) throw Error('Ожидался один буквальный CSS BAS.');
    result[css]=await count(css.slice(5));
  }
  await check();
  const final=(await call('DOM.getDocument',{depth:0})).root;
  if (final.documentURL!==page || final.backendNodeId!==root.backendNodeId) throw Error('Вкладка BAS изменилась.');
  return result;
}

export async function liveCounts(text,config) {
  if (!config.rules?.length && !config.goals?.includes('check_page')) return {};
  const rows=new Map(parseWorkerXml(text).map(row=>[row.id,row]));
  const selectors=(config.rules||[]).flatMap(r=>[cssOf(rows.get(r.id)),...r.alternatives]);
  const {client,gate}=await recordConnection();
  if (!client || gate.dialogCheck!=='clear') {
    client?.close();
    throw Error('Для проверки селекторов требуется доступный редактор BAS.');
  }
  let socket;
  try {
    const status=async()=>{
      const s=await client.request('status');
      if (!s.project || win32.normalize(s.project).toLowerCase()!==win32.normalize(config.project).toLowerCase() ||
          !s.revision || s.running || s.busy) throw Error('Проверьте проект и дождитесь завершения воспроизведения.');
      return s.revision;
    };
    const revision=await status();
    socket=await channel(await browserAddress(client));
    const counts=await countSelectors(socket,config.page,selectors);
    if (await status()!==revision) throw Error('Ревизия BAS изменилась.');
    return counts;
  } finally { socket?.close();client.close(); }
}
