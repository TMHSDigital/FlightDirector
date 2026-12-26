// The entry of the thread that starts git and gh (program-thread.ts).
import { parentPort } from 'node:worker_threads';
import { serveRuns } from './program-thread.js';

if (parentPort) serveRuns(parentPort);
