import {z} from 'zod';

const description=z.string().max(8000);
const descriptions={description_en:description.optional(),description_ru:description.optional()};
const info={...descriptions,advanced:z.boolean().optional()};
const scalar=z.union([z.string().max(16000),z.number(),z.boolean()]);
const variable=z.string().regex(/^[A-Z_][A-Z_0-9]{0,127}$/);
const resultType=z.enum(['String','Number','Boolean','Object']);
const parameter=z.strictObject({...info,name:z.string().regex(/^[A-Za-z_][A-Za-z_0-9]{0,127}$/),
  type:z.enum(['String','Number','Boolean','Expression','StringOrExpression','NumberOrExpression']).optional(),
  default:scalar.optional(),multiline:z.boolean().optional(),
  examples:z.array(z.strictObject({value:scalar,description_en:description,description_ru:description})).max(32).optional()});
const returnField=z.strictObject({...info,key:z.string().min(1).max(128),default_variable:variable,type:resultType.optional()});
const signature=z.strictObject({...descriptions,params:z.array(parameter).max(256).optional(),
  return:z.strictObject({...info,has:z.boolean().optional(),type:resultType.optional(),
    fields:z.array(returnField).max(256).optional()}).optional(),rv:variable.optional()});
const attributes=z.strictObject({donotexecuteduringrecord:z.boolean().optional(),
  color:z.enum(['','1','2','3','4','5']).optional(),is_fold:z.boolean().optional(),is_favorite:z.boolean().optional(),
  fd:signature.optional()});

export function installEditorFields({local,editOne,project,id,word}){
  local('editor_preflight','Parse the static helpers in this BAS scenario and toolbox without executing a project or a mutation.',
    {project},async(c,p)=>{await c.request('read',{project:p.project,offset:0,limit:0});return c.preflight();},false,'editor');
  local('task_meta_get','Read live task attributes and, for function headers, the decoded fd and the public signature.',
    {project,id},(c,p)=>c.request('meta',p),false,'editor');
  local('function_schema_get','Read the actual function header, parameters, return fields and return variable by name.',
    {project,name:word},(c,p)=>c.request('meta',p),false,'editor');
  editOne('task_meta_set',{id,attributes},p=>{
    const {fd,...attrs}=p.attributes;
    if(!Object.keys(attrs).length&&!Object.keys(fd||{}).length)throw Error('Нет атрибутов для изменения.');
    return [{kind:'attributes',id:p.id,attributes:attrs,schema:fd}];
  },'Preview task attributes or apply=true at the same revision. For function headers attributes.fd accepts public schema updates (params, return, rv, descriptions).');
  editOne('function_schema_set',{name:word,schema:signature},p=>{
    if(!Object.keys(p.schema).length)throw Error('Нет изменений сигнатуры.');
    return [{kind:'signature',name:p.name,schema:p.schema}];
  },'Preview the function signature or apply=true with revision. params replaces fd.p, return.fields replaces fd.rf, rv updates the result variable. Afterwards read bas_native_schema with action=asyncfunction_call and functionName.');
}

// Advisory only. Skip quoted text and comments, and pair the actual closing
// parenthesis even when a BAS call wraps a nested JS expression.
export function markerWarnings(code){
  const masked=code.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    x=>x.replace(/[^\r\n]/g,' '));
  const warnings=[],stack=[];
  for(const match of masked.matchAll(/\b(_thread_start|_call_function)\s*\(|[()]/g)){
    if(match[0]!==')'){stack.push(match);continue;}
    const start=stack.pop();
    if(!start?.[1]||/^\s*!(?!=)/.test(masked.slice(match.index+1)))continue;
    warnings.push({type:'BAS_ASYNC_MARKER',call:start[1],line:masked.slice(0,start.index).split('\n').length,
      message:'Проверьте маркер ! после вызова '+start[1]+'(...)! Без него возможно падение на c._Break.'});
    if(warnings.length>=20)break;
  }
  return warnings;
}
