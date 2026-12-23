// Which program on this PC holds the other end of a connection (docs/SPEC.md, Connected apps,
// Acting; #691): from Windows' own table of connections, never from what the program says. An
// Allow is for that one running program.
import type { AppProgram } from '@fd/shared';
import { library } from './raw-input.js';

const AF_INET = 2;
const TCP_TABLE_OWNER_PID_CONNECTIONS = 4;
const ROW = 24;
const LOOPBACK = 0x0100007f;
const ESTABLISHED = 5;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

/** The process that owns the connection from `port` to `ours`, both on 127.0.0.1, or null. */
export function ownerOf(table: Buffer, port: number, ours: number): number | null {
  const rows = table.readUInt32LE(0);
  const owners: number[] = [];
  for (let i = 0; i < rows; i++) {
    const at = 4 + i * ROW;
    if (at + ROW > table.length) break;
    if (
      table.readUInt32LE(at) === ESTABLISHED &&
      table.readUInt32LE(at + 4) === LOOPBACK &&
      table.readUInt16BE(at + 8) === port &&
      table.readUInt32LE(at + 12) === LOOPBACK &&
      table.readUInt16BE(at + 16) === ours
    ) {
      owners.push(table.readUInt32LE(at + 20));
    }
  }
  return owners.length === 1 ? (owners[0] as number) : null;
}

let calls: ReturnType<typeof load> | null = null;
function load() {
  const { koffi } = library();
  const kernel32 = koffi.load('kernel32.dll');
  return {
    table: koffi
      .load('iphlpapi.dll')
      .func(
        'uint32 __stdcall GetExtendedTcpTable(void *table, _Inout_ uint32 *size, bool order, uint32 family, int kind, uint32 reserved)',
      ),
    open: kernel32.func('void *__stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)'),
    close: kernel32.func('bool __stdcall CloseHandle(void *handle)'),
    times: kernel32.func(
      'bool __stdcall GetProcessTimes(void *process, void *created, void *exited, void *kernel, void *user)',
    ),
    file: kernel32.func(
      'bool __stdcall QueryFullProcessImageNameW(void *process, uint32 flags, void *name, _Inout_ uint32 *size)',
    ),
  };
}

/** Null when any of it cannot be told: that counts as another program. */
export function programOf(port: number, ours: number): AppProgram | null {
  if (process.platform !== 'win32') return null;
  try {
    calls ??= load();
    const size = [0];
    calls.table(null, size, false, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0);
    // More connections can open between the two calls.
    const table = Buffer.alloc((size[0] as number) + 50 * ROW);
    size[0] = table.length;
    if (calls.table(table, size, false, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0) !== 0) {
      return null;
    }
    const pid = ownerOf(table, port, ours);
    if (pid === null) return null;
    const process = calls.open(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (!process) return null;
    try {
      const [created, other] = [Buffer.alloc(8), Buffer.alloc(8)];
      const name = Buffer.alloc(65536);
      const length = [name.length / 2];
      if (!calls.times(process, created, other, other, other)) return null;
      if (!calls.file(process, 0, name, length)) return null;
      return {
        pid,
        // Windows counts in 100 nanoseconds from 1601.
        startedAt: Number(created.readBigUInt64LE(0) / 10_000n) - 11_644_473_600_000,
        file: name.toString('utf16le', 0, (length[0] as number) * 2),
      };
    } finally {
      calls.close(process);
    }
  } catch (err) {
    console.error('main: the program of a connected app could not be looked up:', err);
    return null;
  }
}
