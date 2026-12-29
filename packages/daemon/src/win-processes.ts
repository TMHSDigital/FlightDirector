// The Windows calls behind flight-load.ts (#714, #715): a job object for each flight, which knows
// every program the flight started and the CPU time they used, ended ones included, and the
// priority of one program. koffi is loaded only here, and only in the thread of load-worker.ts.
import { createRequire } from 'node:module';
import path from 'node:path';

export type Handle = unknown;

/** One running program, held open so that Windows gives its id to no other meanwhile. */
export interface OpenProgram {
  handle: Handle;
  /** Its file's name, in lower case: `bash.exe`. */
  name: string;
  parent: number;
}

export interface Processes {
  /** A job object without limits, or null. It ends nothing when it is closed. */
  job(): Handle | null;
  /**
   * One for what commands start, whose programs stay in it (#771). Git Bash starts every program
   * outside a job that lets it, so without this one most of a command would be out of the first.
   */
  commandJob(): Handle | null;
  /** Hold all of a command job at Below Normal, whatever a program asks for itself, or let go. */
  hold(job: Handle, low: boolean): boolean;
  /** Put a running program into a job; what it starts from then on is in it by itself. */
  assign(job: Handle, pid: number): boolean;
  /** The ids of the programs of a job that run now, or null when Windows does not say. */
  pids(job: Handle): number[] | null;
  /** The CPU time all programs of a job have used so far, ended ones too, in ms, or null. */
  cpuMs(job: Handle): number | null;
  /** Every program on the PC with the one that started it. */
  all(): { pid: number; parent: number }[];
  open(pid: number): OpenProgram | null;
  /**
   * From normal to Below Normal, and its disk work from normal to low (#773); false when its
   * priority was another one, which stays.
   */
  lower(program: Handle): boolean;
  /** From Below Normal back to normal, and its disk work from low. */
  raise(program: Handle): void;
  /** The priority of its disk work: 2 is normal, 1 low; null when Windows does not say. */
  ioPriority(program: Handle): number | null;
  close(handle: Handle): void;
}

const NORMAL = 0x20;
const BELOW_NORMAL = 0x4000;
/** ProcessIoPriority of ntdll, which Microsoft does not document: a call that fails is left. */
const IO_PRIORITY = 33;
const IO_LOW = 1;
const IO_NORMAL = 2;
const PROCESS_TERMINATE = 0x1;
const PROCESS_SET_QUOTA = 0x100;
const PROCESS_SET_INFORMATION = 0x200;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const JOB_ACCOUNTING = 1;
const JOB_PIDS = 3;
const JOB_LIMITS = 9;
const JOB_LIMITS_SIZE = 144;
const JOB_LIMIT_FLAGS_AT = 16;
/** A program that asks to start another outside the job (some browsers do) still can. */
const BREAKAWAY_OK = 0x800;
/** The one limit ever set: the priority class of the programs in the job. */
const HOLD_PRIORITY = 0x20;
const JOB_PRIORITY_AT = 56;
const SNAPSHOT_PROCESSES = 0x2;
/** PROCESSENTRY32W on 64 bit. */
const ENTRY = { size: 568, pid: 8, parent: 32 };
/** The most programs of one flight that are looked at. */
const MAX_PIDS = 4096;

