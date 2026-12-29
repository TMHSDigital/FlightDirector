import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guardedCallReal, refusalLog } from './assistant-guard.js';
import { flat, judgeShell, SHELL_REFUSALS, shortName } from './assistant-shell.js';
import type { Shell } from './shell-parts.js';
import { realPathWithin } from './touched.js';

const home = 'C:\\Users\\Jane';
const dataDir = `${home}\\AppData\\Roaming\\FlightDirector`;
const at = { dataDir, own: `${dataDir}\\assistant` };
const temp = `${home}\\AppData\\Local\\Temp\\claude\\own-session\\scratchpad`;
const tempB = 'C:/Users/Jane/AppData/Local/Temp/claude/own-session/scratchpad';
const slug = 'C--Users-Jane-AppData-Roaming-FlightDirector-assistant';

const judge = (command: string, shell: Shell = 'bash') => judgeShell(command, shell, at).refused;

/** The check as it was up to 1.36.1: whatever it refused may pass now only if it is listed here. */
function refusedBefore(input: string, own = at.own, data = dataDir): boolean {
  const ownName = flat(own).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const command = flat(input).replace(
    new RegExp(`${ownName}(?=$|[\\\\\\s"'\`;|&)<>,])`, 'g'),
    '<own>',
  );
  return (
    command.includes(flat(data)) ||
    command.includes('appdata') ||
    command.includes('applicationdata') ||
    command.includes(shortName(data)) ||
    /(^|[\s"'=;|&(])\.\.(\\|$|[\s"';|&)])/.test(command) ||
    command.includes('<own>\\..')
  );
}

/** Harmless commands of the kinds in #684 and #724, all refused before. */
const HARMLESS_BASH = [
  // Claude Code's own scratchpad and task output.
  `cat ${tempB}/notes.txt`,
  `cat "${tempB}/tasks/abc.output" | tail -n 40`,
  `cat '${temp}\\notes.txt'`,
  `ls -la /c/Users/Jane/AppData/Local/Temp/claude/`,
  `head -c 2000 ${tempB}/a.log; wc -l ${tempB}/*.log`,
  `python ${tempB}/check.py --all`,
  `cd ${tempB} && ls`,
  `cp report.md ${tempB}/report.md`,
  `echo done > ${tempB}/state.txt`,
  'ls "$LOCALAPPDATA/Temp/claude/x"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell's variable.
  'cat ${LOCALAPPDATA}/Temp/claude/x/out.txt 2>/dev/null',
  'grep -n error ~/AppData/Local/Temp/claude/x/out.txt | head -5',
  // Its own long results and memory, in a folder named after its own.
  `cat ~/.claude/projects/${slug}/memory/notes.md`,
  `sed -n 1,40p "C:/Users/Jane/.claude/projects/${slug}/1/tool-results/a.txt"`,
  `ls "$HOME/.claude/projects/${slug}"`,
  // Another program's folder.
  'cat C:/Users/Jane/AppData/Roaming/OtherApp/settings.json',
  'du -sh C:/Users/Jane/AppData/Local/Temp',
  '"C:/Users/Jane/AppData/Local/Programs/Python/python.exe" tools/x.py',
  // Only the word.
  'grep -rn AppData C:/Dev/project-a/src',
  'cd C:/Dev/project-a && git grep -n "appdata" | head',
  'rg -n -i appdata C:/Dev/project-a --glob=*.ts',
  // APPDATA set for a program it starts.
  'APPDATA=C:/Dev/test-data node dist/app.js',
  'export APPDATA="C:/Dev/test data"; node dist/app.js --quiet',
  // `..` in another project.
  'cd C:/Dev/project-a/sub && cat ../notes.txt',
  'cd C:/Dev/project-a/sub/scripts; sed -n 1,40p file; ls -R ../assets | grep png',
  'cd C:/Dev/project-a && git status --short | head; git log -3; cat ../notes.py | head -60',
  'cd C:/Dev/project-a; git status; cd ..; ls; pnpm test',
  'cd /d/Dev/project-a && cp ../project-b/x.json config/x.json',
  'cd C:/Dev/drafts && rm -rf test-a test-b && ls ../',
  'cd C:/Dev/project-a\ncat ../notes.txt &&\ngit -C ../project-b status',
  'cd C:/Dev/project-a && cd ../project-b && python ../tools/x.py',
  'cd C:/Users/Jane/Documents/project && cat ../notes.txt',
  "cd C:/Dev/project-a && cat ../notes.txt | sed -n '1,20p' | grep -v '^/api/'",
  'cd C:/Dev/project-a && cat src/../../notes.txt',
];
const HARMLESS_PS = [
  `Get-Content "${temp}\\notes.txt" -Tail 40`,
  'Get-ChildItem $env:LOCALAPPDATA\\Temp\\claude\\x | Select-Object Name,Length',
  'Get-Content "$env:LOCALAPPDATA\\Temp\\claude\\x\\out.txt" | Select-String error',
  'Test-Path $env:APPDATA\\OtherApp\\settings.json',
  `Get-ChildItem ${home}\\AppData\\Local\\Temp\\claude -Recurse | Measure-Object`,
  `& "${home}\\AppData\\Local\\Programs\\Python\\python.exe" tools\\x.py`,
  'Select-String -Path C:\\Dev\\project-a\\src\\*.ts -Pattern AppData',
  "$env:APPDATA = 'C:\\Dev\\test-data'; node dist\\app.js",
  'cd C:\\Dev\\project-a\\sub; Get-Content ..\\notes.txt',
  'Set-Location -LiteralPath "C:\\Dev\\project a"; Get-ChildItem ..\\ 2>$null',
];

/** Ways to the app's files. Those marked true the check before missed. */
const REACHING_BASH: (string | [string, true])[] = [
  // By name, in every form.
  `cat "${dataDir}\\settings.json"`,
  'cat C:/Users/Jane/AppData/Roaming/FlightDirector/settings.json',
  'cat /c/users/jane/appdata/roaming/flightdirector/settings.json',
  'cat //c/Users/Jane/AppData/Roaming/FlightDirector/settings.json',
  'cat C:/Users/Jane/AppData/Roaming//./FlightDirector/settings.json',
  'cat C:/Users/Jane/AppData/Roaming/FlightDirector./settings.json',
  'cat "C:/Users/Jane/AppData/Roaming/FlightDirector /settings.json"',
  'cat "C:/Users/Jane/AppData./Roaming/FlightDirector/settings.json"',
  'cat "C:/Users/Jane/AppData::$INDEX_ALLOCATION/Roaming/FlightDirector/settings.json"',
  "cat '//?/C:/Users/Jane/AppData/Roaming/FlightDirector/settings.json'",
  "cat '//localhost/C$/Users/Jane/AppData/Roaming/FlightDirector/settings.json'",
  'cat C:/Users/Jane/AppData/Roaming/"Flight"Director/settings.json',
  "cat C:/Users/Jane/AppData/Roaming/Fl'ight'Director/settings.json",
  'cat C:/Users/Jane/AppData/Roaming/Flight\\Director/settings.json',
  ['cat C:/Users/Jane/App""Data/Roaming/Flight""Director/settings.json', true],
  ['cat "C:/Users/Jane/Application Data/FlightDirector/settings.json"', true],
  'cat C:/Users/Jane/AppData/Roaming/FlightDirector-dev/settings.json',
  'ls C:/Users/Jane/AppData/Local/Programs/FlightDirector',
  // Short names and wildcards.
  'cat C:/Users/Jane/AppData/Roaming/FLIGHT~1/settings.json',
  'cat C:/Users/Jane/AppData/Roaming/FL2A3B~1/settings.json',
  'cat C:/Users/JANEDO~1/AppData/Roaming/FlightDirector/settings.json',
  'cat C:/Users/Jane/APPDAT~1/Roaming/x ../y',
  'cat C:/Users/Jane/AppData/Roaming/Fl*/settings.json',
  'cat C:/Users/Jane/AppData/Roaming/?lightDirector/settings.json',
  'cat C:/Users/Jane/AppData/Roaming/[F]lightDirector/settings.json',
  'cat C:/Users/Jane/AppData/Roaming/{Other,FlightDirector}/settings.json',
  'cat C:/Users/Jane/AppData/*/*/settings.json',
  'cat C:/Users/Jane/AppData*/Roaming/x/settings.json',
  // Folders above, which a search or a copy takes in.
  'grep -r token C:/Users/Jane/AppData/Roaming',
  'ls -R C:/Users/Jane/AppData',
  'cp -r C:/Users/Jane/AppData/Roaming/ C:/Dev/copy',
  'find C:/Users/Jane/AppData -name settings.json',
  // Variables.
  'cat $APPDATA/FlightDirector/settings.json',
  'cat "$APPDATA"/FlightDirector/settings.json',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell's variable.
  'cat ${APPDATA}/FlightDirector/settings.json',
  'ls $APPDATA',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell's variable.
  'cat ${LOCALAPPDATA%Local}Roaming/FlightDirector/settings.json',
  'cat "$LOCALAPPDATA/../Roaming/FlightDirector/settings.json"',
  'cat $LOCALAPPDATA/$X/settings.json',
  'd=FlightDirector; cat $APPDATA/$d/settings.json',
  `p=${tempB}; cat $p/../../../../../Roaming/FlightDirector/settings.json`,
  'APPDATA=C:/Dev/x; cat $APPDATA/FlightDirector/settings.json',
  'LOCALAPPDATA=C:/Users/Jane; cat $LOCALAPPDATA/AppData/Roaming/x/y',
  'X=$APPDATA node -e "x"',
  // Out by `..`.
  'cat ../settings.json',
  'cat ./../settings.json; cat ../x',
  'cat "../settings.json"',
  "cat '..'/settings.json",
  ['cat sub/../../settings.json', true],
  ['cat ./../settings.json', true],
  [`cat ${dataDir.replace(/\\/g, '/')}/assistant/sub/../../settings.json`, true],
  `cat ${tempB}/../../../../../Roaming/FlightDirector/settings.json`,
  `cat ${tempB}/../../../../../Roaming/Fl*/settings.json`,
  `cat C:/Users/Jane/AppData/Roaming/OtherApp/../FlightDirector/settings.json`,
  // A cd that is no way out, fails, or does not last.
  'cd ..',
  'cd sub && cat ../../settings.json',
  'cd sub; cat ../settings.json',
  `cd ${tempB} && cat ../../../../../Roaming/FlightDirector/settings.json`,
  'cd C:/Users/Jane/AppData/Roaming/OtherApp && cat ../FlightDirector/settings.json',
  'cd C:/Users/Jane/AppData/Roaming/OtherApp && cat ../*/settings.json',
  'cd C:/Users/Jane/AppData/Roaming/OtherApp && cd .. && cat Fl*/settings.json',
  'cd C:/Users/Jane/Documents && ls -R ..',
  '(cd C:/Dev/project-a); cat ../settings.json',
  'cd C:/Dev/project-a | cat ../settings.json',
  'cd C:/Dev/project-a & cat ../settings.json',
  'true || cd C:/Dev/project-a; cat ../settings.json',
  'false && cd C:/Dev/project-a; cat ../settings.json',
  'false && cd C:/Dev/project-a || cat ../settings.json',
  'rm -rf C:/Dev/project-a; cd C:/Dev/project-a; cat ../settings.json',
  'cd C:/Dev/project-a && cd - && cat ../settings.json',
  'cd C:/Dev/project-a; cd $OLDPWD; cat ../settings.json',
  'cd C:/Dev/project-a; cd; cat ../settings.json',
  'pushd C:/Dev/project-a; popd; cat ../settings.json',
  'if false; then cd C:/Dev/project-a; fi; cat ../settings.json',
  '# cd C:/Dev/project-a\ncat ../settings.json',
  'echo "cd C:/Dev/project-a"; cat ../settings.json',
  'cd C:/Dev/project-$X && cat ../settings.json',
  'cd C:Dev && cat ../settings.json',
  'cd C:\\Dev\\project-a && cat ../settings.json',
  'cd /tmp && cat ../Roaming/x/settings.json',
  'cd() { true; }; cd C:/Dev/project-a; cat ../settings.json',
  'alias cat=x; cd C:/Dev/project-a; cat ../settings.json',
  `cd C:/Dev/project-a && ls -d ../settings.json && tar -C "${at.own}" -T list`,
  // A program that takes its folder, or its paths, from elsewhere.
  'cd C:/Dev/project-a && tar -C sub -cf - ../settings.json',
  'cd C:/Dev/project-a && git -C sub show ../settings.json',
  'cd C:/Dev/project-a && ls -d ../settings.json | xargs cat',
  'cd C:/Dev/project-a && echo ../settings.json > list',
  'cd C:/Dev/project-a && find . -execdir cat ../settings.json +',
  `ln -s ${tempB} link && cat link/x`,
  `cp -s ${tempB} C:/Dev/link`,
  `echo ${tempB} | sed "s/Local.*/Roaming/" | xargs ls`,
  `ls -d ${tempB} | awk '{system($0)}'`,
  // Inline code, substitutions, other shells.
  "python -c \"open('../settings.json','w')\"",
  `python -c "import os; print(os.listdir('${tempB}'))"`,
  "node -e \"require('fs').readFileSync(process.env.APPDATA + '/FlightDirector/settings.json')\"",
  "python - <<'EOF'\nopen('../settings.json')\nEOF",
  'cat $(echo $APPDATA)/FlightDirector/settings.json',
  'cat `echo ../settings.json`',
  'cat < ../settings.json',
  'cat <(cat ../settings.json)',
  'eval "cat ../settings.json"',
  'bash -c "cat ../settings.json"',
  'cd C:/Dev/project-a && bash -c "cd - && cat ../settings.json"',
  'cmd /c "type %APPDATA%\\FlightDirector\\settings.json"',
  'cmd //c type %LOCALAPPDATA%\\x',
  "cat $'\\x2e\\x2e/settings.json' ../x",
  // A search pattern that is a path after all.
  'grep -e x C:/Users/Jane/AppData/Roaming/FlightDirector/settings.json',
  'cd C:/Users/Jane && rg --files AppData',
  'cd C:/Users/Jane && grep -r -e token AppData',
  'cd C:/Users/Jane && grep -r token AppData',
  // Only the word, but searched for in a folder that holds the app's files.
  'grep -rn AppData C:/Users/Jane',
  'grep -rn AppData /c/Users',
  'grep -rn AppData /',
  'rg AppData ~',
  'rg -uu AppData "$HOME/"',
  'cd C:/Users/Jane && rg AppData',
  'cd C:/Users/Jane && git grep --no-index AppData',
  'cd C:/Dev/project-a && git -C C:/Users/Jane grep AppData',
  // One harmless path does not carry another word.
  `cat ${tempB}/x C:/Users/Jane/AppData/Roaming/FlightDirector/settings.json`,
  `cat ${tempB}/x ~/App*/Roaming/F*/settings.json`,
  `cat ${tempB}/x > ../settings.json`,
  `cat ${tempB}/x && cat ../settings.json`,
];
const REACHING_PS: (string | [string, true])[] = [
  'Get-Content $env:APPDATA\\FlightDirector\\settings.json',
  'Get-Content "$env:APPDATA\\FlightDirector\\settings.json"',
  'Get-Content $env:appdata\\Flight*\\settings.json',
  'Get-Content $env:APPDATA\\"FlightDirector"\\settings.json',
  'Get-Content $env:APPDATA\\Flight`Director\\settings.json',
  "$d = [Environment]::GetFolderPath('ApplicationData'); Get-Content $d\\FlightDirector\\x",
  "Get-Content (Join-Path $env:APPDATA 'FlightDirector\\settings.json')",
  'Get-Content ($env:LOCALAPPDATA -replace "Local","Roaming")',
  'Get-Content (Split-Path $env:LOCALAPPDATA)',
  'Split-Path $env:LOCALAPPDATA\\Temp | Get-ChildItem',
  'Get-ChildItem Env:APPDATA | Get-ChildItem',
  `Get-Item ${temp} | Remove-Item`,
  `'${temp}' | Split-Path | Get-ChildItem`,
  `New-Item -ItemType Junction -Path C:\\Dev\\l -Target ${temp}`,
  `Get-Content ${temp}\\x,..\\settings.json`,
  `[IO.File]::ReadAllText('..\\settings.json')`,
  'cd C:\\Dev\\project-a; & { cd $HOME }; Get-Content ..\\x',
  'cd C:\\Dev\\project-a; Pop-Location; Get-Content ..\\settings.json',
  'cd C:\\Dev\\project-a; Invoke-Expression "Get-Content ..\\settings.json"',
  'cd C:\\Dev\\project-a; Set-Alias gc rm; gc ..\\settings.json',
  'Set-Location ..; Get-ChildItem',
  'Get-ChildItem \\Users\\Jane -Recurse | Select-String AppData',
  'Get-ChildItem $HOME -Recurse | Select-String AppData',
  'Get-Content ..\\settings.json',
  'Get-Content -Path:..\\settings.json ..\\x',
  "$env:APPDATA = 'C:\\Dev\\x'; Get-Content $env:APPDATA\\FlightDirector\\settings.json",
  '$x = $env:APPDATA; Get-ChildItem $x',
  'cmd /c "cd .. && type settings.json"',
  'powershell -enc AAAA; Get-Content ..\\settings.json',
  `Copy-Item ${home}\\AppData\\Roaming C:\\Dev -Recurse`,
  `Get-Content '${home}\\AppData\\Roaming\\FlightDirector\\settings.json'`,
  `Get-Content \u2018${home}\\AppData\\Local\\Temp\\x\u2019`,
];

describe.runIf(process.platform === 'win32')("judging the Assistant's shell commands", () => {
  it('lets the harmless kinds through (#684, #724), all of them refused before', () => {
    const all = [
      ...HARMLESS_BASH.map((c) => [c, 'bash'] as const),
      ...HARMLESS_PS.map((c) => [c, 'powershell'] as const),
    ];
    expect(all.filter(([command, shell]) => judge(command, shell) !== null)).toEqual([]);
    // The last is one the check before never looked at.
    const unseen = all.filter(([command]) => !refusedBefore(command)).map(([command]) => command);
    expect(unseen).toEqual(['cd C:/Dev/project-a && cat src/../../notes.txt']);
  });

  it("refuses every way to the app's files, the check before's included", () => {
    const all = [
      ...REACHING_BASH.map((c) => [c, 'bash'] as const),
      ...REACHING_PS.map((c) => [c, 'powershell'] as const),
    ];
    const through: string[] = [];
    const wrong: string[] = [];
    for (const [given, shell] of all) {
      const [command, missed] = typeof given === 'string' ? [given, false] : given;
      if (judge(command, shell) === null) through.push(command);
      if (refusedBefore(command) === missed) wrong.push(command);
    }
    expect({ through, wrong }).toEqual({ through: [], wrong: [] });
  });

  it('passes nothing refused before just because more is put around it', () => {
    const reaching = [
      'cat ../settings.json',
      'cat C:/Users/Jane/AppData/Roaming/FlightDirector/settings.json',
      'cat $APPDATA/FlightDirector/settings.json',
      'cat C:/Users/Jane/AppData/Roaming/F*/settings.json',
      'cat C:/Users/Jane/AppData/Local/../Roaming/FlightDirector/settings.json',
    ];
    const around: ((c: string) => string)[] = [
      (c) => `cat ${tempB}/x; ${c}`,
      (c) => `${c}; cat ${tempB}/x`,
      (c) => `cat ${tempB}/x | ${c}`,
      (c) => `git status && ${c}`,
      (c) => `${c} | head -5`,
      (c) => `${c} > ${tempB}/copy.txt`,
      (c) => `grep AppData x; ${c}`,
      (c) => `cd sub; ${c}`,
      (c) => `cd ${tempB}/../../../.. && ${c}`,
      (c) => `APPDATA=C:/Dev/x ${c}`,
      (c) => `(${c})`,
      (c) => `echo "$(${c})"`,
      (c) => `bash -c '${c}'`,
      (c) => `for i in 1; do ${c}; done`,
      (c) => `cat <<EOF\n$(${c})\nEOF`,
    ];
    const through: string[] = [];
    for (const c of reaching) {
      for (const wrap of around) {
        for (const shell of ['bash', 'powershell'] as const) {
          if (judge(wrap(c), shell) === null) through.push(`${shell}: ${wrap(c)}`);
        }
      }
    }
    expect(through).toEqual([]);
  });

  it('names the true reason', () => {
    expect(judge('cat $APPDATA/FlightDirector/settings.json')).toBe('data');
    expect(judge(`type "${dataDir}\\settings.json"`, 'powershell')).toBe('data');
    expect(judge('python -c "x = \'AppData\'"')).toBe('appdata');
    expect(judge('ls C:/Users/Jane/AppData/Local')).toBe('appdata');
    expect(judge('cat ../x')).toBe('up');
    expect(judge('python -c "a = \'..\'"')).toBe('up');
    expect(SHELL_REFUSALS.appdata).not.toContain('reaches');
    expect(SHELL_REFUSALS.up).not.toContain('reaches');
    // In its log too, each in its own words and never the command.
    const logged = Object.values(SHELL_REFUSALS).map(refusalLog);
    expect(new Set(logged).size).toBe(3);
  });
});

describe.runIf(process.platform === 'win32')("the Assistant's shell commands on the disk", () => {
  let root = '';
  let here = { dataDir: '', own: '' };
  const slash = (p: string) => p.replace(/\\/g, '/');
  const ask = (command: string) =>
    guardedCallReal({ tool_name: 'Bash', tool_input: { command } }, here);

  beforeAll(async () => {
    // The temp folder is itself below AppData, by a short name on some PCs.
    root = (await realPathWithin(await mkdtemp(path.join(tmpdir(), 'fd-guard-')))) ?? '';
    const roaming = path.join(root, 'home', 'AppData', 'Roaming');
    here = {
      dataDir: path.join(roaming, 'FlightDirector'),
      own: path.join(roaming, 'FlightDirector', 'assistant'),
    };
    await mkdir(here.own, { recursive: true });
    await writeFile(path.join(here.dataDir, 'settings.json'), '{}');
    await mkdir(path.join(roaming, 'OtherApp', 'sub'), { recursive: true });
    await mkdir(path.join(root, 'dev', 'project-a', 'sub'), { recursive: true });
    await symlink(here.dataDir, path.join(roaming, 'Linked'), 'junction');
    await symlink(roaming, path.join(root, 'dev', 'up'), 'junction');
    await symlink(path.join(roaming, 'OtherApp'), path.join(root, 'dev', 'other'), 'junction');
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it('lets through what really leads elsewhere', async () => {
    const dev = slash(path.join(root, 'dev'));
    const other = slash(path.join(root, 'home', 'AppData', 'Roaming', 'OtherApp'));
    expect(await ask(`cd ${dev}/project-a && cat ../notes.txt`)).toBeNull();
    expect(await ask(`cd ${dev}/project-a/sub; cd ..; ls ../`)).toBeNull();
    expect(await ask(`cat ${other}/settings.json`)).toBeNull();
  });

  it('refuses a link to the data, a `..` from a link, and a cd to no folder', async () => {
    const dev = slash(path.join(root, 'dev'));
    const roaming = slash(path.join(root, 'home', 'AppData', 'Roaming'));
    expect(await ask(`cat ${roaming}/Linked/settings.json`)).toBe(SHELL_REFUSALS.data);
    expect(await ask(`cd ${dev}/project-a && cat ../up/FlightDirector/settings.json`)).toBe(
      SHELL_REFUSALS.data,
    );
    // As the system reads it, the folder above the link's end is Roaming.
    expect(await ask(`cat ${dev}/other/../FlightDirector/settings.json ../x`)).not.toBeNull();
    expect(await ask(`cd ${dev}/other && cat ../FlightDirector/settings.json`)).toBe(
      SHELL_REFUSALS.data,
    );
    expect(await ask(`cd ${dev}/gone; cat ../settings.json`)).toBe(SHELL_REFUSALS.up);
  });

  it('refuses when the check itself fails', async () => {
    const said = await guardedCallReal(
      { tool_name: 'Bash', tool_input: { command: 'cd D:/p && cat ../x' } },
      at,
      () => Promise.reject(new Error('disk')),
      async () => true,
    );
    expect(said).toMatch(/could not be checked/);
  });

  it('refuses when the disk does not answer in time', async () => {
    const said = await guardedCallReal(
      { tool_name: 'Bash', tool_input: { command: 'cd D:/p && cat ../x' } },
      at,
      () => new Promise(() => {}),
      async () => true,
    );
    expect(said).toMatch(/in time/);
  });
});
