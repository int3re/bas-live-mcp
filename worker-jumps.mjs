// Native jumps belong to a single flat loop body. BAS uses a project-wide
// label table, so names are qualified only when a copy receives its XML ID.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {typedControls} from './worker-forms.mjs';

export const jumpTemplates=['goto','goto_code','label','label_code'];
const digest=source=>createHash('sha256').update(source).digest('base64url');
const normalize=s=>s.trim().split('\n').map(l=>l.trim()).join('\n');

export async function verifiedJumps(root,templates,html) {
  const declarations=jumpTemplates.map(key=>templates.get(key));
  if (!declarations.every(Boolean) ||
      digest(declarations.join('\n'))!=='yDXK-hlGQubwoi9VBrSur0voIrj4QdywRaok1-5aPoc') return false;
  const start=html.indexOf('State == "label"');
  const stop=html.indexOf('}else if(State == "sleep")',start);
  if (start<0 || stop<=start ||
      digest(normalize(html.slice(start,stop)))!=='GyVngE_OE9CjFKkxjZqUFklyEw9OgWIo0ffkkbOmc10') return false;
  try {
    // updategotos.js rewrites a same-parent _goto with offset 0 and
    // an empty list of intermediate labels. No parent stack is traversed.
    const file=join(root,'html','scenario','updategotos.js');
    const info=await lstat(file);
    if (!info.isFile() || info.size>100000) return false;
    return digest(normalize(await readFile(file,'utf8')))==='G40KmIh-Dhb1WWCnkzDw91RLdtOHFTgtPxkHs9v5nAY';
  } catch {return false;}
}

export const jumpFields={
  goto:{id:'LabelName',type:'text',required:true,data:''},
  label:{id:'Label',type:'constr',class:'string',classes:['string'],required:true,data:''}
};
const labelName=/^[a-zA-Z0-9а-яА-Я_ ]{1,64}$/;
const statement=(action,name)=>action==='goto' ?
  '_long_goto('+JSON.stringify(name)+', 0, [])!' : '_set_goto_label('+JSON.stringify(name)+')!';

export function jumpBlock(action,fields) {
  const def=jumpFields[action];
  const {dat,f}=typedControls(action,[def],fields);
  const name=f[def.id];
  if (typeof name!=='string' || name.trim()!==name || !labelName.test(name) ||
      /^_internal_/i.test(name) || Object.hasOwn(Object.prototype,name))
    throw Error('Укажите буквальное имя метки из 1–64 букв, цифр, пробелов или подчёркиваний.');
  return {dat,code:statement(action,name),jump:name};
}

// Each goto is unconditional and the body is a flat list. Check even the
// unreachable blocks, then build the live schedule without any runtime
// labels, jumps, addresses or callbacks supplied by a worker.
export function bodySchedule(blocks) {
  const labels=new Map(),jumps=new Map();
  for (const [index,block] of blocks.entries()) {
    if (!block.jump) continue;
    const map=block.dat.s==='label'?labels:jumps;
    if (map.has(block.jump)) throw Error('Повторная метка или переход в одном теле цикла.');
    map.set(block.jump,index);
  }
  if (labels.size!==jumps.size || [...jumps].some(([name,i])=>!(labels.get(name)>i)))
    throw Error('Для каждого goto нужна одна парная label ниже в том же теле цикла.');
  const ops=[];
  for (let i=0;i<blocks.length;i++) {
    const block=blocks[i];
    if (!block.jump) ops.push(block.op);
    else if (block.dat.s==='goto') i=labels.get(block.jump);
  }
  // Jumping straight to the end still consumes this loop iteration.
  return ops.length?ops:[{action:'continue',f:{}}];
}

export function existingJumpNames(script) {
  const names=new Set();
  // Reserve destinations as well as definitions, so an unmatched project
  // goto can never acquire a newly inserted label as its destination.
  const calls=/\b_(?:(?:long_|fast_)?goto|set_goto_label)\s*\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g;
  for (const [,literal] of script.matchAll(calls)) {
    try {
      const quoted=literal[0]==="'" ? '"'+literal.slice(1,-1)+'"' : literal;
      names.add(JSON.parse(quoted).toUpperCase());
    } catch { /* BAS native label names are JSON strings. */ }
  }
  return names;
}

export function scopeLoopJumps(content,id,taken) {
  if (!content.includes('_long_goto(') && !content.includes('_set_goto_label(')) return content;
  const scoped=new Map();
  const children=/^\/\*Dat:([a-zA-Z0-9+/]+={0,2})\*\/\n(_(?:long_goto|set_goto_label)\([^\r\n]*\)!)$/gm;
  return content.replace(children,(_,encoded,code)=>{
    const dat=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));
    const field=dat.d?.[0],name=field?.data;
    if (!Object.hasOwn(jumpFields,dat.s) || dat.d?.length!==1 || field?.id!==jumpFields[dat.s].id ||
        typeof name!=='string' || !labelName.test(name) || statement(dat.s,name)!==code)
      throw Error('Повреждён переход внутри цикла.');
    if (!scoped.has(name)) {
      const prefix='MCP_'+id+'_';
      let candidate=prefix+name,suffix=1;
      while (taken.has(candidate.toUpperCase())) candidate=prefix+(suffix++)+'_'+name;
      taken.add(candidate.toUpperCase());
      scoped.set(name,candidate);
    }
    field.data=scoped.get(name);
    const marker=Buffer.from(JSON.stringify(dat),'utf8').toString('base64');
    return '/*Dat:'+marker+'*/\n'+statement(dat.s,field.data);
  });
}
