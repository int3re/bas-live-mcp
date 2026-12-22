// Layout-only native sections for the fixed 31.3.4 catalog. These never
// acquire an executable body, even when reloading a plan from disk.
import {readFileSync} from 'node:fs';

const baseline=new Set(readFileSync(new URL('./catalog/native-31.3.4-524.txt',import.meta.url),'utf8').trim().split(/\r?\n/));
export const canDraft=action=>baseline.has(action);
export const draftSchema={
  count:baseline.size,executable:false,options:{color:['','1','2','3','4','5'],favorite:'boolean'},
  usage:'Для макета передайте draft:{} и comment. Только размещение, цвет и избранное. Без полей и выполнения. Для запуска выберите ready и добавьте отдельное действие без draft.'
};

// Recognise only the exact empty layout produced by this exporter. In BAS
// the flag e by itself just skips recording. A real body must stay intact.
export function readDraft(row) {
  if (row?.metadata?.e!==true || row.code!=='' || row.container || !canDraft(row.action)) return;
  const {c:color='',fav:favorite=false}=row.metadata;
  if (!draftSchema.options.color.includes(color) || typeof favorite!=='boolean') return;
  const result=nativeDraft(row.action,{color,favorite});
  if (JSON.stringify(row.dat)===JSON.stringify(result.dat)) return result.draft;
}

export function nativeDraft(action,draft) {
  if (!canDraft(action) || !draft || typeof draft!=='object' || Array.isArray(draft) ||
      Object.keys(draft).some(k=>!['color','favorite'].includes(k))) throw Error('Неверный макет BAS.');
  const {color='',favorite=false}=draft;
  if (!draftSchema.options.color.includes(color) || typeof favorite!=='boolean') throw Error('Проверьте цвет и избранное BAS.');
  return {draft:{color,favorite},dat:{s:action,v:1,f:[],d:[],uw:'0',ut:'0',uto:'0',um:'0',ue:'0',usp:'0'},code:''};
}
