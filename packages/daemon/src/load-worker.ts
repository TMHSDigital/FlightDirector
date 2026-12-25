// The entry of the thread that watches flights' programs (flight-load.ts).
import os from 'node:os';
import { parentPort } from 'node:worker_threads';
import { LOOK_EVERY_MS, LoadWatch } from './flight-load.js';
import { windowsProcesses } from './win-processes.js';

const port = parentPort;
if (port) {
  const watch = new LoadWatch(
    windowsProcesses(),
    (report) => port.postMessage(report),
    os.availableParallelism(),
  );
  port.on('message', (request) => watch.receive(request));
  setInterval(() => watch.look(), LOOK_EVERY_MS);
}