/** Throws when koffi or one of the calls is not there. */
export function windowsProcesses(): Processes {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  const kernel32 = koffi.load('kernel32.dll');
  const createJob = kernel32.func('void *__stdcall CreateJobObjectW(void *security, void *name)');
  const setJob = kernel32.func(
    'bool __stdcall SetInformationJobObject(void *job, int kind, void *info, uint32 size)',
  );
  const queryJob = kernel32.func(
    'bool __stdcall QueryInformationJobObject(void *job, int kind, void *info, uint32 size, void *got)',
  );
  const assignJob = kernel32.func(
    'bool __stdcall AssignProcessToJobObject(void *job, void *process)',
  );
  const openProcess = kernel32.func(
    'void *__stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)',
  );
  const closeHandle = kernel32.func('bool __stdcall CloseHandle(void *handle)');
  const imageName = kernel32.func(
    'bool __stdcall QueryFullProcessImageNameW(void *process, uint32 flags, void *name, _Inout_ uint32 *size)',
  );
  const getPriority = kernel32.func('uint32 __stdcall GetPriorityClass(void *process)');
  const setPriority = kernel32.func(
    'bool __stdcall SetPriorityClass(void *process, uint32 priority)',
  );
  const snapshot = kernel32.func(
    'intptr __stdcall CreateToolhelp32Snapshot(uint32 what, uint32 pid)',
  );
  const first = kernel32.func('bool __stdcall Process32FirstW(intptr snapshot, void *entry)');
  const next = kernel32.func('bool __stdcall Process32NextW(intptr snapshot, void *entry)');
  const closeSnapshot = kernel32.func('CloseHandle', 'bool', ['intptr']);
  const ntdll = koffi.load('ntdll.dll');
  const queryProcess = ntdll.func(
    'int32 __stdcall NtQueryInformationProcess(void *process, int kind, void *info, uint32 size, void *got)',
  );
  const setProcess = ntdll.func(
    'int32 __stdcall NtSetInformationProcess(void *process, int kind, void *info, uint32 size)',
  );
  const io = Buffer.alloc(4);
  const ioPriority = (program: Handle): number | null =>
    queryProcess(program, IO_PRIORITY, io, io.length, null) === 0 ? io.readInt32LE(0) : null;
  /** Never from or to any other: a program that chose very low for itself keeps it. */
  const setIo = (program: Handle, from: number, to: number) => {
    if (ioPriority(program) !== from) return;
    io.writeInt32LE(to, 0);
    setProcess(program, IO_PRIORITY, io, io.length);
  };

  /** Sets all of a job's limits: these flags, and the priority class HOLD_PRIORITY means. */
  const limit = (job: Handle, flags: number) => {
    const limits = Buffer.alloc(JOB_LIMITS_SIZE);
    limits.writeUInt32LE(flags, JOB_LIMIT_FLAGS_AT);
    if (flags & HOLD_PRIORITY) limits.writeUInt32LE(BELOW_NORMAL, JOB_PRIORITY_AT);
    return setJob(job, JOB_LIMITS, limits, limits.length) as boolean;
  };

  const list = Buffer.alloc(8 + MAX_PIDS * 8);
  const accounting = Buffer.alloc(48);
  const basic = Buffer.alloc(48);
  const name = Buffer.alloc(65536);

  return {
    job() {
      const job = createJob(null, null) as Handle | null;
      if (!job) return null;
      if (limit(job, BREAKAWAY_OK)) return job;
      closeHandle(job);
      return null;
    },
    commandJob: () => createJob(null, null) as Handle | null,
    hold: (job, low) => limit(job, low ? HOLD_PRIORITY : 0),
    assign(job, pid) {
      const process = openProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid);
      if (!process) return false;
      try {
        return assignJob(job, process) as boolean;
      } finally {
        closeHandle(process);
      }
    },
    pids(job) {
      // False with more programs than fit; the ones that do are there all the same.
      list.writeUInt32LE(0, 4);
      const all = queryJob(job, JOB_PIDS, list, list.length, null) as boolean;
      const n = Math.min(list.readUInt32LE(4), MAX_PIDS);
      if (!all && n === 0) return null;
      return Array.from({ length: n }, (_, i) => Number(list.readBigUInt64LE(8 + i * 8)));
    },
    cpuMs(job) {
      if (!queryJob(job, JOB_ACCOUNTING, accounting, accounting.length, null)) return null;
      // User and kernel time, in 100 nanoseconds.
      return Number(accounting.readBigInt64LE(0) + accounting.readBigInt64LE(8)) / 10_000;
    },
    all() {
      const found: { pid: number; parent: number }[] = [];
      const shot = snapshot(SNAPSHOT_PROCESSES, 0) as number;
      if (shot === -1) return found;
      try {
        const entry = Buffer.alloc(ENTRY.size);
        entry.writeUInt32LE(ENTRY.size, 0);
        for (let more = first(shot, entry); more; more = next(shot, entry)) {
          found.push({
            pid: entry.readUInt32LE(ENTRY.pid),
            parent: entry.readUInt32LE(ENTRY.parent),
          });
        }
      } finally {
        closeSnapshot(shot);
      }
      return found;
    },
    open(pid) {
      const access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_INFORMATION;
      const handle = openProcess(access, false, pid) as Handle | null;
      if (!handle) return null;
      const size = [name.length / 2];
      if (
        queryProcess(handle, 0, basic, basic.length, null) !== 0 ||
        !imageName(handle, 0, name, size)
      ) {
        closeHandle(handle);
        return null;
      }
      return {
        handle,
        name: path.win32
          .basename(name.toString('utf16le', 0, (size[0] as number) * 2))
          .toLowerCase(),
        parent: Number(basic.readBigUInt64LE(40)),
      };
    },
    lower(program) {
      setIo(program, IO_NORMAL, IO_LOW);
      return getPriority(program) === NORMAL && (setPriority(program, BELOW_NORMAL) as boolean);
    },
    ioPriority,
    raise(program) {
      setIo(program, IO_LOW, IO_NORMAL);
      if (getPriority(program) === BELOW_NORMAL) setPriority(program, NORMAL);
    },
    close(handle) {
      closeHandle(handle);
    },
  };
}
