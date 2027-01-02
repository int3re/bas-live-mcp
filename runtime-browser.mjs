import { spawn } from 'node:child_process';
import { join, win32 } from 'node:path';
import {recordSession} from './record-session.mjs';

// Only numeric identifiers from the prepared BAS project's IPC cross stdin.
// Never expose command lines or enumerate targets belonging to other browsers.
const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Get-BasEndpoint([int]$hostId, [int]$workerId) {
    $hostFilter = "ProcessId=$hostId AND (Name='BrowserAutomationStudio.exe' OR Name='FastExecuteScript.exe')"
    $workerFilter = "ProcessId=$workerId AND ParentProcessId=$hostId AND Name='Worker.exe'"
    $pair = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,ExecutablePath,CreationDate,Name -Filter "($hostFilter) OR ($workerFilter)")
    if ($pair.Count -ne 2) { return }
    $app = $pair[0]
    $worker = $pair[1]
    if ($app.ProcessId -ne $hostId) { $app = $pair[1]; $worker = $pair[0] }
    if ($app.ProcessId -ne $hostId -or $worker.ProcessId -ne $workerId -or $worker.ParentProcessId -ne $hostId -or $app.CreationDate -gt $worker.CreationDate) { return }
    if ([IO.Path]::GetFileName($app.ExecutablePath) -notin @('BrowserAutomationStudio.exe','FastExecuteScript.exe')) { return }
    $dir = [IO.Path]::GetDirectoryName($app.ExecutablePath)
    $workerDir = [IO.Path]::GetDirectoryName($worker.ExecutablePath)
    $workerRoot = [IO.Path]::GetDirectoryName($workerDir)
    if ($workerRoot -ne $dir -and $app.Name -ne 'BrowserAutomationStudio.exe') { return }
    if ([IO.Path]::GetFileName($workerDir) -notmatch '^Worker\.\d+$' -or [IO.Path]::GetFileName($worker.ExecutablePath) -ne 'Worker.exe') { return }
    $exe = [IO.Path]::Combine($workerDir, 'chrome', 'worker.exe')
    $escaped = $exe.Replace('\','\\').Replace("'","\'")
    $children = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId,ExecutablePath,CommandLine,CreationDate -Filter "ParentProcessId=$workerId AND Name='worker.exe' AND ExecutablePath='$escaped'")
    if ($children.Count -ne 1 -or $children[0].ExecutablePath -ne $exe -or $children[0].CreationDate -lt $worker.CreationDate) { return }
    $ports = [regex]::Matches($children[0].CommandLine, '(?:^|\s)"?--remote-debugging-port[= ](\d{1,5})"?(?=\s|$)')
    if ($ports.Count -ne 1) { return }
    $port = [int]$ports[0].Groups[1].Value
    if ($port -lt 1024 -or $port -gt 65535) { return }
    $listen = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Property OwningProcess -Filter "LocalAddress='127.0.0.1' AND LocalPort=$port AND State=2")
    if ($listen.Count -ne 1 -or $listen[0].OwningProcess -ne $children[0].ProcessId) { return }
    return @{port=$port;dir=$dir;workerRoot=$workerRoot}
}
# Initialize CIM providers with deliberately nonexistent identifiers.
try {
    $null = Get-BasEndpoint 2147483647 2147483646
    $null = Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Property OwningProcess -Filter "LocalAddress='127.0.0.1' AND LocalPort=0 AND State=2 AND OwningProcess=2147483647"
} catch {}
while ($null -ne ($line = [Console]::ReadLine())) {
    if ($line -notmatch '^([1-9][0-9]{0,14}):([1-9][0-9]{0,9}):([1-9][0-9]{0,9})$') { break }
    $requestId = [long]$Matches[1]
    try { $item = Get-BasEndpoint ([int]$Matches[2]) ([int]$Matches[3]) }
    catch { $item = $null }
    [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{id=$requestId;result=$item}))
}
`;

const validId = n => Number.isInteger(n) && n > 0 && n <= 2147483647;
const unavailable = () => Error('Браузер проекта BAS ещё не готов или его принадлежность не подтверждена.');

// Studio launches Worker from the private session's junction. Accept this
// layout only for the live, manifest-bound host. Compiled hosts stay local.
export async function verifyWorkerRoot(pid,dir,workerRoot,lookup=recordSession) {
  if (typeof workerRoot!=='string' || !win32.isAbsolute(workerRoot)) return false;
  const same=(a,b)=>win32.normalize(a).toLowerCase()===win32.normalize(b).toLowerCase();
  if (same(dir,workerRoot)) return true;
  const live=await lookup(dir);
  return !!live && live.background===true && live.pid===pid && same(live.cwd,workerRoot);
}

export function createLocator() {
  const pending = new Map();
  let proc, closed = false, sequence = 0, retryAt = 0;
  function disconnect(child) {
    if (!child || proc !== child) return;
    proc = undefined;
    retryAt = Date.now()+500;
    child.kill();
    for (const {timer,reject} of pending.values()) {
      clearTimeout(timer);
      reject(unavailable());
    }
    pending.clear();
  }
  function start() {
    if (closed || proc || Date.now() < retryAt || process.platform !== 'win32') return;
    const executable = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const child = spawn(executable,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true,stdio:['pipe','pipe','ignore']});
    proc = child;
    for (const stream of [child,child.stdin,child.stdout]) stream.on('error',()=>disconnect(child));
    child.once('exit',()=>disconnect(child));
    let text='';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (child !== proc) return;
      text += chunk;
      if (text.length > 65536) return disconnect(child);
      const lines = text.split('\n');
      text = lines.pop();
      for (const line of lines) {
        let reply;
        try {reply=JSON.parse(line);} catch {return disconnect(child);}
        const job = pending.get(reply?.id);
        if (!job) continue;
        pending.delete(reply.id);
        clearTimeout(job.timer);
        const {port,dir} = reply.result || {};
        if (!Number.isInteger(port) || port < 1024 || port > 65535 || typeof dir !== 'string' || !win32.isAbsolute(dir))
          job.reject(unavailable());
        else job.resolve({port,dir,workerRoot:reply.result.workerRoot});
      }
    });
  }
  start();
  return {
    async locate(pid,browserPid) {
      if (closed || !validId(pid) || !validId(browserPid) || pid === browserPid) throw unavailable();
      start();
      const child = proc;
      if (!child?.stdin.writable || pending.size >= 8) throw unavailable();
      const id = ++sequence;
      const endpoint=await new Promise((resolve,reject) => {
        const timer = setTimeout(()=>disconnect(child),4500);
        pending.set(id,{resolve,reject,timer});
        child.stdin.write(id + ':' + pid + ':' + browserPid + '\n');
      });
      const {port,dir,workerRoot}=endpoint;
      if (!(await verifyWorkerRoot(pid,dir,workerRoot))) throw unavailable();
      return {port,dir};
    },
    close() { closed=true; disconnect(proc); }
  };
}
