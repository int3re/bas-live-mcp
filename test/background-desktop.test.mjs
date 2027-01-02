// Static contracts and request validation only. Never starts BAS or PowerShell.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {desktopCommand,fixtureOwner} from '../background-desktop.mjs';

const id='31d688ec-bd32-435c-8f75-14936f869c33';
const file=name=>fileURLToPath(new URL('../'+name,import.meta.url));
const source=name=>readFile(file(name),'utf8');

test('only fixed private desktop commands are possible',()=>{
  for (const kind of ['studio','record','run','runtime','demo','dialog']) {
    const cmd=desktopCommand(kind,id);
    assert.deepEqual(cmd.slice(-4),['-Kind',kind,'-SessionId',id]);
    assert.ok(cmd.includes('-NonInteractive') && cmd.includes('-File'));
    assert.ok(!cmd.includes('-Command'));
  }
  for (const bad of ['Default','WinSta0\\Default',id+' ',id+' -File x.ps1',''])
    assert.throws(()=>desktopCommand('run',bad));
  assert.throws(()=>desktopCommand('unknown',id));
  for (const kind of ['check','fields']) {
    assert.throws(()=>desktopCommand(kind,id,-1));
    assert.deepEqual(desktopCommand(kind,id,42).slice(-2),['-StudioPid','42']);
  }
});

test('only generated, disposable fixtures can be tied to the test process',()=>{
  assert.equal(fixtureOwner(file('.lab/vidu-01ab23ff/native.xml'),'105'),'105');
  assert.equal(fixtureOwner(file('.lab/vidu-01ab23ff/other.xml'),'105'),undefined);
  for (const name of ['.lab/demo.xml','.lab/traffic.xml','.lab/record-aAbB89/Проект 6.xml','examples/test_vidu_browser.xml','examples/test_vidu_browser_fixed.xml','.lab/vidu-01ab23ff/source.mcp-workers-0123456789.xml'])
    assert.equal(fixtureOwner(file(name),'105'),'105');
  for (const name of ['../demo.xml','.lab/native.xml','.lab/other.xml','examples/vidu.xml','examples/test_vidu_browser_fixed_copy.xml','.lab/vidu-01ab23ff/source.xml','other/source.mcp-workers-0123456789.xml'])
    assert.equal(fixtureOwner(file(name),'105'),undefined);
  assert.equal(fixtureOwner(file('.lab/demo.xml'),undefined),undefined);
  assert.equal(fixtureOwner(file('.lab/demo.xml'),'0'),undefined);
});

test('every BAS launch path uses the private desktop without a foreground fallback',async()=>{
  for (const name of ['open.mjs','autopilot-runtime.mjs','runtime-check.mjs','worker-check.mjs',
      'worker-dom-check.mjs','worker-exe-check.mjs']) {
    const code=await source(name);
    assert.match(code,/await launchBackground\(/,name);
    assert.doesNotMatch(code,/\bspawn\(|Start-Process\b/,name);
  }
  const code=await source('background-desktop.cs');
  assert.match(code,/start\.desktop=name;/);
  const check=code.indexOf('CheckIsolation(desktop,name);',code.indexOf('static int Run('));
  assert.ok(check>=0 && check<code.indexOf('if (!CreateProcess('));
  assert.doesNotMatch(code,/\b(SwitchDesktop|SetForegroundWindow|BringWindowToTop|ShowWindow)\s*\(/);
  assert.match(await source('bas-dialog.mjs'),/desktopCommand\('dialog',desktop\)/);
});
