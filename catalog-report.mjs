// Read only the compact result files of a local catalog test. No XML, worker
// tokens, paths, PIDs or free-form values are copied to the public CSV.
import assert from 'node:assert/strict';
import {readFile,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const [name,runPid,exePid]=process.argv.slice(2);
assert.match(name,/^exe-[a-f0-9]{8}$/);
const base=fileURLToPath(new URL('.',import.meta.url));
const dir=join(base,'.lab',name);
const ids=(await readFile(join(base,'catalog','native-31.5.0-572.txt'),'utf8')).trim().split(/\r?\n/);
assert.equal(ids.length,572);
assert.equal(new Set(ids).size,572);
const totals={fields:405,comment:20,body:4,updateOnly:1,layout:142};
const columns=[];
for(const [mode,pid] of [['run',runPid],['exe',exePid]]){
  assert.match(pid,/^[1-9]\d{0,9}$/);
  const path=join(dir,mode+'-'+pid+'.json');
  assert.equal(await realpath(path),path);
  const result=JSON.parse(await readFile(path,'utf8'));
  assert.equal(result.length,2);
  for(const [index,{summary,rows,version,ids:ops}] of result.entries()){
    const thread=index+1;
    assert.equal(version,16);
    assert.equal(new Set(ops).size,572);
    assert.deepEqual(summary,{pid:Number(pid),thread,layouts:572,operations:572,...totals,executedValue:671*thread});
    assert.deepEqual(rows.map(r=>r.action),ids);
    assert.ok(rows.every(r=>r.layout===true && Number.isSafeInteger(r.layoutId)));
    assert.equal(new Set(rows.map(r=>r.layoutId)).size,572);
    for(const [status,n] of Object.entries(totals))
      assert.equal(rows.filter(row=>row.status===status).length,n);
    columns.push(rows.map(row=>row.status));
  }
}
console.log('action,run_thread_1,run_thread_2,exe_thread_1,exe_thread_2');
for(const [i,id] of ids.entries()){
  assert.match(id,/^[a-zA-Z_]\w*$/);
  console.log([id,...columns.map(column=>column[i])].join(','));
}
