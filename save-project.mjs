import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, join, normalize } from 'node:path';
import { spawn } from 'node:child_process';
import { runtime } from './connection.mjs';
import {bindRecord,recordSession} from './record-session.mjs';

const same = (a,b) => normalize(a).toLowerCase() === normalize(b).toLowerCase();
const conflict = 'Файл XML изменён или недоступен. Сверьте его с редактором перед повторным сохранением.';

async function localXml(path) {
  if (process.platform !== 'win32' || typeof path !== 'string' ||
      !/^[a-z]:[\\/][^:*?"<>|\u0000-\u001f]+\.xml$/i.test(path)) throw Error('Требуется локальный XML BAS.');
  const parts = path.slice(3).split(/[\\/]/);
  let current = path.slice(0,3);
  for (const part of parts) {
    if (!part || /[ .]$/.test(part) || /^(con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(part))
      throw Error('Некорректный путь к проекту.');
    current = join(current,part);
    const info = await lstat(current);
    if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)))
      throw Error('Сохранение по ссылке запрещено.');
  }
  if (!same(current,await realpath(current)) || !(await lstat(current)).isFile())
    throw Error('Требуется обычный XML-файл.');
  return current;
}

// Fast read-only stamp for bas_read. The commit path also parses both complete XML documents.
export async function projectStamp(project) {
  try {
    const file = await open(await localXml(project),'r');
    try {
      const start = Buffer.alloc(4096);
      const {bytesRead} = await file.read(start,0,start.length,0);
      if (!/^\s*(?:<\?xml[^>]+>\s*)?<BrowserAutomationStudioProject(?:\s|>)/.test(start.toString('utf8',0,bytesRead))) return null;
      const hash = createHash('sha256');
      for await (const chunk of file.createReadStream({start:0,autoClose:false})) hash.update(chunk);
      return hash.digest('hex');
    } finally { await file.close(); }
  } catch { return null; }
}

