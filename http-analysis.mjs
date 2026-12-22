import { STATUS_CODES } from 'node:http';

const MASK = '[redacted]';
const MAX_BODY = 512 * 1024;
const privateField = /password|passwd|passphrase|secret|token|authorization|cookie|session|apikey|accesskey|privatekey|signature|csrf|xsrf|credential|^(?:auth|pass|pwd|key|sid|jwt|otp|pin|cvv|bearer)$/i;

function safeUrl(input) {
  try {
    const url = new URL(input);
    if (!/^https?:$/.test(url.protocol)) return '';
    const path = url.pathname
      .replace(/\/(tokens?|secrets?|keys?|sessions?|reset-password)\/[^/]+/gi, '/$1/' + MASK)
      .replace(/;[^/]+/g, '')
      .replace(/\/[A-Za-z0-9._~-]{40,}/g, '/' + MASK);
    return (url.origin + path).slice(0, 512);
  } catch {
    return '';
  }
}

// Best-effort masking of common diagnostic strings. Never echo raw parser exceptions.
export function scrub(text) {
  return text
    .replace(/https?:\/\/[^\s"'<>]+/gi, safeUrl)
    .replace(/(^|[\s"'=])(\/[^\s"'<>?#]*)[?#][^\s"'<>]*/g, '$1$2')
    .replace(/\b(?:cookie|set-cookie|authorization|proxy-authorization)\s*[:=][^\r\n]*/gi, MASK)
    .replace(/\b(?:bearer|basic)\s+[^\s,;"']+/gi, MASK)
    .replace(/\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|sk-[\w-]{12,}|gh[pousr]_[\w-]{12,})/g, MASK)
    .replace(/(password|passwd|passphrase|secret|token|session(?:[_-]?id)?|(?:api|access|private)[_-]?key|signature|csrf|xsrf|credential|\b(?:auth|pass|pwd|key|sid|jwt|otp|pin|cvv|bearer))["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|[^\s,;&]+)/gi,
      '$1=' + MASK)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function selectedHeaders(input) {
  const headers = {};
  const entries = typeof input === 'string'
    ? input.split(/\r?\n/).map(line => [line.split(':', 1)[0], line.slice(line.indexOf(':') + 1)])
    : Object.entries(input ?? {});
  for (const [name, raw] of entries) {
    const key = name.toLowerCase().trim();
    const val = String(raw ?? '').trim().slice(0, 256);
    if (key === 'content-type') {
      const type = val.match(/^[\w.+-]+\/[\w.+-]+(?:\s*;\s*charset=["']?[\w.-]+["']?)?/i);
      if (type) headers[key] = type[0].toLowerCase();
    } else if (key === 'content-length' && /^\d{1,15}$/.test(val)) {
      headers[key] = val;
    } else if (key === 'content-encoding' && /^(gzip|deflate|br|identity|zstd)$/i.test(val)) {
      headers[key] = val;
    } else if (key === 'retry-after') {
      if (/^\d{1,10}$/.test(val)) headers[key] = val;
      else if (/^[A-Za-z]{3}, /.test(val) && Number.isFinite(Date.parse(val))) {
        headers[key] = new Date(val).toUTCString();
      }
    }
  }
  return headers;
}

const jsonType = val => val === null ? 'null' : Array.isArray(val) ? 'array' : typeof val;
const keys = value => Object.keys(value).slice(0, 30).map(key => scrub(key).slice(0, 64));

function jsonSummary(value) {
  const type = jsonType(value);
  if (type === 'array') {
    const first = value[0];
    return { type, length: value.length, itemType: value.length ? jsonType(first) : undefined,
      itemKeys: jsonType(first) === 'object' ? keys(first) : undefined };
  }
  if (type === 'object') {
    const hasErrors = Boolean(value.error) || value.ok === false || value.success === false
      || (Array.isArray(value.errors) && value.errors.length > 0);
    return { type, keys: keys(value), hasErrors };
  }
  return { type };
}

// Build a small sample before serializing, even for deeply nested or wide JSON.
function jsonPreview(value, report, limit) {
  let budget = 300;
  function sample(item, depth) {
    if (depth > 8 || --budget < 0) {
      report.truncated = true;
      return '…';
    }
    if (typeof item === 'string') return scrub(item);
    if (!item || typeof item !== 'object') return item;
    const array = Array.isArray(item);
    const out = array ? [] : Object.create(null);
    for (const key of Object.keys(item)) {
      if (budget <= 0) {
        report.truncated = true;
        break;
      }
      if (privateField.test(key.replace(/[_.-]/g, ''))) {
        out[scrub(key)] = MASK;
        budget--;
      } else {
        out[scrub(key)] = sample(item[key], depth + 1);
      }
    }
    return out;
  }
  const text = JSON.stringify(sample(value, 0));
  if (text.length > limit) report.truncated = true;
  return text.slice(0, limit);
}

function htmlText(input) {
  const shown = input
    .replace(/<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&(?:nbsp|amp|lt|gt|quot);/gi, s =>
      ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' })[s.toLowerCase()]);
  return scrub(shown).replace(/\s+/g, ' ').trim();
}

const hints = {
  0: 'Нет HTTP-ответа. Проверьте ошибку клиента и таймаут.',
  400: 'Сверьте формат запроса и обязательные поля.',
  401: 'Сервер требует действительную авторизацию.',
  403: 'Сервер отказал в доступе. Проверьте права.',
  404: 'Проверьте путь и идентификатор ресурса.',
  408: 'Истекло время ожидания запроса.',
  409: 'Запрос конфликтует с текущим состоянием ресурса.',
  415: 'Сверьте Content-Type с форматом данных.',
  422: 'Проверьте сообщения валидации в теле ответа.',
  429: 'Достигнут лимит запросов. Учитывайте Retry-After.',
  503: 'Сервис временно недоступен. Учитывайте Retry-After.',
};

/** Analyze only the supplied BAS response. Does not fetch, retry, or follow redirects. */
export function analyzeHttp({ status, url, headers, body, error, truncated }, { previewChars = 1200 } = {}) {
  const code = /^[1-5]\d\d$/.test(String(status).trim()) ? Number(status) : 0;
  const limit = Number.isFinite(previewChars) ? Math.max(0, Math.min(8000, Math.floor(previewChars))) : 1200;
  const raw = typeof body === 'string' ? body : body == null ? '' : JSON.stringify(body);
  const text = raw.slice(0, MAX_BODY).trim();
  const report = {
    status: code, reason: STATUS_CODES[code] ?? '', ok: code >= 200 && code < 300,
    url: safeUrl(url), headers: selectedHeaders(headers), bodyChars: raw.length,
    kind: 'empty', preview: '', truncated: Boolean(truncated) || raw.length > MAX_BODY,
  };
  if (error) report.error = scrub(String(error)).slice(0, 400);
  if (hints[code]) report.hint = hints[code];
  else if (code >= 500) report.hint = 'Ошибка сервера. Проверьте его журналы и состояние.';
  else if (code >= 300 && code < 400 && code !== 304) report.hint = 'Проверьте перенаправление.';
  const retry = report.headers['retry-after'];
  if (retry) report.retryAfterSeconds = /^\d+$/.test(retry) ? Number(retry)
    : Math.max(0, Math.ceil((Date.parse(retry) - Date.now()) / 1000));
  if (!text) return report;

  const type = report.headers['content-type'] ?? '';
  let preview;
  if (/^(?:audio\/|video\/|image\/|application\/(?:octet-stream|zip|pdf))/.test(type) || text.includes('\0')) {
    report.kind = 'binary';
    report.truncated = true;
    return report;
  }
  const looksJson = /^\{\s*(?:"|\}|$)|^\[\s*(?:[\[\]{"\d-]|true|false|null|$)/.test(text);
  if (looksJson || /[/+]json(?:;|$)/.test(type)) {
    report.kind = 'json';
    try {
      const value = JSON.parse(text);
      report.json = jsonSummary(value);
      report.preview = jsonPreview(value, report, limit);
    } catch {
      report.parseError = report.truncated ? 'Получена только часть JSON.' : 'Некорректный JSON.';
      // Partial JSON can expose fields that require structural redaction.
      if (!/^<(?:!doctype html|html|head|body)\b/i.test(text)) return report;
    }
    if (!report.parseError) return report;
  }
  if (type.includes('html') || /^<(?:!doctype html|html|head|body|title)\b/i.test(text)) {
    report.kind = 'html';
    const title = text.match(/<title\b[^<>]*>([^<]*)<\/title\s*>/i)?.[1];
    if (title && limit) report.title = htmlText(title).slice(0, Math.min(limit, 200));
    preview = htmlText(text);
  } else {
    report.kind = 'text';
    preview = scrub(text);
  }
  report.preview = preview.slice(0, limit);
  if (preview.length > limit) report.truncated = true;
  return report;
}
