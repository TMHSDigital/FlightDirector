// The PC going to sleep and waking (#720, #721), from Electron's powerMonitor: the daemon is told,
// so it does not take the sleep for a stall of its own, and every window is told on waking, so a
// board whose connection the sleep closed connects again at once.

export interface PowerSteps {
  /** Write one line to the daemon. */
  tell(line: string): void;
  /** Tell every window that the PC is awake. */
  awake(): void;
}

export interface PowerEvents {
  on(event: 'suspend' | 'resume', listener: () => void): unknown;
}

export function watchPower(monitor: PowerEvents, { tell, awake }: PowerSteps): void {
  const say = (asleep: boolean) => tell(JSON.stringify({ type: 'power', asleep }));
  monitor.on('suspend', () => say(true));
  monitor.on('resume', () => {
    say(false);
    awake();
  });
}
