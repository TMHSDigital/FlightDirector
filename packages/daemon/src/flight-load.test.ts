import { type ChildProcess, spawn } from 'node:child_process';
import os from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import {
  descendants,
  FlightLoad,
  type LoadReport,
  type LoadRequest,
  LoadWatch,
  shownCpu,
} from './flight-load.js';
import { type Processes, windowsProcesses } from './win-processes.js';

/** Programs as Windows would have them: a job is the set of ids in it. */
function fakeWindows() {
  const running = new Map<number, { name: string; parent: number; low: boolean }>();
  const jobs: Set<number>[] = [];
  const open = new Set<unknown>();
  let ms = 0;
  const start = (pid: number, name: string, parent: number) => {
    running.set(pid, { name, parent, low: running.get(parent)?.low ?? false });
    for (const job of jobs) if (job.has(parent)) job.add(pid);
  };
  const native: Processes = {
    job() {
      const job = new Set<number>();
      jobs.push(job);
      open.add(job);
      return job;
    },
    assign(job, pid) {
      if (!running.has(pid)) return false;
      (job as Set<number>).add(pid);
      return true;
    },
    pids: (job) => [...(job as Set<number>)].filter((pid) => running.has(pid)),
    cpuMs: () => ms,
    all: () => [...running].map(([pid, p]) => ({ pid, parent: p.parent })),
    open(pid) {
      const p = running.get(pid);
      if (!p) return null;
      open.add(p);
      return { handle: p, name: p.name, parent: p.parent };
    },
    lower(p) {
      (p as { low: boolean }).low = true;
      return true;
    },
    raise(p) {
      (p as { low: boolean }).low = false;
    },
    close: (handle) => void open.delete(handle),
  };
  return {
    native,
    open,
    start,
    end: (pid: number) => running.delete(pid),
    use: (more: number) => {
      ms += more;
    },
    low: () => [...running].filter(([, p]) => p.low).map(([pid]) => pid),
  };
}

function watching(cores = 10) {
  const windows = fakeWindows();
  const reports: LoadReport[] = [];
  const clock = { now: 0 };
  const watch = new LoadWatch(
    windows.native,
    (r) => reports.push(r),
    cores,
    () => clock.now,
  );
  return { ...windows, watch, reports, clock };
}

