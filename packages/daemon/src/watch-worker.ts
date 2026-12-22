// The file watching thread's entry (watch-thread.ts).
import { parentPort } from 'node:worker_threads';
import { serveWatches } from './watch-thread.js';

if (parentPort) serveWatches(parentPort);
