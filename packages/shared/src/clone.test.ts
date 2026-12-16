import { describe, expect, it } from 'vitest';
import {
  CloneRequest,
  parentFolder,
  repoNameFromUrl,
  validCloneUrl,
  validFolderName,
} from './clone.js';

describe('validCloneUrl (#102)', () => {
  it('takes https, ssh://, and scp-like ssh addresses', () => {
    for (const url of [
      'https://github.com/TMHSDigital/FlightDirector.git',
      'https://github.com/owner/repo',
      'https://gitlab.example.com/group/sub/repo.git',
      'ssh://git@github.com/owner/repo.git',
      'git@github.com:owner/repo.git',
      'git@ssh.dev.azure.com:v3/org/project/repo',
    ]) {
      expect(validCloneUrl(url), url).toBe(true);
    }
  });

  it('refuses options, remote helpers, other transports, and whitespace', () => {
    for (const url of [
      '-uhelp',
      '--upload-pack=calc.exe',
      'ext::sh -c calc',
      'https://github.com/a/b::x',
      'file:///C:/repos/a',
      'C:\\repos\\a',
      'git://github.com/a/b',
      'http://github.com/a/b',
      'https://github.com',
      'https://github.com/a b',
      'git@github.com:-oProxyCommand=calc',
      // A host git hands to ssh as an option (#495), and DEL, a control character.
      'git@-oProxyCommand=calc:owner/repo',
      'git@-evil:owner/repo',
      'git@.evil:owner/repo',
      'https://github.com/a/b\u007f',
      '',
    ]) {
      expect(validCloneUrl(url), url).toBe(false);
    }
  });
});

describe('repoNameFromUrl', () => {
  it('is the last part of the path without .git', () => {
    expect(repoNameFromUrl('https://github.com/owner/repo.git')).toBe('repo');
    expect(repoNameFromUrl('git@github.com:owner/my-repo')).toBe('my-repo');
    expect(repoNameFromUrl('https://github.com/owner/repo/')).toBe('repo');
  });
});

describe('validFolderName', () => {
  it('takes a plain folder name and refuses paths, reserved names, and trailing dots', () => {
    expect(validFolderName('my repo')).toBe(true);
    for (const bad of [
      '',
      '.',
      '..',
      'a\\b',
      'a/b',
      'C:',
      'con',
      'NUL.txt',
      // Superscript digits and the console devices (#615).
      'COM¹',
      'lpt³.log',
      'CONIN$',
      'conout$',
      'repo.',
      'x'.repeat(101),
    ]) {
      expect(validFolderName(bad), bad).toBe(false);
    }
  });
});

describe('CloneRequest', () => {
  it('needs an absolute parent folder', () => {
    const ok = { url: 'https://github.com/a/b.git', parent: 'D:\\code', folder: 'b' };
    expect(CloneRequest.safeParse(ok).success).toBe(true);
    expect(CloneRequest.safeParse({ ...ok, parent: 'code' }).success).toBe(false);
  });
});

describe('parentFolder (#316)', () => {
  it('gives the folder above, and a root for a top-level folder', () => {
    expect(parentFolder('D:\\My Repos\\app')).toBe('D:\\My Repos');
    expect(parentFolder('D:\\My Repos\\app\\')).toBe('D:\\My Repos');
    expect(parentFolder('C:\\work')).toBe('C:\\');
    expect(parentFolder('D:\\')).toBe('D:\\');
    expect(parentFolder('C:/work/app')).toBe('C:/work');
    expect(parentFolder('C:/work')).toBe('C:/');
    expect(parentFolder('\\\\server\\share\\repos\\app')).toBe('\\\\server\\share\\repos');
    expect(parentFolder('\\\\server\\share\\app')).toBe('\\\\server\\share');
    expect(parentFolder('\\\\server\\share')).toBe('\\\\server\\share');
    expect(parentFolder('/home/me/app')).toBe('/home/me');
    expect(parentFolder('/work')).toBe('/');
  });

  it('always gives a folder the daemon takes as absolute', () => {
    for (const folder of ['C:\\work', 'D:\\', 'C:/work', '/work']) {
      expect(CloneRequest.shape.parent.safeParse(parentFolder(folder)).success).toBe(true);
    }
  });
});
