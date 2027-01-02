// Windows PowerShell 5.1 needs a console-compatible parent even when hidden.
// This detached Node relay survives the test's first MCP connection closing.
import {spawn} from 'node:child_process';
import {maintain,markDemo,workspace} from './session-storage.mjs';
import {dirname} from 'node:path';
import {desktopCommand,desktopShell} from './background-desktop.mjs';
const [kind,id]=process.argv.slice(2);
const demo=kind==='demo'?dirname(process.cwd()):undefined;
if (!demo && (!process.env.BAS_MCP_TEST_OWNER || !['record','studio','run'].includes(kind)))
  throw Error('Expected a disposable BAS fixture');
if(demo) await markDemo(demo,'started');
const host=spawn(desktopShell(),desktopCommand(kind,id),{
  windowsHide:true,shell:false,stdio:['ignore','inherit','ignore']
});
host.once('error',()=>{process.exitCode=125;});
host.once('exit',async code=>{
  process.exitCode=code??125;
  process.chdir(workspace);
  if(demo) await markDemo(demo,'closed');
  await maintain({settle:true});
});
