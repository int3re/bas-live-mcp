import {randomUUID} from 'node:crypto';
import {scrub} from './http-analysis.mjs';
import {sensitive,safeAddress} from './traffic-format.mjs';

const hidden='[redacted]';

// Apply masking before pagination. Otherwise a credential can straddle two
// pages and survive both filters. Never include a parser exception in a reply.
export function maskText(s) {
  let text=scrub(String(s??''));
  if (text.includes('@')) text=text.replace(/[a-z\d._%+-]{1,128}@[a-z\d.-]{1,253}\.[a-z]{2,63}/gi,hidden);
  return text
    .replace(/\b(?:\d[ -]?){12,18}\d\b/g,hidden)
    .replace(/-----BEGIN [^\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n-]*PRIVATE KEY-----|$)/g,hidden);
}

export function cleanAttributes(attrs) {
  const result=Object.create(null);
  for (const [k,v] of Object.entries(attrs||{})) {
    if (/^(on|value$|srcdoc$|nonce$|integrity$|style$|srcset$)/i.test(k) || sensitive(k)) result[k]=hidden;
    else if (/^(?:href|src|action|poster|formaction)$/i.test(k))
      result[k]=safeAddress(v) || (v.startsWith('/') && !v.startsWith('//')?maskText(v.split(/[?#]/)[0]):hidden);
    else result[k]=maskText(v).slice(0,512);
  }
  return result;
}

// DOM markup is first filtered in a detached inert document. Network HTML
// isn't parsed as executable content, so also suppress common raw form fields.
export function maskMarkup(html) {
  return maskText(html.replace(/<!--[\s\S]*?(?:-->|$)/g,'')
    .replace(/(<(script|textarea|template|style|noscript)\b[^>]*>)[\s\S]*?(<\/\2\s*>|$)/gi,'$1[redacted]$3')
    .replace(/<(?:meta|input)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi,tag=>
      tag.replace(/(\s(?:value|content)\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,'$1"[redacted]"'))
    .replace(/(\s(?:value|srcdoc|nonce|on[\w:-]+|[\w:-]*(?:secret|token|key|passwd|password|credential|session|signature|cookie)[\w:-]*)\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,'$1"[redacted]"'));
}

export function maskResponse(body,mime) {
  if (!body) return '';
  if (body.includes('\0')) throw Error('Доступны только текстовые ответы.');
  if (/[/+]json$/i.test(mime) || /^\s*[\[{]/.test(body)) {
    try {
      return JSON.stringify(JSON.parse(body),(key,value)=>{
        if (sensitive(key)) return hidden;
        if (typeof value==='string') return maskText(value);
        if (value && typeof value==='object' &&
            [value.name,value.field,value.key,value.header].some(s=>typeof s==='string' && sensitive(s))) return hidden;
        return value;
      });
    } catch {throw Error('Не удалось безопасно разобрать JSON ответа.');}
  }
  return /(?:html|xml)$/i.test(mime) || /^\s*</.test(body)?maskMarkup(body):maskText(body);
}

const TTL=120000;
const MAX_BYTES=32*1024*1024;
const key=(op,p)=>JSON.stringify([op,p.project,p.worker,p.pid,p.thread,p.pageId,p.frameId,p.selector,
  p.index,p.format,p.id,p.session,p.level,p.mode]);

// Store only the sanitized projection. A continuation reads this same instant
// of the page, even if a running script has already navigated elsewhere.
export class BrowserPages {
  #items=new Map();
  #bytes=0;
  #drop(id) {
    const item=this.#items.get(id);
    if (!item) return;
    clearTimeout(item.timer);
    this.#bytes-=item.bytes;
    this.#items.delete(id);
  }
  read(op,p,data) {
    let id=p.captureId;
    let item;
    const selector=key(op,p);
    if (id) {
      item=this.#items.get(id);
      if (!item || item.selector!==selector || item.expires<=Date.now())
        throw Error('Снимок устарел или изменились параметры. Начните без captureId и offset.');
    } else {
      if (p.offset) throw Error('Для следующей части укажите captureId предыдущего ответа.');
      const {content,rows,...meta}=data;
      const bytes=Buffer.byteLength(rows?JSON.stringify(rows):content);
      if (bytes>MAX_BYTES) throw Error('Снимок превышает 32 МиБ. Сузьте выборку с помощью CSS.');
      item={selector,meta,content,rows,bytes,expires:Date.now()+TTL};
    }
    const {meta,content,rows}=item;
    const total=(rows||content).length;
    const offset=p.offset||0;
    if (offset>total) throw Error('Смещение выходит за границы снимка.');
    let end=Math.min(total,offset+(p.limit??(rows?75:16000)));
    if (rows) {
      let n=0;
      for (let i=offset;i<end;i++) {
        n+=JSON.stringify(rows[i]).length;
        if (i>offset && n>60000) {end=i;break;}
      }
    } else if (end<total && /[\uD800-\uDBFF]/.test(content[end-1])) {
      end+=end===offset+1?1:-1;
    }
    if (end<total && !id) {
      while (this.#bytes+item.bytes>MAX_BYTES || this.#items.size>=16)
        this.#drop(this.#items.keys().next().value);
      id=randomUUID();
      item.timer=setTimeout(()=>this.#drop(id),TTL);
      item.timer.unref();
      this.#items.set(id,item);
      this.#bytes+=item.bytes;
    }
    return {...meta,offset,total,nextOffset:end<total?end:null,
      ...(id?{captureId:id,expiresAt:item.expires}:{}),
      ...(rows?{rows:rows.slice(offset,end)}:{content:content.slice(offset,end)})};
  }
}
