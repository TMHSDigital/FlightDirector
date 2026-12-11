// Every test file starts with TEMP and TMP written out long. A runner's temp folder can be an 8.3
// short path (its user folder as RUNNER~1), and git always reports the long form, so tests that build
// their folders under it would compare one with the other (#337). The daemon expands 8.3 names
// where it takes folders in (path-list.ts, longPath); its own tests cover that with a short path.
import { realpathSync } from 'node:fs';
import os from 'node:os';

if (process.platform === 'win32') {
  const long = realpathSync.native(os.tmpdir());
  process.env.TEMP = long;
  process.env.TMP = long;
}
