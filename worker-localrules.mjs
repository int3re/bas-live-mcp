// BAS 31.3.4, one-shot browser fixtures on an exact loopback URL.
// Match the same literal in the running browser and the exported toolbox filter.
export const ruleSite='http://127.0.0.1:18126/bas-mcp/';
export const ruleDigests={
  redirectrequests:'dUE6kDDh0QlWZ17eLzHqNMjNPy3c5j-aFoHxwb8f5Vo',
  replacerequestcontent:'xmQ7kABP1N8bcemK9KKqBxyNX9kQWw1TdOwGUakz2AE',
  replaceresponsecontent:'i4-e8z19PTpxaRYMHgJVxJVbEnL4e4hGgCvX5nGQTzY'
};
const specs={
  redirectrequests:['start','GET','_redirect_requests','REQUEST_REDIRECT'],
  replacerequestcontent:['input','POST','_replace_request_content','REQUEST_MODIFY'],
  replaceresponsecontent:['output','GET','_replace_response_content','RESPONSE_MODIFY']
};
function localValue(value,prefix) {
  if(typeof value !== "string" || value.indexOf(prefix) !== 0 ||
     !/^[a-zA-Z0-9_-]{1,48}$/.test(value.slice(prefix.length)) || /[\r\n]/.test(value))
    throw Error("Use a local BAS fixture name (letters, digits, underscore or hyphen)");
  return value;
}
const prefix=action=>action==='redirectrequests'?ruleSite+'page/':'';
export function ruleForm(action) {
  const [route,method,command,suffix]=specs[action];
  const address=ruleSite+route;
  const filter='{or:false,data:[{match:true,type:"Equals",value:'+JSON.stringify(address)+'}],methods:"'+method+'"}';
  const content=route==='start'?'':',{or:false,data:[]}';
  return {action,module:'BAS',reviewedBrowser:true,localRule:true,fields:[
    {id:'newValue',type:'constr',class:'string',classes:['string'],data:prefix(action)+'demo',
      literalText:true,required:true,label:method+' '+address+' · 1 раз. '+(prefix(action)||'')+'[A-Za-z0-9_-], 1–48 символов.'},
    {id:'Save',type:'var',data:'REPLACEMENT_ID_'+suffix,required:true}
  ],code:'/*Browser*/\n'+command+'('+filter+content+',{mode:"all",new_value:('+
    localValue.toString()+')({{newValue}},'+JSON.stringify(prefix(action))+')},1)!\n{{Save}} = _result();'};
}

export function validateRule(form,f,dat) {
  if(!form.localRule) return;
  const [route,method]=specs[form.action];
  localValue(f.newValue,prefix(form.action));
  const add=(id,type,data,mode)=>dat.d.push({id,type,data,is_def:false,...(mode?{class:mode}:{})});
  add('urlFilters','filter',[{match:true,type:'Equals',value:{class:'string',data:ruleSite+route}}]);
  if(route!=='start') add('contentFilters','filter',[]);
  add('replaceMode','select','all');
  add('methods','constr',method,'string');
  add('limit','constr','1','int');
  // Toolbox defaults are empty, even when the caller uses our example.
  for(const field of dat.d) if(field.id==='newValue') field.is_def=false;
}
