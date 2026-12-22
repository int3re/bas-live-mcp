// Text-only BAS AI forms. No credentials, attachments, chat history inputs
// or tools. The provider has its own HTTP client in BAS 31.3.4.
const text=(id,data,choices)=>({id,type:'constr',class:'string',classes:['string'],data,required:true,
  ...(choices?{literalChoices:choices}:{})});
const save=(id,data)=>({id,type:'var',data,required:true});
const endpoints=['http://127.0.0.1:11434/v1','http://127.0.0.1:18124/v1'];
const fixed=(id,data)=>({id,type:'constr',class:'string',data,is_def:false});
function hidden(action) {
  return action==='AiConfig'?[fixed('service','ollama'),fixed('token','local')]:
    [{id:'chat_mode',type:'select',data:'new',is_def:false},{id:'getAttachments',type:'check',data:false,is_def:false}];
}

function check(action,f) {
  if(action==="AiConfig") {
    if((f.endpoint !== "http://127.0.0.1:11434/v1" && f.endpoint !== "http://127.0.0.1:18124/v1") ||
       typeof f.model !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/.test(f.model) ||
       /[\r\n]|\.\./.test(f.model)) throw Error("Invalid local model");
  } else if(typeof f.prompt !== "string" || !f.prompt.trim() || f.prompt.length>2048 ||
            /[\x00-\x1f]|\[\[|\{\{|https?:\/\/|file:|data:|bearer |password|private key/i.test(f.prompt)) {
    throw Error("Expected a plain local prompt");
  }
}

function configure(f,validate) {
  validate("AiConfig",f);
  var s=GLOBAL._basLocalAI;
  if((_AI.config || _AI.api) && (!s || s.api !== _AI.api || s.cfg !== _AI.config))
    throw Error("AI module already in use");
  _AI.configure({service:"ollama",token:"local",model:f.model,endpoint:f.endpoint});
  GLOBAL._basLocalAI={api:_AI.api,cfg:_AI.config,model:f.model,endpoint:f.endpoint,
    thread:Number(thread_number()),pid:Number(_get_application_process_id()),validate:validate};
}
function promptForWorker(prompt) {
  var s=GLOBAL._basLocalAI;
  if(!s || s.api !== _AI.api || s.cfg !== _AI.config || s.api.config !== s.cfg ||
     s.thread !== Number(thread_number()) || s.pid !== Number(_get_application_process_id()) ||
     s.cfg.service.id !== "ollama" || s.api.url !== s.endpoint || s.cfg.service.url !== s.endpoint ||
     s.api.model !== s.model || s.cfg.model !== s.model || s.api.token !== "local" ||
     s.cfg.token !== "local" || s.cfg.extra_headers || s.cfg.system_prompt || _AI.debug)
    throw Error("Expected this worker's local model");
  s.validate("AiConfig",s);
  s.validate("AiChat",{prompt:prompt});
  return prompt;
}

export function localAiForm(action) {
  const base={module:'AI',action,requiresModule:true,localAI:true};
  if(action==='AiConfig') return {...base,fields:[text('model','llama3.2'),text('endpoint',endpoints[0],endpoints)],
    code:'('+configure.toString()+')({model:{{model}},endpoint:{{endpoint}}},'+check.toString()+');'};
  if(action==='AiChat') return {...base,fields:[text('prompt','Say hello'),save('saveText','AI_TEXT'),
    save('saveChat','AI_CHAT'),save('saveSuccess','AI_OK'),save('saveError','AI_ERROR')],
    code:[
      'var localPrompt=('+promptForWorker.toString()+')({{prompt}});',
      '_AI.chat({prompt:localPrompt,timeout:30})!',
      'var localChat=_result_function();',
      '{{saveChat}}=localChat;',
      '{{saveSuccess}}=localChat.success;',
      '{{saveError}}=localChat.error;',
      '{{saveText}}=localChat.reply;'
    ].join('\n')};
  throw Error('Unsupported AI form');
}
export function validateAi(form,f,dat) {
  if(!form.localAI) return;
  check(form.action,f);
  if(form.action==='AiChat' && new Set([f.saveText,f.saveChat,f.saveSuccess,f.saveError]).size!==4)
    throw Error('Для результатов AiChat укажите разные переменные.');
  dat.d.push(...hidden(form.action));
}
export function exactAiControls(form,dat) {
  const extra=hidden(form.action);
  return dat.d?.length===form.fields.length+extra.length && extra.every(v=>
    dat.d.some(d=>d.id===v.id && d.type===v.type && d.class===v.class && d.data===v.data));
}
