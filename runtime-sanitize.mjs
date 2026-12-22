// Serialized into BAS via .toString(). Keep the function closed over ES5 built-ins only.
export function sanitizeBridge(raw) {
  var mask = '[redacted]';
  var max = 8000;
  var own = Object.prototype.hasOwnProperty;
  function text(value) { return typeof value === 'string' ? value : ''; }
  function number(value, cap) {
    if (typeof value === 'string' && /^\d{1,15}$/.test(value)) value = Number(value);
    return typeof value === 'number' && value >= 0 && value <= cap ? value : 0;
  }
  function privateName(key) {
    if (typeof key !== 'string') return false;
    if (key.indexOf('%') >= 0) {
      try { key = decodeURIComponent(key); } catch (ignored) { return true; }
    }
    var name = key.toLowerCase().replace(/[^a-zа-яё0-9]/g, '');
    return /password|passwd|passphrase|secret|token|authorization|cookie|session|apikey|accesskey|privatekey|signature|csrf|xsrf|credential|authcode|verificationcode|securitycode|onetimecode|refreshkey|cardnumber|creditcard|clientkey|authkey|userkey|email|telephone|phone|пароль|токен|секрет|^(auth|pass|pwd|key|sid|jwt|otp|pin|cvv|cvc|bearer|login|username|pan|ssn|codeverifier|codechallenge|headers|postdata|formdata|query|querystring|setcookie)$/.test(name);
  }
  function address(value) {
    var match = /^(https?:\/\/)([^\/?#\\]+)(\/[^?#\\]*)?/i.exec(text(value));
    if (!match) return '';
    var host = match[2].slice(match[2].lastIndexOf('@') + 1);
    if (!/^([a-z0-9.-]+|\x5b[a-f0-9:.]+\x5d)(:\d{1,5})?$/i.test(host) || host.length > 260) return '';
    var result = match[1] + host;
    var pieces = (match[3] || '/').split('/');
    var hideNext = false;
    for (var i = 1; i < pieces.length; i++) {
      var part = pieces[i];
      var decoded;
      try { decoded = decodeURIComponent(part); } catch (ignored) { decoded = '%'; }
      if (hideNext || !/^[a-zа-яё0-9._~-]{0,31}$/i.test(decoded) || /\d{12}/.test(decoded)) part = mask;
      if (decoded) hideNext = privateName(decoded) || /^(keys|reset|invite|verify|auth|oauth2?)$/i.test(decoded);
      if (result.length + part.length >= 512) break;
      result += '/' + part;
    }
    return result;
  }
  function headers(input) {
    var out = {};
    for (var key in input) {
      if (!own.call(input,key)) continue;
      var name = key.toLowerCase();
      var val = typeof input[key] === 'number' ? String(input[key]) : text(input[key]);
      if (/[\r\n]/.test(val)) continue;
      if (name === 'content-type') {
        var type = val.toLowerCase().split(';')[0].replace(/^\s+|\s+$/g,'');
        out[name] = /^(text\/(plain|html|json|xml|css)|application\/(json|ld\+json|problem\+json|vnd\.api\+json|x-www-form-urlencoded|xml|javascript|pdf|octet-stream|zip)|multipart\/form-data|image\/(png|gif|webp|jpeg|svg\+xml))$/.test(type)
          ? type : /^[a-z0-9.+-]+\/[a-z0-9.+-]+\+json$/.test(type) ? 'application/json' : type ? 'application/octet-stream' : '';
      } else if (name === 'content-length' && /^\d{1,15}$/.test(val)) out[name] = val;
      else if (name === 'content-encoding' && /^(gzip|deflate|br|identity|zstd)$/i.test(val)) out[name] = val;
      else if (name === 'retry-after' && /^(\d{1,10}|[a-z]{3}, \d{2} [a-z]{3} \d{4} \d\d:\d\d:\d\d GMT)$/i.test(val)) out[name] = val;
    }
    return out;
  }
  function safeText(value) {
    if (value.length > 1000 || privateName(value) ||
        /[^\sa-zа-яё0-9.,!_():;+-]/i.test(value) ||
        /^[A-Z0-9]+[_-][A-Z0-9_-]+$/.test(value) ||
        /[a-z0-9_~-]{24}|\d{10}|\b(bearer|basic|jwt|otp|auth|pin|pwd|key|pass|sid)\b/i.test(value)) return mask;
    return value;
  }
  function safeJson(value) {
    var budget = 300;
    function walk(node,depth) {
      if (--budget < 0 || depth > 8) throw Error();
      if (typeof node === 'string') return safeText(node);
      if (typeof node === 'number') return Math.abs(node) < 10000000000 ? node : mask;
      if (!node || typeof node !== 'object') return node;
      var array = Object.prototype.toString.call(node) === '[object Array]';
      if ((array && privateName(node[0])) || privateName(node.name) || privateName(node.key) ||
          privateName(node.id) || privateName(node.field) || privateName(node.header)) return mask;
      var out = array ? [] : {};
      for (var key in node) {
        if (!own.call(node,key)) continue;
        if (!/^[a-zа-яё0-9_.-]{1,60}$/i.test(key) || /^(constructor|prototype|__proto__|toJSON)$/.test(key) ||
            /[a-z0-9_~-]{32}|\d{12}/i.test(key)) continue;
        out[key] = privateName(key) ? mask : walk(node[key],depth + 1);
      }
      return out;
    }
    // Keep deeply nested input out of QtScript's native JSON parser too.
    var quoted = false, nesting = 0;
    for (var i = 0; i < value.length; i++) {
      var c = value.charAt(i);
      if (quoted && c === '\\') { i++; continue; }
      if (c === '"') { quoted = !quoted; continue; }
      if (quoted) continue;
      if ((c === '[' || c === '{') && ++nesting > 8) return '';
      if (c === ']' || c === '}') nesting--;
    }
    var parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return '';
    var json = JSON.stringify(walk(parsed,0));
    if (json.length > max) return '';
    // Keep a complete sanitized JSON document at least as long as a compacted original.
    // The Node reader uses the supplied length to detect incomplete JSON.
    if (json.length < value.length) json += new Array(value.length - json.length + 1).join(' ');
    return json;
  }
  function copyPayload(request) {
    var bodyKey = request ? 'requestBody' : 'body';
    var lenKey = request ? 'requestLength' : 'fullLength';
    var cutKey = request ? 'requestTruncated' : 'truncated';
    var headersKey = request ? 'requestHeaders' : 'responseHeaders';
    var h = headers(raw[headersKey] || {});
    var body = text(raw[bodyKey]);
    var size = Math.max(body.length,number(raw[lenKey],9007199254740991));
    var type = h['content-type'] || '';
    var visible = '';
    result[headersKey] = h;
    result[lenKey] = size;
    if (size && !raw[cutKey] && size === body.length && size <= max) {
      try {
        if (/[/+]json$/.test(type) || ((!type || type === 'text/plain') && /^\s*[\[{]/.test(body))) {
          visible = safeJson(body);
        } else if (type === 'text/plain' || !type) {
          visible = safeText(body);
        }
      } catch (ignored) { visible = ''; }
    }
    result[bodyKey] = visible;
    result[cutKey] = !!raw[cutKey] || (size > 0 && (!visible || visible === mask));
  }
  var method = text(raw.method).toUpperCase();
  var result = {
    source:'client',id:/^client-\d{1,16}-\d{1,16}$/.test(text(raw.id)) ? raw.id : '',
    clientIndex:number(raw.clientIndex,2147483647),time:number(raw.time,9007199254740991),
    method:/^[A-Z]{2,16}$/.test(method) ? method : 'UNKNOWN',url:address(raw.url),
    phase:raw.phase === 'request' ? 'request' : raw.phase === 'response' ? 'response' : 'failed'
  };
  if (result.phase === 'request') {
    if (raw.download === true) result.download = true;
    copyPayload(true);
  } else {
    result.status = number(raw.status,599);
    result.durationMs = number(raw.durationMs,9007199254740991);
    if (raw.finalUrl) result.finalUrl = address(raw.finalUrl);
    if (raw.error) result.error = raw.error === 'BAS response is unavailable' ? raw.error : 'BAS HTTP client error';
    copyPayload(false);
  }
  return result;
}
