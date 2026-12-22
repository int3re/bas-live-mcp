// BAS 31.3.4. Use only its local timezones database. The location
// controls are for testing a local page in this worker's own browser.
const field=(id,data,mode='string')=>({id,data,class:mode,classes:[mode],type:'constr',required:true,literalText:true});
const save=(id,data)=>({id,type:'var',data,required:true});
const fixed=(id,data,mode='string')=>({id,data,type:'constr',class:mode,is_def:false});
const ip='timezones_ip_info',geo='timezones_set_geolocation',zone='timezones_set_timezone_and_geolocation_by_ip';
export const regionalActions=[ip,geo,zone];
const outputs=[
  ['SaveValid','valid'],['SaveCountry','country'],['SaveCity','city'],['SaveLatitude','latitude'],
  ['SaveLongitude','longitude'],['SaveTimezone','timezone'],['SaveOffset','offset'],['SaveDstOffset','dstoffset']
];
const options={accuracy:100,altitude:null,altitudeAccuracy:null,heading:null,speed:null};
function hidden(action) {
  if(action===geo) return [fixed('GeolocationObject',JSON.stringify(options),'expression')];
  return [fixed('IpInfoMethod','database'),fixed('IpApiKey',''),{id:'FunctionName',type:'text',data:'',is_def:false},
    ...(action===zone?[fixed('ChangeWebrtcIp','false'),fixed('ChangeBrowserLanguage','false')]:[])];
}
function address(v) {
  if(typeof v !== "string" || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(v) || /[\r\n]/.test(v)) throw Error("Expected an IPv4 literal");
  var octets=v.split(".");
  for(var i=0;i<4;i++) if(Number(octets[i])>255 || String(Number(octets[i])) !== octets[i]) throw Error("Invalid IPv4 octet");
  return v;
}
function coordinate(v,max) {
  if(typeof v !== "string" || !/^-?(?:0|[1-9]\d{0,2})(?:\.\d{1,7})?$/.test(v) || /[\r\n]/.test(v) ||
     Math.abs(Number(v))>max) throw Error("Expected a decimal coordinate in range");
  return Number(v);
}
function flags(time,location) {
  if((time !== "true" && time !== "false") || (location !== "true" && location !== "false") ||
     (time==="false" && location==="false")) throw Error("Select time zone or location");
  return {time:time==="true",location:location==="true"};
}
function localPage(url) {
  if(typeof url !== "string" || !/^https?:\/\/127\.0\.0\.1(?::[0-9]{1,5})?\//i.test(url))
    throw Error("Open a local test page on 127.0.0.1 first");
}

export function regionalForm(action) {
  const base={action,module:'Timezones',regional:true,requiresModule:true};
  const page='url()!\n('+localPage.toString()+')(_result());\n';
  const position=(id,max)=>'('+coordinate.toString()+')({{'+id+'}},'+max+')';
  if(action===geo) return {...base,fields:[field('Latitude','48.8566','expression'),field('Longitude','2.3522','expression')],
    code:page+'geolocation('+position('Latitude',90)+','+position('Longitude',180)+')!\n'+
      'geolocation_object('+JSON.stringify(options)+')!\nsleep(1000)!'};
  const value=field('Value','8.8.8.8');
  const lookup='JSON.parse(native("timezones","ipinfo",('+address.toString()+')({{Value}})))';
  if(action===ip) return {...base,fields:[value,...outputs.map(([id,key])=>save(id,'IP_'+key.toUpperCase()))],
    code:'var localIpInfo='+lookup+';\n'+outputs.map(([id,key])=>'{{'+id+'}}=localIpInfo["'+key+'"];').join('\n')};
  if(action!==zone) throw Error('Unsupported regional action');
  const choice=(id,data)=>({...field(id,data),literalChoices:['true','false']});
  return {...base,fields:[value,choice('ChangeTimezone','true'),choice('ChangeGeolocation','false')],
    code:page+'GLOBAL._basRegionFlags=('+flags.toString()+')({{ChangeTimezone}},{{ChangeGeolocation}});\n'+
      'GLOBAL._basRegion='+lookup+';\n'+
      'if(!GLOBAL._basRegion.valid) throw Error("Unknown address in local database");\n'+
      '_if(GLOBAL._basRegionFlags.location,function(){\n'+
      'geolocation(GLOBAL._basRegion.latitude,GLOBAL._basRegion.longitude)!\n})!\n'+
      '_if(GLOBAL._basRegionFlags.time,function(){\n'+
      '_settings({Timezone:String(-GLOBAL._basRegion.offset),TimezoneName:GLOBAL._basRegion.timezone})!\n})!\n'+
      'GLOBAL._basRegion=null;\nGLOBAL._basRegionFlags=null;\nsleep(1000)!'};
}
export function validateRegion(form,f,dat) {
  if(!form.regional) return;
  if(form.action===geo) {
    coordinate(f.Latitude,90);
    coordinate(f.Longitude,180);
  } else {
    address(f.Value);
    if(form.action===zone) flags(f.ChangeTimezone,f.ChangeGeolocation);
    if(form.action===ip && new Set(outputs.map(([id])=>f[id])).size!==outputs.length)
      throw Error('Для результатов локальной базы укажите разные переменные.');
  }
  dat.d.push(...hidden(form.action));
}
export function exactRegionControls(form,dat) {
  const extra=hidden(form.action);
  return dat.d?.length===form.fields.length+extra.length && extra.every(v=>
    dat.d.some(d=>d.id===v.id && d.type===v.type && d.class===v.class && d.data===v.data));
}

// Store a native Code control, but only pass the enum index to the worker.
export function webMarkForm(action,source) {
  const choices=['BAS_page_start','BAS_render','BAS_ready'].map(k=>'performance.mark("'+k+'")');
  const pick='(function(i){if(i !== 0 && i !== 1 && i !== 2) throw Error("Unsupported UI mark");return '+
    JSON.stringify(choices)+'[i];})({{Code}})';
  return {module:'UserNotification',action,requiresModule:true,reviewedBrowser:true,
    fields:[{...field('Code',choices[0]),literalChoices:choices,metricIndex:true}],
    code:source.replace('<%= code %>',pick)};
}
