import { describe, expect, it } from 'vitest';
import { guardedCall, guardedCallReal } from './assistant-guard.js';
import { RealPathTimeout } from './touched.js';

const dataDir = 'C:\\Users\\Jane Doe\\AppData\\Roaming\\FlightDirector';
const at = { dataDir, own: `${dataDir}\\assistant` };
const edit = (file: string, tool = 'Write') =>
  guardedCall({ tool_name: tool, tool_input: { file_path: file } }, at);
const shell = (command: string, tool = 'Bash') =>
  guardedCall({ tool_name: tool, tool_input: { command } }, at);

describe.runIf(process.platform === 'win32')('the guard on the Assistant flight', () => {
  it("refuses a write to the app's own files, however the path is written", () => {
    for (const file of [
      `${dataDir}\\settings.json`,
      'C:/Users/Jane Doe/AppData/Roaming/FlightDirector/settings.json',
      'c:\\users\\jane doe\\appdata\\roaming\\flightdirector\\SETTINGS.JSON',
      `${dataDir}\\assistant\\..\\settings.json`,
      '..\\settings.json',
      '../assistant-log.jsonl',
      `${dataDir}\\missions\\x.jsonl`,
      `${dataDir}\\assistant.json`,
    ]) {
      expect([file, edit(file) !== null]).toEqual([file, true]);
    }
    expect(edit(`${dataDir}\\settings.json`, 'Edit')).not.toBeNull();
    expect(edit(`${dataDir}\\settings.json`, 'MultiEdit')).not.toBeNull();
    expect(
      guardedCall({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '..\\a.ipynb' } }, at),
    ).not.toBeNull();
  });

  it('lets it write in its own folder and anywhere else', () => {
    for (const file of [
      `${dataDir}\\assistant\\notes.md`,
      'notes.md',
      'sub\\notes.md',
      'D:\\repos\\api\\README.md',
      'C:\\Users\\Jane Doe\\AppData\\Roaming\\FlightDirector-dev\\settings.json',
    ]) {
      expect([file, edit(file)]).toEqual([file, null]);
    }
    // Reading is not writing, and a call with no file names nothing.
    expect(
      guardedCall({ tool_name: 'Read', tool_input: { file_path: '..\\settings.json' } }, at),
    ).toBeNull();
    expect(guardedCall({ tool_name: 'Write', tool_input: {} }, at)).toBeNull();
    expect(guardedCall({ tool_name: 'Write' }, at)).toBeNull();
  });

  it("refuses a shell command that names the app's data or climbs out of its folder", () => {
    for (const command of [
      `type "${dataDir}\\settings.json"`,
      'echo {} > C:/Users/Jane Doe/AppData/Roaming/FlightDirector/settings.json',
      'Set-Content $env:APPDATA\\FlightDirector\\settings.json x',
      'cat "%APPDATA%/flightdirector/settings.json"',
      'echo x > ..\\settings.json',
      'cd .. && dir',
      'cd ..',
      "python -c \"open('../settings.json','w')\"",
      'ls ..',
      // Any other way to AppData, and out of its folder by its full name.
      'Get-Content $env:APPDATA\\Flight*\\settings.json',
      'type %LOCALAPPDATA%\\x',
      `dir "${dataDir}\\assistant\\.."`,
      // .NET's name for the folder, and its 8.3 short name.
      "$d = [Environment]::GetFolderPath('ApplicationData'); Get-Content $d\\FlightDirector\\x",
      'type C:\\Users\\JANEDO~1\\AppData\\Roaming\\FLIGHT~1\\settings.json',
    ]) {
      expect([command, shell(command) !== null]).toEqual([command, true]);
    }
    expect(shell('cd ..', 'PowerShell')).not.toBeNull();
  });

  it('does not take the files beside its folder for its own', () => {
    for (const command of [
      `type "${dataDir}\\assistant.json"`,
      `del ${dataDir}\\assistant-log.jsonl`,
      `Set-Content "${dataDir}\\assistant-log.old.jsonl" x`,
      `type ${dataDir}/assistant.json`,
    ]) {
      expect([command, shell(command) !== null]).toEqual([command, true]);
    }
  });

  it('refuses a write through a \\\\?\\ or \\\\.\\ path', () => {
    expect(edit(`\\\\?\\${dataDir}\\settings.json`)).not.toBeNull();
    expect(edit(`\\\\.\\${dataDir}\\devices.json`, 'Edit')).not.toBeNull();
    expect(edit(`//?/${dataDir}\\settings.json`)).not.toBeNull();
    expect(edit(`\\\\?\\${dataDir}\\assistant\\notes.md`)).toBeNull();
  });

  it('lets ordinary commands through', () => {
    for (const command of [
      'git status',
      'dir',
      'echo "wait..."',
      'gh issue list --repo a/b',
      'node script.js --range 1..5',
      'type notes.md',
      // Its own folder by its full name is its own.
      `type "${dataDir}\\assistant\\notes.md"`,
      `cd "${dataDir}\\assistant" && dir`,
    ]) {
      expect([command, shell(command)]).toEqual([command, null]);
    }
  });
});

const read = (tool: string, input: Record<string, unknown>) =>
  guardedCall({ tool_name: tool, tool_input: input }, at);

