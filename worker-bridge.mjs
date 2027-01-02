// Installed solely in a newly prepared, trusted project. ES5 for BAS QtScript.
// Plans are data. Only callbacks created by the BAS compiler are continued.
// No plan field is treated as code, a callback, a file name or an API name.
export function workerBridge(root,worker,thread,pid,lastId,runBlock,runNetwork) {
  function passthrough(id,cb) { return cb(); }
  GLOBAL.__basMcpBefore=passthrough;
  GLOBAL.__basMcpAfter=passthrough;
  GLOBAL.__basMcpChanged=function(){return false;};
  GLOBAL.__basMcpOriginal=function(id,k,fallback){return fallback();};
  if (!root) return;
  var rev=0, plan=[], draftCount=0, changed=0, active=0, phase='ready', fault=null;
  var lastWritten=0, received=0, applied=[], pending=null, serial=0, force=true;
  var containers={};
  var dom=null,domSerial=0,domReads=[];
  var path=root+'worker-'+worker+'.json';
  var controlPath=root+'control-'+worker+'.json',held=null,command=null,lastControl=0,trail=[];
  function readControl() {
    var now=clock();
    if (now-lastControl<150) return;
    lastControl=now;
    try {
      if (!JSON.parse(native('filesystem','fileinfo',controlPath)).exists) {command=null;return;}
      var raw=native('filesystem','readfile',JSON.stringify({value:controlPath,base64:false,from:0,to:0}));
      var item=raw.length<4096 && JSON.parse(raw);
      if (item && (!command || command.id!==item.id)) force=true;
      command=item && item.worker===worker && item.until>now && item.until<=now+3600000?item:null;
    }catch(ignore){command=null;}
  }
  function observe() {
    var values={};
    var names=command && command.names;
    for (var i=0;names && i<names.length && i<16;i++) {
      var name=names[i];
      if (!/^[A-Z][A-Z_0-9]{0,62}$/.test(name) || /PASS|TOKEN|COOKIE|SECRET|KEY|CREDENTIAL|AUTH|SESSION|LOGIN|EMAIL|PHONE/.test(name)) continue;
      var v=GLOBAL['VAR_'+name];
      if (typeof v==='string' && !/@|bearer|password|token|secret|[A-Za-z0-9_-]{32}/i.test(v)) values[name]=v.slice(0,160);
      if (typeof v==='number'||typeof v==='boolean') values[name]=v;
    }
    return values;
  }
  function clock() { return new Date().getTime(); }
  function report() {
    var now=clock();
    if (!force && now-lastWritten<175) return;
    try {
      var data={worker:worker,thread:thread,pid:pid,time:now,serial:++serial,
        phase:phase,blockId:active,received:rev,draftCount:draftCount,receivedAt:received,applied:applied,fault:fault};
      if (domReads.length) data.domReads=domReads;
      data.controlVersion=2;
      data.controlId=command && command.id;
      data.paused=!!held;
      data.trace=trail;
      if (command && command.names) data.observed=observe();
      // Bind direct reads to this execution even without a traffic listener.
      // Older runtimes may not have a browser yet.
      try {data.browserPid=Number(_get_browser_process_id()) || 0;} catch (noBrowser) {}
      if (dom) {data.dom=dom.id;data.browserPid=dom.browserPid;}
      native('filesystem','writefile',JSON.stringify({path:path,value:JSON.stringify(data)+'\n',append:false,base64:false}));
      lastWritten=now;
      force=false;
    } catch (ignore) {}
  }
  function refresh() {
    try {
      // A file becomes visible with a single, exclusive filesystem operation.
      // Consume a burst before choosing a block so that newer edits win.
      for (var n=0;n<128;n++) {
        var file=root+'plan-'+worker+'-'+(rev+1)+'.json';
        if (!JSON.parse(native('filesystem','fileinfo',file)).exists) return;
        var raw=native('filesystem','readfile',JSON.stringify({value:file,base64:false,from:0,to:0}));
        if (typeof raw!=='string' || raw.length>1048576) throw Error();
        var msg=JSON.parse(raw);
        if (!msg || msg.format!==1 || msg.worker!==worker || msg.version!==rev+1 ||
            !Array.isArray(msg.ops) || msg.ops.length>524) throw Error();
        // Layout records have no operation or callback and cannot be applied.
        draftCount=0;
        if (Array.isArray(msg.changes)) {
          for (var k=0;k<msg.changes.length;k++) if (msg.changes[k].draft) draftCount++;
          if (msg.changes.length>524 || msg.ops.length+draftCount !== msg.changes.length) throw Error();
        }
        plan=msg.ops;
        rev=msg.version;
        received=clock();
        force=true;
        fault=null;
      }
    } catch (ignore) {fault={kind:'plan',version:rev+1};force=true;}
  }
  function ack(item) {
    if (item.original) return;
    var rec={id:item.id,version:item.version,anchor:item.anchor,time:clock()};
    applied.push(rec);
    if (applied.length>32) applied.shift();
    force=true;
  }
  function drain(job,resumed) {
    var parent=pending;
    var finish=null;
    while (job.index<job.queue.length) {
      var item=job.queue[job.index++];
      try {
        var op=item.op;
        if (!op || typeof op.action!=='string') throw Error();
        if (op.action==='__endMessage' || op.action==='__end') {
          if (!GLOBAL.__basMcpEnds || GLOBAL.__basMcpEnds[op.key]!==op.kind ||
              (op.kind!=='success' && op.kind!=='fail')) throw Error();
          var key=op.kind==='success'?'SuccessMessage':'FailMessage';
          var message=op.f[key];
          if (typeof message!=='string' || !message.length || message.length>512 ||
              /[\x00-\x1f]|\[\[|\{\{/.test(message) || param(op,key,false)!==message) throw Error();
          if (op.action==='__endMessage') {
            if (job.end || item.mode!=='update' || op.key!=='p'+job.id) throw Error();
            GLOBAL._basWorkerEndMessage=message;
            changed=job.id;
            ack(item);
            phase='complete';
            report();
            continue;
          }
          if (parent || !job.end || job.id!==lastId || item.mode!=='after' || job.index!==job.queue.length ||
              !/^a\d+$/.test(op.key) || (op.kind==='fail' && op.f.Check!==true)) throw Error();
          finish={kind:op.kind,message:message};
          ack(item);
          break;
        }
        if (op.action==='__return') {
          if (item.mode!=='update' || op.key!=='p'+job.id) throw Error();
          GLOBAL._basWorkerReturn=param(op,'ReturnValue',false);
          changed=job.id;
          ack(item);
          continue;
        }
        var network=op.action==='httpclientget' || op.action==='httpclientpost' || op.action==='httpclientdownload' ||
          op.action==='load' || op.action==='addtab';
        if (op.action==='__container') {
          if (item.mode!=='update' || op.key!=='p'+job.id) throw Error();
          containers[job.id]=item;
          continue;
        }
        var template=op.action==='__template';
        if (template && (!/^[pal][0-9]+$/.test(op.key) || !Object.prototype.hasOwnProperty.call(GLOBAL.__basMcpLibrary,op.key))) throw Error();
        if (!template && op.action.slice(0,2)==='__') throw Error();
        var ms=network || template ? null : runBlock(op);
        if (network || template || typeof ms==='number') {
          if (!network && !template && (!(ms>=0) || ms>2147483647 || Math.floor(ms) !== ms)) throw Error();
          job.parent=parent;
          pending=job;
          job.waiting=item;
          job.bodyFailed=false;
          item.iterations=0;
          force=true;
          report();
          if (template && GLOBAL.__basMcpDomTypes && GLOBAL.__basMcpDomTypes[op.key] && domReady()) {
            GLOBAL.__basMcpDomUrl();
          } else if (template) GLOBAL.__basMcpLibrary[op.key]();
          else if (network) runNetwork(op);
          else ScriptWorker.Sleep(ms,'__basMcpNetworkDone()');
          return;
        }
        if (item.mode==='update') changed=job.id;
        ack(item);
      } catch (ignore) {
        pending=parent;
        job.waiting=null;
        fault={kind:'block',version:item.version,id:item.id};
        force=true;
      }
    }
    if (job.end && job.id===lastId) {phase='complete';force=true;}
    report();
    // Both calls transfer control to BAS. Do not catch a terminal signal,
    // run the continuation, or make the end of one worker stop its peers.
    if (finish) {
      if (finish.kind==='fail') return fail_user(finish.message,true);
      return success(finish.message);
    }
    if (resumed) return ScriptWorker.Sleep(0,_get_function_body(job.callback));
    return job.callback();
  }
  function param(op,k,variable) {
    if (!op || !op.f || !Object.prototype.hasOwnProperty.call(op.f,k)) throw Error();
    return runBlock({action:variable?'__variable':'__value',f:{value:op.f[k]}});
  }
  GLOBAL.__basMcpParam=function(k,variable){
    return param(pending.waiting.op,k,variable);
  };
  GLOBAL.__basMcpBody=function(){
    var job=pending,item=job.waiting,list=item.op.body;
    try {
      item.iterations=(item.iterations || 0)+1;
      if (item.iterations>1000 || !Array.isArray(list) || !list.length || list.length>32) throw Error();
      for (var i=0;i<list.length;i++) {
        // The native loop owns the iteration. Returning false takes its
        // _break branch. Returning true advances to the next iteration.
        if (list[i] && list[i].action==='break') return false;
        if (list[i] && list[i].action==='continue') return true;
        if (!list[i] || typeof list[i].action!=='string' || list[i].action.slice(0,2)==='__' ||
            list[i].action==='sleep' || typeof runBlock(list[i])==='number') throw Error();
      }
      return true;
    } catch (ignore) {
      job.bodyFailed=true;
      fault={kind:'block',version:item.version,id:item.id};
      force=true;
      return false;
    }
  };
  GLOBAL.__basMcpOriginal=function(id,k,fallback,variable){
    var item=containers[id];
    if (!item) return fallback();
    try {return param(item.op,k,variable);}
    catch(ignore) {
      fault={kind:'block',version:item.version,id:item.id};
      delete containers[id];
      force=true;
      return fallback();
    }
  };
  function domRead(file) {
    var path=root+'dom/'+file+'.json';
    if (!JSON.parse(native('filesystem','fileinfo',path)).exists) return null;
    return JSON.parse(native('filesystem','readfile',JSON.stringify({value:path,base64:false,from:0,to:0})));
  }
  function domReady() {
    try {
      var lease=domRead('ready');
      if (!lease || !(lease.until>clock() && lease.until<clock()+15000) || !(Number(_get_browser_process_id())>0)) return false;
      if (!Array.isArray(lease.servers)) return false;
      for (var i=0;i<lease.servers.length;i++) {
        if (!/^online-[a-f0-9-]{36}$/.test(lease.servers[i])) continue;
        var marker=domRead(lease.servers[i]);
        if (marker && marker.until>clock() && marker.until<clock()+15000) return true;
      }
      return false;
    } catch (ignore) {return false;}
  }
  function domFailed() {
    var job=pending;
    pending=null;
    dom=null;
    if (!job) return;
    var item=job.waiting;
    // A failed read of the original action must still run the BAS section.
    // An edited replacement must never silently execute the old selector.
    if (!item.original && item.mode==='update') changed=job.id;
    fault={kind:'dom',version:item.version,id:item.id};
    force=true;
    job.waiting=null;
    return drain(job,true);
  }
  GLOBAL.__basMcpDomSend=function(url) {
    try {
      var op=pending.waiting.op;
      var action=GLOBAL.__basMcpDomTypes[op.key];
      var start=clock(),id=worker+'-'+start+'-'+(++domSerial);
      var request={worker:worker,pid:pid,browserPid:Number(_get_browser_process_id()),id:id,key:op.key,
        action:action,route:String(url).split(/[?#]/)[0],selector:op.f.Selector,property:op.f.Value,check:op.f.Check===true};
      if (!/^https?:\/\/[^\/@\s]+(?:\/|$)/i.test(request.route)) return domFailed();
      var timeout=typeof op.domTimeoutMs==='number'?Math.min(op.domTimeoutMs,30000):0;
      if (timeout>0) request.timeoutMs=timeout;
      dom={id:id,until:start+Math.max(15000,timeout+7000),browserPid:request.browserPid};
      force=true;
      report();
      native('filesystem','writefile',JSON.stringify({path:root+'dom/ask-'+id+'.json',
        value:JSON.stringify(request)+'\n',append:false,base64:false}));
      ScriptWorker.Sleep(35,'__basMcpDomPoll()');
    } catch (ignore) {return domFailed();}
  };
  GLOBAL.__basMcpDomPoll=function() {
    if (!dom || !pending) return;
    try {
      var name='reply-'+dom.id;
      var reply=domRead(name);
      if (!reply && clock()<dom.until) return ScriptWorker.Sleep(40,'__basMcpDomPoll()');
      if (reply) {
        try {native('filesystem','removefile',root+'dom/'+name+'.json');} catch (ignore) {}
      }
      if (!reply || reply.ok!==true || reply.id!==dom.id) return domFailed();
      var op=pending.waiting.op;
      var action=GLOBAL.__basMcpDomTypes[op.key];
      if (action==='loopelement') {
        if (typeof reply.value!=='number' || reply.value<0 || Math.floor(reply.value) !== reply.value) return domFailed();
        dom=null;
        force=true;
        GLOBAL.__basMcpDomLength=reply.value;
        return GLOBAL.__basMcpDomLoop();
      }
      if (action==='waitelement' && reply.value!==true) return domFailed();
      if (action!=='waitelement') {
        var target=action==='text'?'SaveText':action==='xml'?'SaveXml':action==='linkurl'?'LinkURL':'Save';
        var value=reply.value;
        if (typeof value !== (action==='length'?'number':action==='exist'?'boolean':'string')) return domFailed();
        GLOBAL[param(op,target,true)]=value;
      }
      // Only IDs of original sections whose result was supplied via CDP.
      if (pending.waiting.original) {
        domReads.push(pending.waiting.id);
        if (domReads.length>32) domReads.shift();
      }
    } catch (error) {return domFailed();}
    dom=null;
    force=true;
    return GLOBAL.__basMcpNetworkDone();
  };
  GLOBAL.__basMcpNetworkDone=function() {
    var job=pending;
    if (!job) return;
    pending=job.parent || null;
    var item=job.waiting;
    if (item.mode==='update') changed=job.id;
    if (!job.bodyFailed) ack(item);
    job.waiting=null;
    return drain(job,true);
  };
  GLOBAL.__basMcpResumeBoundary=function(){
    if(!held)return;
    readControl();
    if(command && command.action==='pause' && clock()<command.until){
      report();
      return ScriptWorker.Sleep(200,'__basMcpResumeBoundary()');
    }
    var resume=held;
    held=null;force=true;
    return boundary(resume.id,resume.end,resume.callback,true);
  };
  function boundary(id,end,callback,resuming) {
    readControl();
    if(!resuming) {
      trail.push({id:id,after:!!end,time:clock()});
      if(trail.length>40)trail.shift();
    }
    if(command && command.until>clock()){
      if(command.action==='restart'){
        active=id;phase='complete';force=true;report();
        return fail_user('MCP requested thread retry',false);
      }
      if(command.action==='pause'){
        held={id:id,end:end,callback:callback};
        active=id;phase=end?'after':'before';force=true;
        return GLOBAL.__basMcpResumeBoundary();
      }
    }
    if (end && containers[id]) {
      ack(containers[id]);
      delete containers[id];
    }
    if (phase==='ready') force=true;
    active=id;
    phase=end?'after':'before';
    changed=0;
    refresh();
    var queue=[], update=null;
    for (var i=0;i<plan.length;i++) {
      var item=plan[i];
      if (!item || item.anchor!==id || typeof item.id!=='number' || typeof item.version!=='number') continue;
      if (item.mode===(end?'after':'before')) queue.push(item);
      if (!end && item.mode==='update' && item.id===id) update=item;
    }
    if (!end && !update && GLOBAL.__basMcpDomDefaults && GLOBAL.__basMcpDomDefaults[id] && domReady())
      update={id:id,version:0,anchor:id,mode:'update',op:GLOBAL.__basMcpDomDefaults[id],original:true};
    if (update) queue.push(update);
    if (id===lastId) force=true;
    return drain({id:id,end:end,queue:queue,index:0,callback:callback},!!resuming);
  }
  GLOBAL.__basMcpBefore=function(id,cb){return boundary(id,false,cb);};
  GLOBAL.__basMcpAfter=function(id,cb){return boundary(id,true,cb);};
  GLOBAL.__basMcpChanged=function(id){return changed===id;};
  report();
}
