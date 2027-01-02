// Internal transport. No MCP operation accepts a WebSocket address, command or JS expression.
export async function channel(url, onEvent=()=>{}, onClose=()=>{}) {
  const ws = new WebSocket(url);
  const pending = new Map();
  let sequence = 0, closed = false;
  function disconnected() {
    if (closed) return;
    closed = true;
    for (const p of pending.values()) p.fail(Object.assign(Error('Связь с BAS прервана. Сверьте результат через bas_status и bas_read перед повтором.'),{code:'BAS_DISCONNECTED'}));
    onClose();
  }
  ws.addEventListener('close', disconnected);
  ws.addEventListener('error', disconnected);
  ws.addEventListener('message', e => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.method) { onEvent(msg); return; }
    const p = pending.get(msg.id);
    if (!p) return;
    if (msg.error || msg.result?.exceptionDetails) {
      const problem = msg.result?.exceptionDetails?.exception?.description || msg.error?.message || 'Ошибка BAS';
      const error=Error(problem.split('\n')[0].slice(0, 600));
      const details=msg.result?.exceptionDetails;
      if(details){
        const frame=details.stackTrace?.callFrames?.find(f=>!f.url);
        const loc=frame || details;
        error.basLocation={line:loc.lineNumber??-1,column:loc.columnNumber??0};
      }
      p.fail(error);
    } else p.done(msg.result);
  });
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => { ws.close(); fail(Error('Таймаут подключения к BAS.')); }, 3500);
    ws.addEventListener('open', () => { clearTimeout(timer); ok(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); fail(Error('Канал BAS недоступен.')); }, { once: true });
  });
  return {
    close: () => { ws.close(); disconnected(); },
    call(method, params={}, sessionId, timeout=6000) {
      return new Promise((ok, fail) => {
        if (closed || ws.readyState !== WebSocket.OPEN) return fail(Error('Канал BAS уже отключён.'));
        const id = ++sequence;
        const timer = setTimeout(() => pending.get(id)?.fail(Error('Истёк таймаут BAS. Результат неизвестен. Перечитайте состояние перед повтором.')), timeout);
        const finish = f => x => { clearTimeout(timer); pending.delete(id); f(x); };
        pending.set(id, { done: finish(ok), fail: finish(fail) });
        try { ws.send(JSON.stringify({id,method,params,sessionId})); }
        catch(e) { pending.get(id)?.fail(e); }
      });
    }
  };
}
