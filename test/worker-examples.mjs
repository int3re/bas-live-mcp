import {catalogSchema,workerSchema,compile} from '../worker-project.mjs';
import {installed,projectFormsForModules,projectFunctionForms,compileTemplate} from '../worker-templates.mjs';
import {withDemoDatabase} from '../worker-databaseforms.mjs';
import {demoFunctions} from '../worker-functionforms.mjs';
import {parseWorkerXml} from '../worker-xml.mjs';
import {samplePem} from './worker-public-key.mjs';

// Serialization fixtures only. Do not execute this catalog against a real project.
export const outputExamples={
  Checksum_RSAEncrypt:{key:samplePem,data:'Sample'},
  httpclientdownload:{File:'data/output/mcp-dl-sample.txt'},
  filesystem_copyfile:{Value:'data/output/source.txt',ValueDest:'data/output/mcp-job/mcp-copy.txt'},
  filesystem_movefile:{Value:'data/output/mcp-job/mcp-copy.txt',ValueDest:'data/output/mcp-job/mcp-done.txt'},
  filesystem_removefile:{Value:'data/output/mcp-job/mcp-done.txt'},
  Archive_ArchiveFiles:{File1:'data/output/mcp-job/mcp-copy.txt',DestinationPath:'data/output/mcp-files.zip'},
  Archive_ArchiveFolder:{FolderPath:'data/output/mcp-job',DestinationPath:'data/output/mcp-folder.zip'},
  Archive_Unpack:{ArchivePath:'data/output/mcp-files.zip',DestinationPath:'data/output/mcp-extracted'},
  filesystem_createdir:{Value:'data/output'},
  filesystem_writefile:{File:'data/output/report.txt',Value:'row 1'},
  filesystem_list_to_file:{File:'data/output/report.csv',Save:'ROWS'},
  filesystem_search:{Folder:'data/output',Mask:'*.txt',Save:'FOUND'}
};

export async function examplesForCatalog(demo) {
  const xml=withDemoDatabase(demo
    .replace('<ModulesMetaJson>{','<ModulesMetaJson>{&quot;InMail&quot;: true,&quot;SmtpClient&quot;: true,')
    .replace(/&quot;(Excel|Checksum|Archive|SQL|FTP|MailDeprecated)&quot;: false/g,'&quot;$1&quot;: true')
    .replace('section_start("",100)!',()=>demoFunctions()+'\n_call(_on_start, null)!\nsection_start("",100)!'),'0123456789abcdef');
  const templates=[...projectFormsForModules(xml,await installed(),true,true),...await projectFunctionForms(xml,parseWorkerXml(xml))];
  const summary=await catalogSchema();
  // The terminal return belongs to the existing function and can only be updated in place.
  const actions=[...summary.actions,...summary.moduleForms,...summary.projectRequired.filter(id=>id!=='return')];
  const direct=new Set(workerSchema().actions);
  const examples=actions.map(action=>{
    const form=direct.has(action)?workerSchema({action}):templates.find(t=>t.action===action);
    if (!form) throw Error('Missing fixture form for '+action);
    const fields=Object.fromEntries(form.fields.filter(f=>(f.type==='var' || f.required) && !f.data).map(f=>
      [f.id,f.dataFile?'data/input.'+f.dataFile[0]:f.type==='var'?'FIELD':['int','expression'].includes(f.class)?'1':'title']));
    if (action==='foreach') fields.ForArray='[[LIST]]';
    Object.assign(fields,outputExamples[action]);
    for (const def of form.fields) if (def.pureName) fields[def.id]='MCP_EXAMPLE';
    if (form.fields.some(f=>f.workbook)) fields.FilePath='data/output/example.xlsx';
    if (form.fields.some(f=>f.outputBook)) {
      const sample={SheetIndexOrName:0,SheetName:'Sheet2',NewSheetName:'Sheet3',SheetIndex:0,NewSheetIndex:1,
        RowIndex:0,ColumnIndexOrName:0,CellAddress:'A1',FromCell:'A1',ToCell:'B2',Data:'Demo',
        FromRow:0,StyleName:'bold',StyleValue:'true',Styles:'{"bold":true}',Width:12,Height:16};
      for (const f of form.fields) if (Object.hasOwn(sample,f.id)) fields[f.id]=sample[f.id];
    }
    if (form.fields.some(f=>f.generatedBook)) fields.FilePath='data/output/mcp-example.xlsx';
    if (action==='Excel_DeleteRows') fields.ToRow=0;
    if (action==='Excel_ConvertFromJSON') fields.Data='{"sheets":[{"name":"Sheet1","data":[["Demo",2]]}]}';
    if (action==='Excel_SetFormulaToCell') fields.Formula='(2+3)*4';
    const url='https://example.test/';
    if (action==='load') fields.LoadUrl=url;
    if (action==='addtab') fields.Url=url;
    if (['httpclientget','httpclientpost','httpclientdownload'].includes(action)) fields.Value=url;
    const body=form.body?[{action:'log',fields:{LogText:'example'}}]:undefined;
    return {action,fields,body};
  });
  return {xml,templates,examples};
}