describe('LoadWatch', () => {
  it("lowers a command's shell and all under it, and nothing else of the flight", () => {
    const { watch, start, low } = watching();
    start(1, 'claude.exe', 0);
    watch.receive({ type: 'low', on: true });
    watch.receive({ type: 'add', id: 'f', pid: 1 });
    // Its MCP servers, one of which runs a shell of its own.
    start(10, 'node.exe', 1);
    start(11, 'cmd.exe', 1);
    start(12, 'node.exe', 11);
    start(13, 'powershell.exe', 10);
    // Commands: Bash, and PowerShell through cmd.exe.
    start(20, 'bash.exe', 1);
    start(21, 'node.exe', 20);
    start(22, 'node.exe', 21);
    start(30, 'cmd.exe', 1);
    start(31, 'pwsh.exe', 30);
    watch.look();
    expect(low()).toEqual([20, 21, 22, 31]);
    // Off puts them back, on lowers them again.
    watch.receive({ type: 'low', on: false });
    expect(low()).toEqual([]);
    start(40, 'bash.exe', 1);
    watch.look();
    expect(low()).toEqual([]);
    watch.receive({ type: 'low', on: true });
    expect(low()).toEqual([20, 21, 22, 31, 40]);
  });

  it('puts back a program that started low since the last look', () => {
    const { watch, start, low } = watching();
    start(1, 'claude.exe', 0);
    watch.receive({ type: 'low', on: true });
    watch.receive({ type: 'add', id: 'f', pid: 1 });
    start(20, 'bash.exe', 1);
    watch.look();
    // Low from the start, as its parent is.
    start(21, 'node.exe', 20);
    expect(low()).toEqual([20, 21]);
    watch.receive({ type: 'low', on: false });
    expect(low()).toEqual([]);
  });

  it('finds the claude an npm install starts from cmd.exe', () => {
    const { watch, start, low } = watching();
    start(1, 'cmd.exe', 0);
    start(2, 'node.exe', 1);
    watch.receive({ type: 'low', on: true });
    watch.receive({ type: 'add', id: 'f', pid: 1 });
    start(3, 'bash.exe', 2);
    start(4, 'cmd.exe', 2);
    start(5, 'pwsh.exe', 4);
    watch.look();
    expect(low()).toEqual([3, 5]);
  });

  it('counts what the commands of a flight left running, and not its own servers (#641)', () => {
    const { watch, start, end, reports } = watching();
    start(1, 'claude.exe', 0);
    // Its MCP servers, one of them through a shell, come up before its first prompt.
    start(10, 'node.exe', 1);
    start(11, 'bash.exe', 1);
    watch.receive({ type: 'add', id: 'f', pid: 1 });
    watch.look();
    start(12, 'node.exe', 11);
    const count = () => {
      watch.look();
      const last = reports.filter((r) => r.type === 'running').at(-1);
      return last?.type === 'running' ? last.count : null;
    };
    expect(count()).toBe(0);
    watch.receive({ type: 'prompted', id: 'f' });
    // A helper of a server's own, later on.
    start(13, 'node.exe', 11);
    expect(count()).toBe(0);
    // A command: its shell, and the dev server it starts, which outlives the shell.
    start(20, 'bash.exe', 1);
    start(21, 'node.exe', 20);
    expect(count()).toBe(2);
    end(20);
    expect(count()).toBe(1);
    end(21);
    expect(count()).toBe(0);
  });

  it('says how much of the CPU a flight uses, steadily, and lets go of what ended', () => {
    const { watch, start, end, use, reports, clock, open } = watching();
    start(1, 'claude.exe', 0);
    start(2, 'node.exe', 1);
    watch.receive({ type: 'add', id: 'f', pid: 1 });
    const seconds = (n: number, cpuMsPerSecond: number) => {
      for (let i = 0; i < n * 4; i++) {
        watch.look();
        clock.now += 250;
        use(cpuMsPerSecond / 4);
      }
    };
    seconds(10, 100);
    expect(reports).toEqual([{ type: 'running', id: 'f', count: 0 }]);
    // Half of ten cores, for long enough to be the average.
    seconds(10, 5000);
    expect(reports.at(-1)).toEqual({ type: 'cpu', id: 'f', percent: 50 });
    const said = reports.length;
    seconds(10, 5000);
    expect(reports).toHaveLength(said);
    seconds(10, 0);
    expect(reports.at(-1)).toEqual({ type: 'cpu', id: 'f', percent: 0 });

    expect(open.size).toBe(3);
    end(2);
    watch.look();
    expect(open.size).toBe(2);
    watch.receive({ type: 'remove', id: 'f' });
    expect(open.size).toBe(0);
  });

  it('goes without a flight that has ended already', () => {
    const { watch, open } = watching();
    watch.receive({ type: 'add', id: 'f', pid: 99 });
    watch.look();
    expect(open.size).toBe(0);
  });

  it('counts in steps, and nothing below ten percent', () => {
    expect([0, 7.4, 7.6, 12, 13, 99, 140].map(shownCpu)).toEqual([0, 0, 10, 10, 15, 100, 100]);
  });

  it('follows programs to the ones they started, in any order', () => {
    const all = [
      { pid: 4, parent: 3 },
      { pid: 3, parent: 1 },
      { pid: 9, parent: 8 },
      // Windows gives ids out again: a circle must end.
      { pid: 1, parent: 4 },
    ];
    expect(descendants(1, all)).toEqual([3, 4]);
  });
});

describe('FlightLoad', () => {
  function board() {
    let flights: { id: string; pid: number; exit: unknown }[] = [];
    let changed = () => {};
    let hook: (id: string, payload: { hook_event_name: string }) => void = () => {};
    const cpu: [string, number][] = [];
    return {
      cpu,
      set(next: typeof flights) {
        flights = next;
        changed();
      },
      list: () => flights,
      onChange: (l: () => void) => {
        changed = l;
      },
      onHook: (l: (id: string, payload: { hook_event_name: string }) => void) => {
        hook = l;
      },
      prompted: (id: string) => hook(id, { hook_event_name: 'UserPromptSubmit' }),
      setCpu: (id: string, percent: number) => void cpu.push([id, percent]),
    };
  }

  it('knows what runs for a flight, and starts over with its next program (#641)', () => {
    const flights = board();
    const sent: LoadRequest[] = [];
    const on: Record<string, (arg: never) => void> = {};
    const load = new FlightLoad(flights, true, () => ({
      postMessage: (m: LoadRequest) => void sent.push(m),
      on: (event: string, l: (arg: never) => void) => {
        on[event] = l;
      },
      unref: () => {},
    }));
    flights.set([{ id: 'a', pid: 5, exit: null }]);
    expect(load.running('a')).toBeNull();
    on.message?.({ type: 'running', id: 'a', count: 2 } as never);
    expect(load.running('a')).toBe(2);
    flights.prompted('a');
    // Asleep it has no program; awake it has another.
    flights.set([{ id: 'a', pid: 0, exit: null }]);
    expect(load.running('a')).toBeNull();
    flights.set([{ id: 'a', pid: 9, exit: null }]);
    expect(sent.slice(1)).toEqual([
      { type: 'add', id: 'a', pid: 5 },
      { type: 'prompted', id: 'a' },
      { type: 'remove', id: 'a' },
      { type: 'add', id: 'a', pid: 9 },
    ]);
  });

  it('tells its thread of flights and the setting, and survives its end', () => {
    const flights = board();
    const sent: LoadRequest[] = [];
    const on: Record<string, (arg: never) => void> = {};
    const start = vi.fn(() => ({
      postMessage: (m: LoadRequest) => void sent.push(m),
      on: (event: string, l: (arg: never) => void) => {
        on[event] = l;
      },
      unref: () => {},
    }));
    const load = new FlightLoad(flights, true, start);
    flights.set([{ id: 'a', pid: 0, exit: null }]);
    expect(start).not.toHaveBeenCalled();
    flights.set([{ id: 'a', pid: 5, exit: null }]);
    flights.set([{ id: 'a', pid: 5, exit: null }]);
    load.setLow(false);
    flights.set([{ id: 'a', pid: 5, exit: { exitCode: 0 } }]);
    expect(sent).toEqual([
      { type: 'low', on: true },
      { type: 'add', id: 'a', pid: 5 },
      { type: 'low', on: false },
      { type: 'remove', id: 'a' },
    ]);
    on.message?.({ type: 'cpu', id: 'a', percent: 40 } as never);
    expect(flights.cpu).toEqual([['a', 40]]);

    flights.set([{ id: 'b', pid: 6, exit: null }]);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    on.error?.(new Error('no koffi') as never);
    expect(errors).toHaveBeenCalledOnce();
    errors.mockRestore();
    expect(flights.cpu.at(-1)).toEqual(['b', 0]);
    flights.set([{ id: 'c', pid: 7, exit: null }]);
    expect(start).toHaveBeenCalledOnce();
  });
});

