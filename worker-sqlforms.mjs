// An isolated SQLite :memory: connection. No account, external server,
// filesystem path, SQL expression or arbitrary statement comes from a worker.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const reviewed={
  SQL_Setup:'RT6wNYWTNyGQD9b1WHijyrb78kfSvt_sEIB-q0OetQU',
  SQL_Query:'rxzEQEXhXFdICpxUduZJOActxWKRuavvi0UZveXxCM0',
  SQL_CountRecords:'feI1GBVFEVbPAYLPKoC4BLNkEZ4LVCvFojGAwpQ8ql4',
  SQL_SelectRecord:'RHeq30kzzOI_ITlo3uFMRi3mrmgZopkgMR0oPqhPChA',
  SQL_SelectRecords:'BzAOGbX_TlafLnzVsXbAZGdeTzPzkDAD8UjDTnz3kmo',
  SQL_UpdateRecord:'0QpTlJ6z6r1aHGtsxrST3fqVd01uyD_HDox1vOYSkiQ',
  SQL_UpdateRecords:'oe0dJY5p4LVE857T1K575m11GCPEHBnAvZHECaJA2FU',
  SQL_DeleteRecord:'3uc3TQLvomIQM1M3vqr3XmMz21LC7PsHIPT251bA7iQ',
  SQL_DeleteRecords:'VOur2j3SadG3pAJE6DaDnWITneJLg8jFOx7NtunYdW8',
  SQL_InsertRecord:'kTtMNRraPAe6kAH9_Vf4x8Cgp1sVKeDiQBx-kr6WSTQ',
  SQL_Insert:'5CHoQi7lCAGBmbRbsJeM400wLZLmYAXyi8DKWAdLlfI',
  SQL_Close:'vefZUBxcdpjDVDHqyOueZJUSJr5vP7riFICkuth5coA',
  SQL_Debug:'4WwJD5C-4doItX76NJvZtyrWi0mLs0lbyIP0ROq9w0g'
};
const engine='oqS0NVkKO5GJ3RNSVp67-tLOOX6gddIWoGp-T9Ig9Gw';
const str=(id,data)=>({id,type:'constr',data,class:'string',classes:['string'],required:!!data});
const choice=(id,...values)=>({...str(id,values[0]),literalChoices:values});
const numeric=(id,n)=>({id,type:'constr',data:String(n),class:'int',classes:['int'],required:true});
const save=data=>({id:'Save',type:'var',data,required:true});
const check={id:'Check',type:'check',data:false,literalChoices:[false]};
const table=choice('table','mcp_items');
const queryOptions=[
  'CREATE TABLE IF NOT EXISTS mcp_items (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL)',
  'SELECT id, value FROM mcp_items ORDER BY id LIMIT 1000',
  'SELECT COUNT(*) AS total FROM mcp_items'
];
const format=choice('data_format','Object list','2D list','CSV list');
const where=str('where',''),single=str('where','id = 1'),many=str('where','id >= 1');
const select=[table,where,check,choice('included_columns',''),choice('excluded_columns',''),
  choice('order_column','id'),choice('order_direction','ascending','descending'),numeric('offset',0)];
const update=[str('values','value=updated'),{...check,id:'Check2'},choice('fields','')];
const fields={
  SQL_Setup:[choice('dialect','sqlite'),choice('storage',':memory:'),numeric('timeout',300)],
  SQL_Query:[choice('query',...queryOptions),check,save('SQL_RESULT'),format],
  SQL_CountRecords:[table,where,check,save('SQL_COUNT')],
  SQL_SelectRecord:[...select,save('SQL_ROW'),choice('data_format','Object','List','CSV')],
  SQL_SelectRecords:[...select,numeric('limit',100),save('SQL_ROWS'),format],
  SQL_UpdateRecord:[table,single,check,...update],
  SQL_UpdateRecords:[table,many,check,...update,numeric('limit',100)],
  SQL_DeleteRecord:[table,single,check],
  SQL_DeleteRecords:[table,many,check,numeric('limit',100)],
  SQL_InsertRecord:[table,choice('fields',''),str('data','{"value":"sample"}'),check,choice('idFieldName','id'),save('SQL_ID')],
  SQL_Insert:[table,choice('fields',''),str('data','[{"value":"sample"}]'),check],
  SQL_Debug:[choice('enable','false','true')],
  SQL_Close:[]
};

