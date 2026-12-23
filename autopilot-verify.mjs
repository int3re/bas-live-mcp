// Read the actual saved candidate in a fresh process. This verifier never
// calls the planner, native compiler or exporter and accepts no "passed" flag.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectWorkerXml} from './worker-xml.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
export function verifyCandidate(original,output,items) {
  const a=inspectWorkerXml(original), b=inspectWorkerXml(output);
  assert.equal(a.prefix,b.prefix);
  assert.equal(a.suffix,b.suffix);
  const old=new Map(a.rows.map(r=>[r.id,r]));
  const actual=new Map(b.rows.map((r,i)=>[r.id,{r,i}]));
  const additions=new Set(items.filter(p=>p.kind!=='selector').map(p=>p.id));
  const edits=[], keys=new Set();
  assert.equal(b.rows.length,a.rows.length+additions.size);
  for (const p of items) {
    const {id,anchor,kind}=p;
    const source=old.get(anchor), {r,i}=actual.get(id);
    assert.ok(source && p.enabled && !keys.has(p.key));
    assert.equal(p.key,kind+'-'+anchor);
    keys.add(p.key);
    assert.equal(r.parentId,source.parentId);
    assert.equal(r.functionId,source.functionId);
    assert.equal(r.container,false);
    if (kind==='selector') {
      assert.equal(id,anchor);
      assert.equal(source.dat.p.css,p.from);
      assert.notEqual(p.from,p.to);
      assert.deepEqual(r.dat,{...source.dat,p:{...source.dat.p,css:p.to}});
      const assignment=/^((?:\/\*Browser\*\/\s*)?(?:var\s+)?_SELECTOR\s*=\s*)("(?:\\.|[^"\\])*")(\s*;[\s\S]*)$/;
      const before=assignment.exec(source.code),after=assignment.exec(r.code);
      assert.equal(JSON.parse(before[2]),p.from);
      assert.equal(JSON.parse(after[2]),p.to);
      assert.equal(before[1],after[1]);
      assert.equal(before[3],after[3]);
      edits.push([r.headerEnd,r.close,a.script.slice(source.headerEnd,source.close)]);
      continue;
    }
    assert.ok(!a.ids.has(id) && !r.metadata.e && !r.dat.role);
    let next=i+1;
    while (additions.has(b.rows[next]?.id)) next++;
    assert.equal(b.rows[next]?.id,anchor);
    if (kind==='log') {
      const expected='[BAS] '+(/^[\w\u0400-\u04ff]{1,80}$/.test(source.functionName)?source.functionName:'function '+source.functionId);
      assert.equal(r.action,'log');
      assert.equal(source.parentId,source.functionId);
      assert.equal(r.dat.d.length,1);
      assert.equal(r.dat.d[0].id,'LogText');
      assert.equal(r.dat.d[0].data,expected);
      assert.equal(r.code,'log('+JSON.stringify(expected)+')');
    } else {
      assert.equal(kind,'wait');
      assert.equal(r.action,'waitelement');
      assert.equal(r.dat.d.find(x=>x.id==='Check')?.data,true);
      const css=actual.get(anchor).r.dat.p.css;
      assert.equal(r.dat.p.css,css);
      const match=/^\/\*Browser\*\/\s*_SELECTOR\s*=\s*("(?:\\.|[^"\\])*");([\s\S]*)$/.exec(r.code);
      assert.equal(JSON.parse(match[1]),css);
      assert.equal(match[2].replace(/\s/g,''),'_if(true,function(){wait_element_visible(_SELECTOR)!})!_if(!true,function(){wait_element(_SELECTOR)!})!');
    }
    assert.equal(b.script.slice(r.end,r.end+b.eol.length*2),b.eol.repeat(2));
    edits.push([r.at,r.end+b.eol.length*2,'']);
  }
  // Remove only verified additions and restore only the original selector
  // bodies. Compare the entire remaining script, including non-action code.
  let cursor=0,restored='';
  for (const [start,end,value] of edits.sort((x,y)=>x[0]-y[0])) {
    assert.ok(cursor<=start);
    restored+=b.script.slice(cursor,start)+value;
    cursor=end;
  }
  assert.equal(hash(restored+b.script.slice(cursor)),hash(a.script));
  return {verified:true,sourceHash:hash(original),outputHash:hash(output),changes:items.length,actions:b.rows.length};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const [original,output,proof]=await Promise.all(process.argv.slice(2,5).map(f=>readFile(f,'utf8')));
    process.stdout.write(JSON.stringify({...verifyCandidate(original,output,JSON.parse(proof)),pid:process.pid}));
  } catch { process.exitCode=1; }
}
