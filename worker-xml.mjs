import {nativeDraft,readDraft} from './worker-drafts.mjs';
import {existingJumpNames,scopeLoopJumps} from './worker-jumps.mjs';
// BAS 31.3.4 serializes one section_start/section_end pair per action.
// Work on original offsets, never execute a project or rebuild an entire tree.
const maxId=2147483647;
const validId=n=>Number.isSafeInteger(n) && n>0 && n<=maxId;
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const bad=message=>{throw Error('XML BAS: '+message);};
const startLine=/^([ \t]*)(?:_set_goto_label\(\s*"_internal_[\w-]+"\s*\)!\s*)?section_start\s*\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*,\s*(\d+)\s*\)\s*!\s*;?[ \t]*$/;
const endLine=/^[ \t]*section_end\s*\(\s*\)\s*!\s*;?[ \t]*$/;
const datTag=/^(\s*)\/\*Dat:([A-Za-z0-9+/]+={0,2})\*\//;
const structural=/\bsection_(?:insert|start|end)\s*\(/;
const reserved=/\b__basMcp(?:Before|After|Changed)\b/;

function decodeLabel(raw) {
  let label;
  try {
    label=JSON.parse(raw[0]==="'" ? '"'+raw.slice(1,-1).replace(/\\'/g,"'").replace(/"/g,'\\"')+'"' : raw);
  } catch { bad('повреждено имя действия.'); }
  if (label.startsWith('{')) {
    try {
      const fields=JSON.parse(label);
      if (fields && typeof fields==='object' && !Array.isArray(fields)) return fields;
    } catch { /* Older BAS can store a plain text comment starting with {. */ }
  }
  return label ? {n:label} : {};
}

function encodeLabel(fields) {
  if (!Object.keys(fields).length) return '""';
  // Same outer escaping as Studio's je(JSON.stringify(task metadata)).
  return '"'+JSON.stringify(fields).replace(/["\\<>&'{}!\u2028\u2029]/g,
    c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))+'"';
}

function decodeDat(encoded) {
  try {
    const bytes=Buffer.from(encoded,'base64');
    if (bytes.toString('base64').replace(/=+$/,'')!==encoded.replace(/=+$/,'')) throw Error();
    const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if (!data || typeof data.s!=='string' || !data.s || (data.d!==undefined && !Array.isArray(data.d))) throw Error();
    return data;
  } catch { bad('повреждены параметры Dat.'); }
}

function scriptPart(text) {
  if (typeof text!=='string' || !/^\s*(?:<\?xml[^>]+>\s*)?<BrowserAutomationStudioProject(?:\s|>)/.test(text))
    bad('ожидался проект BrowserAutomationStudio.');
  const tags=[...text.matchAll(/<\/?Script\s*>/g)];
  if (tags.length!==2 || tags[0][0][1]==='/' || tags[1][0][1]!=='/') bad('нужна одна секция Script.');
  const start=tags[0].index+tags[0][0].length,end=tags[1].index;
  const raw=text.slice(start,end);
  const cdata=/^(\s*<!\[CDATA\[)([\s\S]*)(\]\]>\s*)$/.exec(raw);
  if (cdata) {
    if (cdata[2].includes(']]>')) bad('несколько секций CDATA в Script.');
    return {prefix:text.slice(0,start)+cdata[1],script:cdata[2],suffix:cdata[3]+text.slice(end),cdata:true};
  }
  // Old shipped examples encode the script as XML text.
  if (raw.includes('<')) bad('неподдерживаемая разметка Script.');
  const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
  const script=raw.replace(/&([^&;\s]{1,14});/g,(_,name)=>{
    if (own(entities,name)) return entities[name];
    if (/^#(?:x[\da-f]+|\d+)$/i.test(name))
      return String.fromCodePoint(Number(name[1].toLowerCase()==='x' ? '0'+name.slice(1) : name.slice(1)));
    bad('неизвестная XML-сущность в Script.');
  });
  return {prefix:text.slice(0,start),script,suffix:text.slice(end),cdata:false};
}

function parse(text,{includeFunctions=false}={}) {
  const part=scriptPart(text), {script}=part;
  const eol=script.includes('\r\n')?'\r\n':'\n';
  const stack=[], rows=[], ids=new Set();
  let blockComment=false;
  for (const match of script.matchAll(/^([^\r\n]+)(?=\r?$)/gm)) {
    const line=match[1], at=match.index;
    const start=!blockComment && startLine.exec(line);
    if (start) {
      const id=Number(start[3]);
      if (!(id===0 || validId(id)) || ids.has(id)) bad('неверный или повторяющийся ID '+id+'.');
      ids.add(id);
      const parent=stack.at(-1);
      if (parent && (!parent.container || id===0)) bad('неоднозначная вложенность действия '+id+'.');
      const metadata=decodeLabel(start[2]), headerEnd=at+line.length;
      const labelAt=at+line.indexOf(start[2],line.indexOf('section_start'));
      const tag=datTag.exec(script.slice(headerEnd));
      const dat=tag ? decodeDat(tag[2]) : null;
      const bodyAt=headerEnd+(tag?.[0].length || 0);
      const func=!dat && /^\s*function\s+([^\s(]+)\s*\(\s*\)\s*\{/.exec(script.slice(bodyAt));
      if (func && parent) bad('вложенное объявление функции.');
      const row={id,parentId:parent?.id ?? 0,action:dat?.s || 'raw',dat,
        comment:typeof metadata.n==='string'? metadata.n:'',container:false,
        functionId:func ? id : parent?.functionId ?? 0,
        functionName:func ? func[1] : parent?.functionName ?? 'Main',
        at,headerEnd,bodyAt,labelAt,labelEnd:labelAt+start[2].length,indent:start[1],metadata};
      if (id && (!func || includeFunctions)) {
        if (func) row.action='function';
        rows.push(row);
      }
      stack.push(row);
      continue;
    }
    if (!blockComment && endLine.test(line)) {
      const row=stack.pop();
      if (!row) bad('лишний section_end.');
      row.close=at;
      row.end=at+line.length;
      row.code=script.slice(row.bodyAt,at).trim();
      continue;
    }
    // Ignore strings and comments. Never reinterpret an embedded example or
    // malformed structural marker in a custom action as a new project row.
    const active=stack.at(-1);
    let code='',i=0;
    while (i<line.length) {
      if (blockComment) {
        const pos=line.indexOf('*/',i);
        if (pos<0) break;
        blockComment=false;
        i=pos+2;
      } else if (line.startsWith('//',i)) break;
      else if (line.startsWith('/*',i)) {
        if (line.startsWith('/*Dat:',i) &&
            (!active?.dat || at+i+line.slice(i).indexOf('*/')+2!==active.bodyAt))
          bad('повреждённая или повторная метка Dat.');
        blockComment=true;
        i+=2;
      } else if (line[i]==='"' || line[i]==="'" || line[i]==='\x60') {
        const quote=line[i++];
        while (i<line.length && line[i]!==quote) i+=line[i]==='\\'?2:1;
        if (i>=line.length && line.endsWith('\\')) bad('неоднозначная многострочная строка в Script.');
        i++;
        code+=' ';
      } else code+=line[i++];
    }
    if (/\bsection_(?:start|end)\s*\(/.test(code)) bad('неоднозначная граница действия.');
    if (/\bsection_insert\s*\(/.test(code)) {
      if (!active || active.container || (code.match(/\bsection_insert\s*\(/g)||[]).length!==1 ||
          !/\bsection_insert\s*\(\s*\)/.test(code)) bad('неоднозначная метка section_insert.');
      active.container=true;
    }
  }
  if (stack.length || blockComment || !ids.has(0)) bad('неполная структура секций BAS.');
  return {...part,rows,ids,eol};
}

export function parseWorkerXml(text) { return parse(text).rows; }
export {parse as inspectWorkerXml,splice as patchWorkerScript};

function splice(part,patches,prepare=false) {
  let prev=0,out='';
  for (const {start,end=start,value} of patches.sort((a,b)=>a.start-b.start)) {
    if (start<prev || end<start) bad('пересечение правок.');
    out+=part.script.slice(prev,start)+value;
    prev=end;
  }
  out+=part.script.slice(prev);
  if (out.includes(']]>')) bad('в коде недопустима граница CDATA.');
  if (!part.cdata) {
    if (prepare) out='<![CDATA['+out+']]>';
    else out=out.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
  return part.prefix+out+part.suffix;
}

export function prepareWorkerXml(text,editableIds,headers=new Map()) {
  const parsed=parse(text),{rows,eol,script}=parsed;
  if (reserved.test(script)) bad('проект уже содержит обработчики MCP.');
  const editable=new Set(editableIds), patches=[];
  for (const {id,dat,bodyAt,close,indent,container} of rows) {
    const changed=editable.delete(id);
    const line=eol+indent;
    const open='__basMcpBefore('+id+')!';
    const ending=changed && ['success','fail'].includes(dat?.s);
    const terminal=ending || (changed && dat?.s==='return');
    const guard=changed && !terminal ? line+'_if(!__basMcpChanged('+id+'),function(){' : '';
    const pad=/^[\r\n]/.test(script.slice(bodyAt,bodyAt+1))?'':line;
    patches.push({start:bodyAt,value:line+open+guard+pad});
    if (ending) {
      const body=script.slice(bodyAt,close).trim();
      const failed=dat.s==='fail';
      const args=(failed?/^fail_user\(([^\r\n]+),(true|false)\);?$/:/^success\(([^\r\n]+)\);?$/).exec(body);
      if (!args) bad('неизвестный формат сообщения результата.');
      const message='__basMcpChanged('+id+')?GLOBAL._basWorkerEndMessage:('+args[1]+')';
      patches.push({start:bodyAt,end:close,value:line+(failed?'fail_user('+message+','+args[2]+')':'success('+message+')')+eol});
    } else if (terminal) {
      const body=script.slice(bodyAt,close).trim();
      const arg=/^_function_return\(([^\r\n]+)\)$/.exec(body);
      if (!arg) bad('неизвестный формат возврата функции.');
      patches.push({start:bodyAt,end:close,value:line+'_function_return(__basMcpChanged('+id+
        ')?GLOBAL._basWorkerReturn:('+arg[1]+'))'+eol});
    }
    if (container && headers.has(id)) {
      const end=script.indexOf('section_insert',bodyAt);
      if (end<bodyAt || end>=close) bad('нет точки вставки контейнера.');
      patches.push({start:bodyAt,end,value:eol+indent+headers.get(id)});
    }
    if (changed && (container || !dat)) bad('нельзя подменять контейнер или действие без Dat.');
    patches.push({start:close,value:indent+(changed && !terminal?'})!'+line:'')+'__basMcpAfter('+id+')!'+eol});
  }
  if (editable.size) bad('неизвестный ID для подмены.');
  return splice(parsed,patches,true);
}

export function exportWorkerXml(originalText,changes) {
  if (!Array.isArray(changes)) bad('ожидался массив изменений.');
  const parsed=parse(originalText),{rows,ids,eol}=parsed,byId=new Map(rows.map(r=>[r.id,r]));
  if (reserved.test(parsed.script)) bad('для экспорта нужен исходный XML.');
  const patches=[],seen=new Set(),taken=existingJumpNames(parsed.script);
  for (const {id,mode,anchor,dat,code,comment,container,head,children,draft} of changes) {
    if (!validId(id) || seen.has(id)) bad('повторяющийся или неверный ID изменения.');
    seen.add(id);
    const update=mode==='update';
    if (!update && mode!=='before' && mode!=='after') bad('неверное положение действия.');
    const row=byId.get(anchor ?? (update?id:undefined));
    if (!row || (update ? id!==row.id || !!row.container!==!!container || !row.dat : ids.has(id))) bad('неподходящая цель изменения.');
    if (container && (typeof head!=='string' || !Array.isArray(children) || !code.startsWith(head+'section_insert') ||
        structural.test(head) || /\/\*Dat:|\]\]>|\0/.test(head))) bad('неверный шаблон контейнера.');
    if (draft) {
      const expected=nativeDraft(dat?.s,draft);
      if ((update && (!readDraft(row) || row.action!==dat.s)) || container || code!=='' || JSON.stringify(dat)!==JSON.stringify(expected.dat))
        bad('Макет должен быть пустой секцией без кода.');
    }
    if (!dat || typeof dat.s!=='string' || !dat.s || (!draft && dat.s==='custom') || !Array.isArray(dat.d) ||
        typeof code!=='string' || (!draft && !code.trim()) || (!container && (structural.test(code) || /\/\*Dat:/.test(code))) || /\]\]>|\0/.test(code) ||
        reserved.test(code) || (comment!==undefined && (typeof comment!=='string' || comment.includes('\0'))))
      bad('недопустимый формат нативного действия.');
    const {indent}=row,line=eol+indent;
    const tag='/*Dat:'+Buffer.from(JSON.stringify(dat),'utf8').toString('base64')+'*/';
    let content=update && container ? head : code;
    if (container && !update) {
      content=scopeLoopJumps(content,id,taken);
      const copies=new Set(children);
      content=content.replace(/^([ \t]*section_start\s*\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*,\s*)(\d+)(\s*\)\s*!)/gm,
        (_,prefix,old,post)=>{
          if (!copies.delete(+old)) bad('неизвестный дочерний блок.');
          let next=1+(id+ids.size)%maxId;
          while(ids.has(next) || changes.some(c=>c.id===next)) next=1+next%maxId;
          ids.add(next);
          return prefix+next+post;
        });
      if (copies.size) bad('нет дочернего блока в шаблоне.');
    }
    const body=draft?tag:tag+line+content.trim().split(/\r\n?|\n/).join(line);
    const fields=update?{...row.metadata}:{};
    if (draft) {
      fields.e=true;
      if (draft.color) fields.c=draft.color;
      else delete fields.c;
      if (draft.favorite) fields.fav=true;
      else delete fields.fav;
    }
    if (comment!==undefined) {
      if (comment) fields.n=comment;
      else delete fields.n;
    }
    if (update) {
      if (draft || comment!==undefined) patches.push({start:row.labelAt,end:row.labelEnd,value:encodeLabel(fields)});
      const end=container ? parsed.script.indexOf('section_insert',row.bodyAt) : row.close;
      if (end<row.bodyAt || end>row.close) bad('неверный заголовок контейнера.');
      patches.push({start:row.headerEnd,end,value:line+body+eol+(container ? indent : '')});
    } else {
      const before=mode==='before';
      const block='section_start('+encodeLabel(fields)+', '+id+')!'+line+body+line+'section_end()!';
      patches.push({start:before?row.at:row.end,value:before ? indent+block+eol+eol : eol+line+block});
    }
  }
  if (!patches.length) return originalText;
  return splice(parsed,patches);
}