describe.runIf(process.platform === 'win32')('on real programs', () => {
  it("lowers a command's child and grandchild, and not a server beside it", async () => {
    // A stand-in for claude: it runs a command in PowerShell and a server beside it, once told to.
    const grandchild = `console.log('grandchild',process.pid);setInterval(()=>{},1e3)`;
    const child = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:'inherit',windowsHide:true});console.log('child',process.pid);setInterval(()=>{},1e3)`;
    const claude = `process.stdin.once('data',()=>{const {spawn}=require('child_process');const o={stdio:['ignore','inherit','inherit'],windowsHide:true};
      spawn('powershell.exe',['-NoProfile','-Command','Start-Sleep 1; & $env:FD_NODE -e $env:FD_CHILD'],o);
      spawn(process.execPath,['-e',"console.log('server',process.pid);setInterval(()=>{},1e3)"],o)});setInterval(()=>{},1e3)`;
    // PowerShell drops quotes from the arguments of a program: the script goes in base64.
    const encoded = `eval(Buffer.from('${Buffer.from(child).toString('base64')}','base64').toString())`;
    const root: ChildProcess = spawn(process.execPath, ['-e', claude], {
      env: { ...process.env, FD_NODE: process.execPath, FD_CHILD: encoded },
      windowsHide: true,
    });
    // Normal, also when these tests themselves run at a low priority.
    os.setPriority(root.pid as number, os.constants.priority.PRIORITY_NORMAL);
    const native = windowsProcesses();
    const watch = new LoadWatch(native, () => {}, os.availableParallelism());
    // Turned on only once they run: on a busy PC a low program may take minutes to start.
    watch.receive({ type: 'add', id: 'f', pid: root.pid as number });
    const timer = setInterval(() => watch.look(), 50);
    try {
      const pids = new Map<string, number>();
      let out = '';
      root.stdout?.on('data', (d: Buffer) => {
        out += d.toString();
        for (const [, who, pid] of out.matchAll(/(\w+) (\d+)\r?\n/g)) {
          pids.set(who as string, Number(pid));
        }
      });
      root.stdin?.write('go\n');
      await vi.waitFor(() => expect(pids.size).toBe(3), { timeout: 25_000, interval: 50 });
      const { PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL } = os.constants.priority;
      const priority = (who: string) => os.getPriority(pids.get(who) as number);
      expect([priority('child'), priority('grandchild')]).toEqual([
        PRIORITY_NORMAL,
        PRIORITY_NORMAL,
      ]);
      watch.receive({ type: 'low', on: true });
      watch.look();
      expect([priority('child'), priority('grandchild')]).toEqual([
        PRIORITY_BELOW_NORMAL,
        PRIORITY_BELOW_NORMAL,
      ]);
      expect([priority('server'), os.getPriority(root.pid as number)]).toEqual([
        PRIORITY_NORMAL,
        PRIORITY_NORMAL,
      ]);
      watch.receive({ type: 'low', on: false });
      expect(priority('grandchild')).toBe(PRIORITY_NORMAL);
    } finally {
      clearInterval(timer);
      const all = native.all();
      for (const pid of descendants(root.pid as number, all)) {
        try {
          process.kill(pid);
        } catch {
          // Gone with the one that started it.
        }
      }
      root.kill();
      watch.receive({ type: 'remove', id: 'f' });
    }
  }, 30_000);
});
