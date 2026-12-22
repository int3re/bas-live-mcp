// This function runs in a BAS QtScript engine (record or one runtime worker).
// Use ES5 syntax. Do not call async BAS actions or disturb CYCLES.Result.
export function clientObserver(command, name, deliver) {
  var key = '__basMcpHttpObserverV1';
  var state = GLOBAL[key];
  var now = function() { return new Date().getTime(); };
  if (!state && command !== 'start') return {active:false};
  if (!state) {
    if (typeof on_http_client_loaded !== 'function' || typeof http_client_get2 !== 'function' ||
        typeof HttpClientIndex === 'undefined') return {unsupported:true};
    state = {users:{}, originals:{}, installed:{}, counter:0, pending:null};
    state.prune = function() {
      if (deliver) return true;
      var active = false;
      for (var n in state.users) {
        if (state.users[n] < now()) delete state.users[n];
        else active = true;
      }
      if (!active) {
        for (var k in state.originals) {
          if (GLOBAL[k] === state.installed[k]) GLOBAL[k] = state.originals[k];
        }
        if (GLOBAL[key] === state) delete GLOBAL[key];
        state.pending = null;
      }
      return active;
    };
    function notify(record) {
      if (deliver) deliver(record);
      else _execute_sync_result('__basMcpHttpEventV1',record);
    }
    function address(value) {
      return String(value || '').split(/[?#]/)[0].replace(/^(https?:\/\/)[^/]*@/i,'$1').slice(0,2048);
    }
    function begin(fn,args) {
      if (!state.prune() || HttpClientIndex != 1) return;
      if (deliver && !deliver.enabled()) { state.pending = null; return; }
      var post = fn.indexOf('post') >= 0;
      var opt = (post ? args[2] : args[1]) || {};
      var method = String(opt.method || (post ? 'POST' : 'GET')).toUpperCase();
      var started = now();
      var item = {id:'client-' + started + '-' + (++state.counter),phase:'request',
        time:started,method:method,url:address(args[0]),download:fn === 'http_client_download'};
      if (post) {
        var type = String(opt['content-type'] || '').replace(/^custom\//,'').split(';')[0];
        item.requestHeaders = {'content-type':type};
        if (args[1] && args[1][0] === 'data' && typeof args[1][1] === 'string') {
          var text = args[1][1];
          item.requestLength = text.length;
          if (/json$|^text\/plain$/i.test(type)) item.requestBody = text.slice(0,131072);
          item.requestTruncated = text.length > (item.requestBody || '').length;
        } else item.requestTruncated = true;
      }
      state.pending = {id:item.id,time:started,method:method,url:item.url,download:item.download};
      notify(item);
    }
    function finish(failed) {
      if (!state.prune() || HttpClientIndex != 1 || !state.pending) return;
      var pending = state.pending;
      state.pending = null;
      if (deliver && !deliver.enabled()) return;
      var item = {id:pending.id,time:now(),method:pending.method,url:pending.url,phase:'failed'};
      item.durationMs = Math.max(0,item.time-pending.time);
      try {
        if (failed) throw Error('Request was not dispatched');
        item.status = Number(http_client_status());
        var finalAddress = address(http_client_url());
        if (finalAddress && finalAddress !== pending.url) item.finalUrl = finalAddress;
        if (item.status > 0) item.phase='response';
        if (http_client_was_error()) item.error = 'BAS HTTP client error';
        var h = item.responseHeaders = {};
        var names = ['Content-Type','Content-Encoding','Content-Length','Retry-After'];
        for (var i=0;i<names.length;i++) h[names[i]] = String(http_client_header(names[i]) || '').slice(0,256);
        if (!pending.download && (!h['Content-Type'] || /json|text\/(plain|html)/i.test(h['Content-Type'])) &&
            !(Number(h['Content-Length']) > 524288)) {
          var body = String(http_client_encoded_content('UTF-8') || '');
          item.fullLength = body.length;
          item.body = body.slice(0,524288);
          item.truncated = body.length > item.body.length;
        } else item.truncated = true;
      } catch (e) { item.error = 'BAS response is unavailable'; }
      notify(item);
    }
    function observe(fn) {
      var original = GLOBAL[fn];
      if (typeof original !== 'function') return;
      var done = fn === 'on_http_client_loaded';
      var wrapper = function() {
        try {
          if (done) finish(false);
          else begin(fn,arguments);
        } catch (ignored) {}
        try { return original.apply(this,arguments); }
        catch (err) {
          if (!done) { try { finish(true); } catch (ignored) {} }
          throw err;
        }
      };
      state.originals[fn] = original;
      state.installed[fn] = wrapper;
      GLOBAL[fn] = wrapper;
    }
    GLOBAL[key] = state;
    var handlers = ['http_client_get','http_client_get2','http_client_get_no_redirect',
      'http_client_get_no_redirect2','http_client_post','http_client_post_no_redirect',
      'http_client_download','on_http_client_loaded'];
    for (var j=0;j<handlers.length;j++) observe(handlers[j]);
  }
  if (command === 'stop') delete state.users[name];
  else if (command === 'start' || state.users[name]) state.users[name] = now()+30000;
  var active = state.prune();
  return {active:active && !!state.users[name]};
}

// Shared dispatcher for independent MCP clients attached to this one editor.
// BAS's regular sync responses continue down the original callback chain.
export async function controlObserver(op, project, name, source) {
  const path = () => String(_ProjectFileName || '').replace(/\\/g,'/');
  if (path() !== project && op !== 'stop') throw Error('Проект BAS изменился.');
  if (op === 'start' && (typeof window[name] !== 'function' || (window._BASTests && window._BASTests.active)))
    throw Error('Нет канала диагностики либо запущены тесты BAS.');
  const sync = async () => {
    const result = await BrowserAutomationStudio_ExecuteSyncCode(source,3500);
    if (!result || result.was_timeout || !result.result) throw Error('Движок BAS не ответил на запрос наблюдения.');
    return result.result;
  };
  let registry = window.__basMcpHttpDelivery;
  if (op === 'stop' && registry) registry.drop(name);
  if (path() !== project) return {active:false};
  if (op === 'touch' && (!registry || !registry.users[name])) return {active:false};
  const result = await sync();
  if (!result.active || path() !== project) return {active:false};
  if (!registry) {
    const previous = window.BrowserAutomationStudio_ExecuteSyncResult;
    registry = {users:{}};
    const dispatch = function(id,data) {
      if (id !== '__basMcpHttpEventV1') return previous.apply(this,arguments);
      for (const key of Object.keys(registry.users)) {
        const owner = registry.users[key];
        if (path() !== owner.project || owner.until < Date.now()) continue;
        try { window[key](data); } catch (e) {}
      }
    };
    registry.drop = key => {
      delete registry.users[key];
      if (Object.keys(registry.users).length) return;
      clearInterval(registry.timer);
      if (window.BrowserAutomationStudio_ExecuteSyncResult === dispatch)
        window.BrowserAutomationStudio_ExecuteSyncResult = previous;
      if (window.__basMcpHttpDelivery === registry) delete window.__basMcpHttpDelivery;
    };
    registry.timer = setInterval(() => {
      for (const key of Object.keys(registry.users)) {
        const owner = registry.users[key];
        if (path() !== owner.project || owner.until < Date.now()) registry.drop(key);
      }
    },5000);
    window.__basMcpHttpDelivery = registry;
    window.BrowserAutomationStudio_ExecuteSyncResult = dispatch;
  }
  registry.users[name] = {project,until:Date.now()+30000};
  return {active:true};
}

export function controlExpression(op, project, name) {
  if (!['start','stop','touch'].includes(op) || !/^basFeed[a-f0-9]{32}$/.test(name)) throw Error('Invalid observer.');
  const source = '_execute_sync_result("-BAS-EXECUTESYNC-ID-",(' + clientObserver.toString() + ')(' +
    JSON.stringify(op) + ',' + JSON.stringify(name) + '));';
  return '('+controlObserver.toString()+')('+[op,project,name,source].map(x=>JSON.stringify(x)).join(',')+')';
}