// Also compiled in the BAS project. Validate all dynamic values immediately
// before invoking the installed module. Only plain JSON rows are accepted.
function validate(action,f,options) {
  function expect(ok) { if (!ok) throw Error("Expected local SQLite demo values"); }
  function text(value) {
    expect(typeof value==="string" && /^[a-zA-Z0-9\u0400-\u04ff _.-]{1,120}$/.test(value) &&
      !/[\n\r]|password|credential|cookie|secret|token|authorization|пароль|токен/i.test(value));
  }
  function number(n,min,max) {expect(typeof n==="number" && n===Math.floor(n) && n>=min && n<=max);}
  for (var k in options) if (Object.prototype.hasOwnProperty.call(options,k))
    expect(options[k].indexOf(f[k])>=0);
  if (action==="SQL_Setup") number(f.timeout,30,3600);
  if ("offset" in f) number(f.offset,0,100000);
  if ("limit" in f) number(f.limit,1,1000);
  if ("where" in f) {
    expect(typeof f.where==="string" && !/[\r\n]/.test(f.where));
    if (action==="SQL_DeleteRecord" || action==="SQL_UpdateRecord") expect(/^id = [1-9][0-9]{0,8}$/.test(f.where));
    else if (f.where!=="" || action==="SQL_UpdateRecords" || action==="SQL_DeleteRecords")
      expect(/^id (=|>=|<=|>|<) [1-9][0-9]{0,8}$/.test(f.where));
  }
  if ("data" in f) {
    expect(typeof f.data==="string" && f.data.length<=16384);
    var rows=JSON.parse(f.data);
    if (action==="SQL_InsertRecord") rows=[rows];
    expect(Array.isArray(rows) && rows.length>=1 && rows.length<=100);
    for (var i=0;i<rows.length;i++) {
      var row=rows[i];
      expect(row && typeof row==="object" && !Array.isArray(row) &&
        Object.keys(row).length===1 && Object.prototype.hasOwnProperty.call(row,"value"));
      text(row.value);
    }
  }
  if ("values" in f) {
    expect(typeof f.values==="string" && f.values.slice(0,6)==="value=");
    text(f.values.slice(6));
  }
}
function ownConnection(setup) {
  var conf=_SQL_CONFIG, worker=GLOBAL._basSqlMemory;
  if (setup) {
    if (worker || !conf || !conf.data || conf.data.dialect) throw Error("Already configured SQL connection");
    GLOBAL._basSqlMemory={id:conf.id,thread:thread_number()};
  } else {
    if (!worker || worker.id!==conf.id || worker.thread!==thread_number() ||
        conf.data.dialect!=="sqlite" || conf.data.storage!==":memory:" || conf.data.host ||
        conf.data.database || conf.data.dialectOptions) throw Error("Use SQL_Setup for this worker first");
  }
}
function optionsFor(defs) {
  return Object.fromEntries(defs.filter(d=>d.literalChoices).map(d=>[d.id,d.literalChoices]));
}
export function validateSql(form,f) {
  if (form.memorySql) validate(form.action,f,optionsFor(form.fields));
}
function render(action,source) {
  const defs=fields[action];
  const args=defs.filter(d=>d.type!=='var').map(d=>d.id+':{{'+d.id+'}}').join(',');
  const prefix='('+validate.toString()+')('+JSON.stringify(action)+',{'+args+'},'+JSON.stringify(optionsFor(defs))+');\n'+
    '('+ownConnection.toString()+')('+(action==='SQL_Setup')+');\n';
  if (action==='SQL_Setup') return prefix+'SQL_Setup({{dialect}},"","","","","",{{storage}},"",{{timeout}},"");';
  const map={parameterize:'Check',variable:'Save',convert:action.startsWith('SQL_Insert')?'Check':'Check2'};
  const body=source.replaceAll('<%= timeout_value() || 60000 %>','60000')
    .replaceAll('<% if(idFieldName!==\'""\'){ %>','').replaceAll('<% } %>','')
    .replace(/<%= data_format==[^%]+%>/,'({{data_format}}=="CSV"?"CSV list":({{data_format}}=="List"?"2D list":"Object list"))')
    .replace(/<%= (\w+) %>/g,(_,name)=>'{{'+(map[name]||name)+'}}');
  return prefix+body+(action==='SQL_Close'?'\n_SQL_CONFIG.data.dialect="";\n_SQL_CONFIG.debug=false;\nGLOBAL._basSqlMemory=null;':'');
}

const normalize=s=>s.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
const digest=s=>createHash('sha256').update(s).digest('base64url');
export async function sqlForms(root) {
  const dir=join(root,'modules','SQL');
  async function read(name) {
    if (!/^[\w.-]+\.(js|json)$/.test(name)) throw Error('Invalid SQL template path');
    const file=join(dir,name),stat=await lstat(file);
    if (!stat.isFile() || stat.size>5000000) throw Error('Invalid SQL template file');
    return normalize(await readFile(file,'utf8'));
  }
  try {
    if (!(await lstat(dir)).isDirectory()) return [];
    const {actions,embeddeddata}=JSON.parse(await read('manifest.json'));
    if (!Array.isArray(actions) || actions.length>40 || !Array.isArray(embeddeddata)) return [];
    if (digest([await read('engine.js'),...embeddeddata.flatMap(r=>[r.DataName,r.Data])].map(normalize).join('\n'))!==engine) return [];
    const forms=[];
    for (const [action,hash] of Object.entries(reviewed)) {
      const match=actions.filter(a=>a.name===action);
      if (match.length!==1 || match[0].code?.length!==1) continue;
      const a=match[0],parts=await Promise.all([a.interface,a.select,a.code[0].file].map(read)).catch(()=>null);
      if (!parts || digest([action,...parts].join('\n'))!==hash) continue;
      const code=render(action,parts[2]);
      if (/<%|%>/.test(code)) continue;
      forms.push({action,module:'SQL',memorySql:true,requiresModule:true,trustedCall:true,code,fields:structuredClone(fields[action])});
    }
    return forms;
  } catch {return [];}
}
