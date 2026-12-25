// The regular line in the detailed trace on how the daemon is doing (docs/SPEC.md, Detailed
// logging, #709): a run's lines together answer "did memory grow?" and "was it busy?".
import { type FlightInfo, HEALTH, HEALTH_EVERY_MS } from '@fd/shared';
import { processUsage } from './stall-watch.js';
import { trace } from './trace.js';

export interface HealthDeps {
  /** The app's version, in every line: a later part of a long run says it nowhere else. */
  version: string | null;
  flights: () => readonly Pick<FlightInfo, 'status'>[];
  /** The longest delay of the event loop since it was last asked. */
  longestDelay: () => number;
}

const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);

/** Writes the line every HEALTH_EVERY_MS; the timer does not keep the daemon running. */
export function watchHealth({ version, flights, longestDelay }: HealthDeps): NodeJS.Timeout {
  let cpu = processUsage().cpuMs;
  const timer = setInterval(() => {
    // Read whatever the level, so each line is about its own five minutes.
    const before = cpu;
    cpu = processUsage().cpuMs;
    const longestDelayMs = longestDelay();
    trace.info(HEALTH, 'daemon', {}, () => {
      const { rss, heapUsed } = process.memoryUsage();
      const all = flights();
      return {
        version,
        rssMb: mb(rss),
        heapMb: mb(heapUsed),
        cpuMs: Math.round(cpu - before),
        longestDelayMs,
        flights: all.length,
        working: all.filter((f) => f.status === 'working').length,
      };
    });
  }, HEALTH_EVERY_MS);
  timer.unref();
  return timer;
}
