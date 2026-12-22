// The OS clipboard is shared. Only enable this fixture in a dedicated
// test desktop. Never forward arbitrary current clipboard content.
function demoText(value) {
  if(typeof value !== "string" || !/^[a-zA-Z0-9\u0400-\u04ff][a-zA-Z0-9\u0400-\u04ff .,!_?-]{0,119}$/.test(value) ||
     /[\r\n]|password|secret|token|cookie|bearer/i.test(value)) throw Error("Expected plain sample text");
  return value;
}
function writeSample(value) {
  var t=Number(thread_number()),p=Number(_get_application_process_id());
  if(!(t>0 && p>0)) throw Error("Invalid clipboard test worker");
  var payload="BAS QA "+p+"-"+t+"-"+new Date().getTime()+" "+value;
  GLOBAL._basClipboard=null;
  _set_clipboard(false,"text/plain",payload);
  GLOBAL._basClipboard={thread:t,pid:p,payload:payload,value:value};
}
function readSample() {
  var s=GLOBAL._basClipboard;
  GLOBAL._basClipboard=null;
  if(!s || s.thread !== Number(thread_number()) || s.pid !== Number(_get_application_process_id()) ||
     _get_clipboard(false,"text/plain") !== s.payload)
    throw Error("Clipboard sample missing or replaced");
  return s.value;
}

export function clipboardForm(action) {
  const write=action==='clipboard_setclipboard';
  const fields=[write?{id:'Value',type:'constr',class:'string',classes:['string'],data:'Demo',required:true}:
    {id:'Save',type:'var',data:'CLIPBOARD_CONTENT',required:true},
    {id:'MimeType',type:'constr',class:'string',classes:['string'],data:'text/plain',literalChoices:['text/plain'],required:true},
    {id:'Check',type:'check',data:false,literalChoices:[false]}];
  const body=write?'('+writeSample.toString()+')(('+demoText.toString()+')({{Value}}));':
    '{{Save}}=('+readSample.toString()+')();';
  return {module:'Clipboard',action,requiresModule:true,localClipboard:true,fields,
    code:'if({{Check}} !== false || {{MimeType}} !== "text/plain") throw Error("Invalid clipboard format");\n'+
      '_ThreadSync.semaphore("BAS_MCP_CLIPBOARD",1,{interval:100,timeout:10},function(){\n'+body+'\n})!'};
}
export function validateClipboard(form,f) {
  if(form.localClipboard && form.action==='clipboard_setclipboard') demoText(f.Value);
}