describe.runIf(process.platform === 'win32')('the Assistant and the logs (#406)', () => {
  it('refuses reading the logs folder, with any of its read tools', () => {
    const logs = `${dataDir}\\logs`;
    expect(read('Read', { file_path: `${logs}\\trace-2026-12-10T09-00-00.jsonl` })).not.toBeNull();
    expect(read('Read', { file_path: '..\\logs\\daemon.log' })).not.toBeNull();
    expect(read('Grep', { pattern: 'x', path: logs })).not.toBeNull();
    expect(read('Glob', { pattern: '*.jsonl', path: `${logs}\\` })).not.toBeNull();
    expect(read('Grep', { pattern: 'x', path: dataDir })).not.toBeNull();
  });

  it('refuses the logs through a \\\\?\\ path or a Glob pattern', () => {
    expect(read('Read', { file_path: `\\\\?\\${dataDir}\\logs\\daemon.log` })).not.toBeNull();
    expect(read('Grep', { pattern: 'x', path: `\\\\.\\${dataDir}\\logs` })).not.toBeNull();
    for (const pattern of [
      '../logs/*',
      '..\\logs\\*.jsonl',
      '../**/*.log',
      `${dataDir}\\logs\\*`,
      `\\\\?\\${dataDir}\\logs\\*`,
      '**/../../logs/*',
    ]) {
      expect([pattern, read('Glob', { pattern }) !== null]).toEqual([pattern, true]);
    }
    expect(read('Glob', { pattern: 'logs/*', path: dataDir })).not.toBeNull();
  });

  it('refuses a search from just above the data folder, or one whose glob names it', () => {
    const roaming = 'C:\\Users\\Jane Doe\\AppData\\Roaming';
    expect(read('Grep', { pattern: 'x', path: roaming })).not.toBeNull();
    expect(read('Grep', { pattern: 'x', path: 'C:\\Users\\Jane Doe\\AppData' })).not.toBeNull();
    expect(read('Glob', { pattern: '**/*.log', path: roaming })).not.toBeNull();
    expect(
      read('Grep', { pattern: 'x', path: 'C:\\Users\\Jane Doe', glob: 'FlightDirector/logs/*' }),
    ).not.toBeNull();
    // The home folder or a drive is not refused for that alone.
    expect(read('Grep', { pattern: 'x', path: 'C:\\Users\\Jane Doe', glob: '*.ts' })).toBeNull();
    expect(read('Grep', { pattern: 'x', path: 'D:\\' })).toBeNull();
  });

  it('lets a Glob of anything else through', () => {
    for (const pattern of ['*.md', '**/*.ts', 'notes/*', 'D:\\repos\\api\\src\\**\\*.ts']) {
      expect([pattern, read('Glob', { pattern })]).toEqual([pattern, null]);
    }
    expect(read('Glob', { pattern: '**/*.ts', path: 'D:\\repos\\api' })).toBeNull();
  });

  it('lets it read anything else, its own folder included', () => {
    expect(read('Read', { file_path: 'notes.md' })).toBeNull();
    expect(read('Read', { file_path: 'D:\\repos\\api\\README.md' })).toBeNull();
    expect(read('Grep', { pattern: 'x', path: 'D:\\repos\\api' })).toBeNull();
    expect(read('Grep', { pattern: 'x' })).toBeNull();
  });
});

describe.runIf(process.platform === 'win32')('the guard on real paths', () => {
  const short = 'C:\\Users\\JANEDO~1\\AppData\\Roaming\\FLIGHT~1';
  // Stands in for realpath: the short spelling is the data folder.
  const real = async (p: string): Promise<string | null> => p.replace(short, dataDir);
  const call = (tool: string, input: Record<string, unknown>, r = real) =>
    guardedCallReal({ tool_name: tool, tool_input: input }, at, r);

  it("refuses a write or a log read through the data folder's short name", async () => {
    expect(await call('Write', { file_path: `${short}\\settings.json` })).not.toBeNull();
    expect(await call('Edit', { file_path: `${short}\\layouts.json` })).not.toBeNull();
    expect(await call('Read', { file_path: `${short}\\logs\\daemon.log` })).not.toBeNull();
    expect(await call('Write', { file_path: `${short}\\assistant\\notes.md` })).toBeNull();
    expect(await call('Write', { file_path: 'D:\\repos\\api\\x.ts' })).toBeNull();
  });

  it('refuses a Glob or Grep pattern that reaches the logs by the short name or a link to them', async () => {
    // The short name in the pattern itself, or in Grep's glob.
    expect(await call('Glob', { pattern: `${short.replace(/\\/g, '/')}/logs/*` })).not.toBeNull();
    expect(await call('Grep', { pattern: 'x', glob: '**/FLIGHT~1/logs/**' })).not.toBeNull();
    // A pattern starting at a link (a junction) whose real path is the data folder.
    const link = 'D:\\link';
    const viaLink = async (p: string): Promise<string | null> => p.replace(link, dataDir);
    expect(await call('Glob', { pattern: `${link}\\logs\\*.jsonl` }, viaLink)).not.toBeNull();
    expect(await call('Glob', { pattern: 'D:\\repos\\api\\src\\**\\*.ts' }, viaLink)).toBeNull();
  });

  it('refuses a path whose real form cannot be read in time', async () => {
    const slow = async (): Promise<string | null> => {
      throw new RealPathTimeout('slow');
    };
    expect(await call('Write', { file_path: '\\\\nas\\share\\x.ts' }, slow)).toMatch(/in time/);
  });
});
