import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {runtime} from '../connection.mjs';

test('portable BAS discovery respects explicit, sibling and profile paths in that order', async t => {
  const tmp = await realpath(tmpdir());
  const root = await mkdtemp(join(tmp,'bas-runtime-path-'));
  t.after(async () => {
    const path = await realpath(root);
    assert.equal(dirname(path),tmp);
    assert.match(basename(path),/^bas-runtime-path-[a-zA-Z0-9]+$/);
    await rm(path,{recursive:true});
  });
  const localApps = join(root,'portable','apps');
  const env = {APPDATA:join(root,'Профиль BAS')};
  const profile = join(env.APPDATA,'BrowserAutomationStudio','apps');
  const find = () => runtime({env,localApps});
  async function marker(parent,version) {
    const path = join(parent,version);
    await mkdir(path,{recursive:true});
    await writeFile(join(path,'BrowserAutomationStudio.exe'),'');
    return path;
  }

  await assert.rejects(find(),/BAS_RUNTIME/);
  const standard = await marker(profile,'31.3.4');
  assert.equal(await find(),standard);
  await mkdir(join(localApps,'31.3.4'),{recursive:true});
  await marker(localApps,'not-a-version');
  assert.equal(await find(),standard);
  await assert.rejects(runtime({env:{},localApps}),/BAS_RUNTIME/);

  await marker(localApps,'31.9.9');
  const newest = await marker(localApps,'31.10.0');
  assert.equal(await find(),newest);
  const verified = await marker(localApps,'31.3.4');
  assert.equal(await find(),verified);
  await mkdir(join(localApps,'31.5.0'),{recursive:true});
  assert.equal(await find(),verified);
  const updated = await marker(localApps,'31.5.0');
  assert.equal(await find(),updated);
  // An absent explicit path must never silently select an installed Studio.
  env.BAS_RUNTIME = join(root,'isolated','31.3.4');
  assert.equal(await find(),env.BAS_RUNTIME);
});
