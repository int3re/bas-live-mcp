import {lstat,mkdir} from 'node:fs/promises';
import {join} from 'node:path';

// BAS writes <process id>.ini with StartupScript relative to its working
// directory. Without s/ a navigation can succeed but native selectors fail.
// Never share the installation's settings or follow a junction to another run.
export async function ensureWorkerSettings(cwd) {
  const path=join(cwd,'s');
  try {
    await mkdir(path);
  } catch (e) {
    if (e.code!=='EEXIST') throw e;
    const stat=await lstat(path);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw Error('Для запуска BAS нужен отдельный обычный каталог s в рабочей папке.');
  }
}