// A fixed Windows helper performs all writes. Paths are data in the environment, never command text.
// File.Replace preserves destination ACLs and places the previous file beside the replacement.
const saveCommand = String.raw`
$ErrorActionPreference = 'Stop'
function AssertLocal([string]$path) {
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($path))
  if ($drive.DriveType -notin 'Fixed','Removable','Ram') { throw 'drive' }
  while ($path) {
    if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
    $path = [IO.Path]::GetDirectoryName($path)
  }
}
function CheckXml($stream) {
  $options = [Xml.XmlReaderSettings]::new()
  $options.DtdProcessing = [Xml.DtdProcessing]::Prohibit
  $options.XmlResolver = $null
  $stream.Position = 0
  $reader = [Xml.XmlReader]::Create($stream,$options)
  try {
    if ($reader.MoveToContent() -ne 'Element' -or $reader.Name -cne 'BrowserAutomationStudioProject' -or $reader.NamespaceURI) { throw 'root' }
    $scripts = 0
    while ($reader.Read()) {
      if ($reader.NodeType -eq 'Element' -and $reader.Depth -eq 1 -and $reader.Name -ceq 'Script' -and !$reader.NamespaceURI) { $scripts++ }
    }
    if ($scripts -ne 1) { throw 'script' }
  } finally { $reader.Dispose() }
}
function FileHash($stream) {
  $stream.Position = 0
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
# Record mode may omit an embedded module from the Studio snapshot. Retain
# missing modules and restore the original defaults for environment inputs.
function ReadProject($stream) {
  $doc = [Xml.XmlDocument]::new()
  $doc.PreserveWhitespace = $true
  $doc.XmlResolver = $null
  $stream.Position = 0
  $doc.Load($stream)
  return $doc
}
$phase = 2
try {
  $p = $env:BAS_SAVE_TARGET
  $snapshot = $env:BAS_SAVE_SNAPSHOT
  $previous = $env:BAS_SAVE_PREVIOUS
  $tmp = $previous + '.tmp'
  AssertLocal $p
  AssertLocal $snapshot
  $lock = [IO.FileStream]::new($p + '.bas-save.lock',[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::DeleteOnClose)
  $source = [IO.File]::Open($p,'Open','Read',([IO.FileShare]::Read -bor [IO.FileShare]::Delete))
  $saved = [IO.File]::OpenRead($snapshot)
  $phase = 3
  CheckXml $source
  CheckXml $saved
  $phase = 4
  if ((FileHash $source) -cne $env:BAS_SAVE_OLD -or (FileHash $saved) -cne $env:BAS_SAVE_NEW) { throw 'changed' }
  $phase = 5
  $retained = 0
  $restored = 0
  if ($env:BAS_SAVE_RECORD -eq '1') {
    # Both streams have already passed CheckXml with DTD processing disabled.
    $original = ReadProject $source
    $draft = ReadProject $saved
    $modules = $draft.DocumentElement.SelectSingleNode('Modules')
    foreach ($item in $original.DocumentElement.SelectNodes('Modules/Module')) {
      $name = $item.GetAttribute('Name')
      if (!$modules -or !$name) { throw 'modules' }
      if (!@($modules.SelectNodes('Module') | Where-Object { $_.GetAttribute('Name') -ceq $name }).Count) {
        [void]$modules.AppendChild($draft.ImportNode($item,$true))
        $retained++
      }
    }
    foreach ($key in ($env:BAS_SAVE_KEYS -split ',')) {
      if (!$key) { continue }
      if ($key -cnotmatch '^[A-Za-z_][A-Za-z0-9_]*$') { throw 'key' }
      $path = "ModelList/Model[Name='$key']/Value"
      $old = $original.DocumentElement.SelectNodes($path)
      $new = $draft.DocumentElement.SelectNodes($path)
      if ($old.Count -ne 1 -or $new.Count -ne 1) { throw 'resource' }
      [void]$new[0].ParentNode.ReplaceChild($draft.ImportNode($old[0],$true),$new[0])
      $restored++
    }
  }
  $stage = [IO.File]::Open($tmp,'CreateNew','ReadWrite','None')
  $created = $true
  try {
    if ($retained -or $restored) { $draft.Save($stage) }
    else { $saved.Position = 0; $saved.CopyTo($stage) }
    $stage.Flush($true)
    CheckXml $stage
    $digest = FileHash $stage
    if (!$retained -and !$restored -and $digest -cne $env:BAS_SAVE_NEW) { throw 'changed' }
  } finally { $stage.Dispose() }
  [Console]::WriteLine("ready $digest $retained $restored")
  if ([Console]::ReadLine() -cne 'commit') { throw 'cancelled' }
  $phase = 4
  AssertLocal $p
  AssertLocal $tmp
  if ([IO.File]::Exists($previous)) { throw 'backup' }
  $check = [IO.File]::OpenRead($p)
  try { if ((FileHash $check) -cne $env:BAS_SAVE_OLD) { throw 'changed' } }
  finally { $check.Dispose() }
  $check = [IO.File]::OpenRead($tmp)
  try { if ((FileHash $check) -cne $digest) { throw 'changed' } }
  finally { $check.Dispose() }
  $phase = 6
  [IO.File]::Replace($tmp,$p,$previous,$false)
  $created = $false
} catch { exit $phase }
finally {
  if ($saved) { $saved.Dispose() }
  if ($source) { $source.Dispose() }
  if ($created -and [IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
  if ($lock) { $lock.Dispose() }
}
`;