// Generate a second legal value for as many typed forms as possible. These
// samples belong only before the elapsed boundary in the one-shot test.
export function changedExample(item,templates,thread) {
  const {action,fields,body}=item;
  const direct=workerSchema().actions.includes(action);
  const form=direct?workerSchema({action}):templates.find(t=>t.action===action);
  const build=input=>direct?compile(action,input).dat:compileTemplate(form,input,body).dat;
  const original=build(fields);
  const dir='data/output/mcp-job'+thread;
  const book={FilePath:'data/output/mcp-book'+thread+'.xlsx'};
  const zip='data/output/mcp-files'+thread+'.zip';
  const group={GroupId:'[[GROUP_'+thread+']]'};
  const chosen={
    openfile:{Value:dir+'/mcp-input.txt'},dragfile:{Value:dir+'/mcp-drag.txt'},
    disablerules:{ids:'[[OTHER_MASK_'+thread+']]'},
    browsersettings:{MaxFPS:thread===1?15:60},
    timezones_ip_info:{Value:thread===1?'1.1.1.1':'8.8.4.4'},
    timezones_set_timezone_and_geolocation_by_ip:{Value:thread===1?'1.1.1.1':'8.8.4.4'},
    timezones_set_geolocation:{Latitude:thread===1?'51.5074':'-33.8688'},
    user_notification_web_interface_eval:{Code:thread===1?'performance.mark("BAS_ready")':'performance.mark("BAS_render")'},
    smtp_set_settings:{Port:14525},
    emailsettings:{Port:14143},
    emailpull:{Value:'[[OTHER_ID_'+thread+']]'},
    emailremove:{Value:'[[OTHER_ID_'+thread+']]'},
    InMail_Configure:{connectTimeout:10+thread},
    InMail_DelMessages:{uids:'[[OTHER_UID_'+thread+']]'},
    InMail_DelFlags:{uids:'[[OTHER_UID_'+thread+']]'},
    foreach:{ForArray:'[[ITEMS_'+thread+']]'},
    filesystem_createdir:{Value:'data'},
    filesystem_removefile:{Value:dir+'/mcp-done.txt'},
    filesystem_movefile:{Value:dir+'/mcp-copy.txt',ValueDest:dir+'/mcp-done.txt'},
    Archive_Unpack:{ArchivePath:zip},
    Archive_ArchiveFolder:{DestinationPath:zip},
    Archive_ArchiveFiles:{DestinationPath:zip},
    Excel_CreateFile:book,Excel_CloseFile:book,Excel_ConvertFromJSON:book,
    FTP_Upload:{FilePath:'in/note'+thread+'.txt'},
    SQL_Setup:{timeout:String(300+thread)},
    SQL_UpdateRecord:{values:'value=updated'+thread},
    SQL_DeleteRecord:{where:'id = '+(1+thread)},
    SQL_Insert:{data:JSON.stringify([{value:'row'+thread}])},
    Database_DeleteGroup:group,Database_DeleteRecords:group,
    Database_DeleteOneRecord:{RecordId:'[[RECORD_'+thread+']]'},
    SQL_InsertRecord:{data:JSON.stringify({value:'row'+thread})},
    ResourceAddElement:{Data:'thread '+thread},
    Database_CreateGroup:{Name:'Group '+thread},
    FTP_WriteFile:{Value:'worker'+thread},
    httpclientdownload:{File:'data/output/mcp-dl-sample-'+thread+'.txt'},
    asyncfunction_call:{FunctionName:'BasDemoTwo'},asyncfunction_stop:{ThreadId:'[[SECOND_TASK]]'},
    executefunctioninseveralthreads:{FunctionName:'BasDemoTwo'},
    executefunction:{FunctionName:'BasDemoTwo'}
  };
  const candidates=chosen[action]?[chosen[action]]:[];
  for (const f of form.fields) {
    const options=f.literalChoices || (f.type==='select'?f.choices.map(o=>o.value):
      f.type==='check'?[true,false]:f.type==='var'?['DEMO_'+thread]:
      f.class==='int' || f.class==='expression'?[String(thread+2),String(thread+10)]:
      ['Demo'+thread,'https://example.test/worker-'+thread,'out/example'+thread+'.txt','data/output/example'+thread+'.txt']);
    for (const v of options) candidates.push({[f.id]:v});
  }
  for (const patch of candidates) {
    const updated={...fields,...patch};
    let dat;
    try {dat=build(updated);} catch {continue;}
    if (JSON.stringify(dat)===JSON.stringify(original)) continue;
    return {fields:updated,dat,changed:true};
  }
  return {fields,dat:original,changed:false};
}
