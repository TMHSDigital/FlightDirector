import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonLog, lastLines, ROTATE_RETRY_MS } from './daemon-log.js';

describe('lastLines', () => {
  it('keeps the last non-empty lines', () => {
    expect(lastLines('a\r\nb\n\nc\n', 2)).toBe('b\nc');
    expect(lastLines('a\nb', 5)).toBe('a\nb');
    expect(lastLines('', 3)).toBe('');
    expect(lastLines('a\nb', 0)).toBe('');
  });
});

describe('DaemonLog', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("names the app's version and the daemon's pid in a run's header (#468)", () => {
    dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'fd log ')), 'logs');
    const log = new DaemonLog(dir);
    log.start(new Date('2026-12-13T00:00:00Z'), 'FlightDirector 1.15.5, pid 42');
    expect(readFileSync(log.file, 'utf8')).toBe(
      '--- daemon started 2026-12-13T00:00:00.000Z (FlightDirector 1.15.5, pid 42) ---\n',
    );
  });

  it('takes the login out of old pairing lines, and changes no other byte (#710)', () => {
    dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'fd log ')), 'logs');
    mkdirSync(dir);
    const time = '2026-12-10T01:00:00.000Z';
    const log = (paired: string) =>
      Buffer.concat([
        Buffer.from(`${time} daemon: one, paired, as before\r\n${time} caf\u00e9 `),
        Buffer.from([0xff, 0xfe, 0x0a]),
        Buffer.from(`${time} ${time} phone "My: phone": paired${paired}\n`),
        Buffer.from(
          `${time} phone 1234abcd: paired${paired}\r\n${time} phone 1234abcd: sent a prompt\n`,
        ),
      ]);
    const files = ['daemon.log', 'daemon.old.log'].map((f) => path.join(dir, f));
    for (const file of files) writeFileSync(file, log(', as someone@example.com'));
    new DaemonLog(dir);
    for (const file of files) expect(readFileSync(file).equals(log(''))).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['daemon.log', 'daemon.old.log']);
  });

  it('leaves the log as it was when it cannot be rewritten (#710)', () => {
    dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'fd log ')), 'logs');
    // A folder where the new file would go: the write fails.
    mkdirSync(path.join(dir, 'daemon.log.tmp', 'x'), { recursive: true });
    const text = 'phone "a": paired, as someone@example.com\n';
    writeFileSync(path.join(dir, 'daemon.log'), text);
    const log = new DaemonLog(dir);
    log.write('next\n');
    expect(readFileSync(log.file, 'utf8').startsWith(text)).toBe(true);
    expect(readFileSync(log.file, 'utf8')).toContain('next');
  });

  it('creates the folder, appends, and keeps this run for the tail', () => {
    dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'fd log ')), 'logs');
    const first = new DaemonLog(dir);
    first.start(new Date('2026-01-01T00:00:00Z'));
    first.write('old run\n');

    const log = new DaemonLog(dir);
    log.start(new Date('2026-01-02T00:00:00Z'));
    log.write(Buffer.from('daemon: one\n'));
    log.write('daemon: two\n');
    const text = readFileSync(log.file, 'utf8');
    expect(text).toContain('old run');
    expect(text).toContain('--- daemon started 2026-01-02T00:00:00.000Z ---');
    expect(log.tail(5)).toBe('daemon: one\ndaemon: two');
  });

  it('starts every line with the time it was written', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'fd-log-'));
    let clock = '2026-12-02T22:06:00.000Z';
    const log = new DaemonLog(dir, undefined, () => new Date(clock));
    log.start();
    // One chunk can hold several lines, as a stack trace does.
    log.write('daemon: boom\r\n    at somewhere\n\n');
    // A line can come in pieces: it keeps the time it started with.
    log.write('daemon: half');
    clock = '2026-12-02T22:07:30.500Z';
    log.write(' and half\ndaemon: next\n');
    log.write('');
    expect(readFileSync(log.file, 'utf8')).toBe(
      [
        '--- daemon started 2026-12-02T22:06:00.000Z ---',
        '2026-12-02T22:06:00.000Z daemon: boom\r',
        '2026-12-02T22:06:00.000Z     at somewhere',
        '',
        '2026-12-02T22:06:00.000Z daemon: half and half',
        '2026-12-02T22:07:30.500Z daemon: next',
        '',
      ].join('\n'),
    );
    // The crash dialog shows the lines as the daemon wrote them.
    expect(log.tail(2)).toBe('daemon: half and half\ndaemon: next');
  });

  it('starts a new run on a line of its own', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'fd-log-'));
    const log = new DaemonLog(dir, undefined, () => new Date('2026-01-01T00:00:00Z'));
    log.write('daemon: cut off');
    log.start();
    log.write('daemon: back\n');
    expect(readFileSync(log.file, 'utf8')).toBe(
      '2026-01-01T00:00:00.000Z daemon: cut off\n' +
        '--- daemon started 2026-01-01T00:00:00.000Z ---\n' +
        '2026-01-01T00:00:00.000Z daemon: back\n',
    );
  });

  it('starts over in a new file past the cap, keeping one old file', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'fd-log-'));
    const at = '2026-01-01T00:00:00.000Z';
    // Room for one timed line, not two.
    const log = new DaemonLog(dir, 40, () => new Date(at));
    log.write('0123456789\n');
    log.write('abcdefghij\n');
    log.write('klmnopqrst\n');
    expect(readFileSync(log.file, 'utf8')).toBe(`${at} klmnopqrst\n`);
    expect(readFileSync(path.join(dir, 'daemon.old.log'), 'utf8')).toBe(`${at} abcdefghij\n`);
    expect(log.tail(3)).toBe('0123456789\nabcdefghij\nklmnopqrst');
  });

  it('keeps writing when the old file cannot be replaced, and tries again later (#492)', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'fd-log-'));
    let clock = Date.parse('2026-01-01T00:00:00.000Z');
    const log = new DaemonLog(dir, 40, () => new Date(clock));
    // A folder in the old file's place: the rename fails, as a file held open does on Windows.
    mkdirSync(path.join(dir, 'daemon.old.log'));
    log.write('0123456789\n');
    log.write('abcdefghij\n');
    log.write('klmnopqrst\n');
    expect(readFileSync(log.file, 'utf8')).toMatch(/0123456789\n.*abcdefghij\n.*klmnopqrst\n$/s);
    rmSync(path.join(dir, 'daemon.old.log'), { recursive: true });
    clock += ROTATE_RETRY_MS;
    log.write('uvwxyz\n');
    expect(readFileSync(log.file, 'utf8')).toMatch(/uvwxyz\n$/);
    expect(readFileSync(path.join(dir, 'daemon.old.log'), 'utf8')).toMatch(/klmnopqrst/);
  });

  it('never throws when the folder cannot be written', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'fd-log-'));
    // A file where the logs folder should be.
    const blocker = path.join(dir, 'logs');
    writeFileSync(blocker, '');
    const log = new DaemonLog(blocker);
    expect(() => log.start()).not.toThrow();
    expect(() => log.write('x\n')).not.toThrow();
    expect(existsSync(log.file)).toBe(false);
    expect(log.tail(1)).toBe('x');
  });
});