async function commit(env,verify) {
  const shell = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const child = spawn(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',saveCommand],{
    env:{...process.env,...env},windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:20000
  });
  const closed = new Promise(resolve => {
    child.once('error',()=>resolve(-1));
    child.once('close',code=>resolve(code));
  });
  child.stdin.on('error',()=>{}); // A helper that has already refused the commit may close stdin first.
  let prepared;
  try {
    let output = '';
    for await (const part of child.stdout) {
      output += part;
      const match=/^ready ([a-f0-9]{64}) (\d+) (\d+)\r?\n$/.exec(output);
      if (match && !child.stdin.writableEnded) {
        prepared={next:match[1],retainedModules:+match[2],restoredDefaults:+match[3]};
        await verify();
        child.stdin.end('commit\n');
      }
    }
  } finally {
    if (!child.stdin.writableEnded) child.stdin.end();
    await closed;
  }
  const code = await closed;
  if (code === 2) throw Error('XML занят, расположен на сетевом диске или недоступен для записи.');
  if (code === 3) throw Error('Исходник или снимок не является корректным XML-проектом BAS.');
  if (code === 4) throw Error(conflict);
  if (code !== 0 || !prepared) throw Error('BAS не подтвердил замену XML. Проверьте исходник и резервную копию ' + env.BAS_SAVE_PREVIOUS);
  return prepared;
}

export async function saveProject(c,{project,revision,diskStamp}) {
  function verify(state) {
    if (!revision || state?.project !== project || state.revision !== revision || state.busy !== false)
      throw Error('Проект, его версия или состояние BAS изменились. Перечитайте bas_read.');
  }
  const initial=await c.request('status');
  verify(initial);
  const session=c.session && initial.workingProject && same(initial.workingProject,c.session.working)?c.session:null;
  if ((session && session.sourceStamp!==diskStamp) || !/^[a-f0-9]{64}$/.test(diskStamp) ||
      await projectStamp(project) !== diskStamp) throw Error(conflict);
  const target = await localXml(project);
  const snapshot = await c.request('backup',{project,revision},36000);
  verify(snapshot);
  verify(await c.request('status'));
  if (await projectStamp(project) !== diskStamp) throw Error(conflict);
  const backup = await localXml(snapshot.backup);
  const root = join(session?.cwd||await runtime(),'..','..','projectbackups');
  const prefix = basename(target).slice(0,-4) + '.';
  if (same(backup,target) || !same(dirname(dirname(backup)),root) ||
      !/^\d{4}\.\d{2}\.\d{2}$/.test(basename(dirname(backup))) ||
      !basename(backup).toLowerCase().startsWith(prefix.toLowerCase()) ||
      !/^\d{2}\.\d{2}\.\d{2}\.\d{3}\.xml$/i.test(basename(backup).slice(prefix.length)))
    throw Error('BAS вернул неожиданный путь снимка. Сохранение отменено.');
  const snapshotStamp = await projectStamp(backup);
  if (!snapshotStamp) throw Error('Не удалось проверить XML-снимок BAS.');
  const previous = target + '.' + randomUUID() + '.bak';
  const {next,retainedModules,restoredDefaults}=await commit({
    BAS_SAVE_TARGET:target,BAS_SAVE_SNAPSHOT:backup,BAS_SAVE_PREVIOUS:previous,
    BAS_SAVE_RECORD:session?'1':'0',BAS_SAVE_KEYS:session?.protectedKeys?.join(',')||'',
    BAS_SAVE_OLD:diskStamp,BAS_SAVE_NEW:snapshotStamp},async()=>verify(await c.request('status')));
  const old = createHash('sha256');
  const file = await open(previous,'r');
  try { for await (const chunk of file.createReadStream({autoClose:false})) old.update(chunk); }
  finally { await file.close(); }
  if (old.digest('hex') !== diskStamp || await projectStamp(project) !== next)
    throw Error('Проверка после записи не пройдена. Сверьте исходник и предыдущий файл ' + previous);
  if (session?.id && (await recordSession(c.dir))?.id===session.id)
    await bindRecord(c.dir,{...session,sourceStamp:next},session.pid);
  return {project, revision, diskStamp:next, previous:previous.replaceAll('\\','/'), backup:snapshot.backup,
    ...(session?{retainedModules,restoredDefaults}:{})};
}
