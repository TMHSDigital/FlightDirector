/**
 * What the preload exposes to the renderer as `window.fd`. Types only: the preload implements it
 * and apps/ui/src/global.d.ts declares it, so the two cannot drift apart. Results are unknown
 * because the renderer validates them before use.
 */
export interface FdApi {
  getConnection(): Promise<unknown>;
  /** The update status (an UpdateStatus): version, where updates come from, any newer release. */
  getUpdateStatus(): Promise<unknown>;
  /** Install the available update: quits on success, else resolves to why not. */
  installUpdate(): Promise<unknown>;
  /** Called with a new UpdateStatus whenever Electron main checks. */
  onUpdateStatus(listener: (status: unknown) => void): () => void;
  /** Open a flight in its own window, or focus that window if it is open. */
  popout(flightId: string, title: string): Promise<unknown>;
  /** Bring a flight's pop-out window to the front. */
  focusPopout(flightId: string): void;
  /** The flights open in pop-out windows now. */
  getPopouts(): Promise<unknown>;
  /** Called with the popped-out flight ids whenever a pop-out opens or closes. */
  onPopouts(listener: (flightIds: unknown) => void): () => void;
  /**
   * Opens a folder picker; resolves to the chosen absolute path, or null if cancelled. `purpose`
   * only picks one of main's own titles.
   */
  pickFolder(purpose?: string): Promise<unknown>;
  /** Opens a picker for a moved project's zip (#688); the chosen path, or null if cancelled. */
  pickPackage(): Promise<unknown>;
  /** Opens a multi-folder picker; resolves to the chosen absolute paths (empty if cancelled). */
  pickFolders(): Promise<unknown>;
  /** Which flights need the user (a HoustonState), for toasts, the taskbar, and the tray. */
  setHouston(state: unknown): void;
  /** How many file tabs have unsaved edits, so Quit and Update can ask before dropping them. */
  setUnsaved(count: number): void;
  /** Open a GitHub https link (or the fixed donation link) in the default browser; anything else is ignored. */
  openExternal(url: string): void;
  /** Open LICENSE.md ('licence') or THIRD-PARTY-NOTICES.txt ('notices') from the install folder; resolves to whether it opened. */
  openLegal(file: string): Promise<unknown>;
  /**
   * Register the global hotkeys (action to binding). Resolves to the actions another app
   * already holds, which are not active.
   */
  setGlobalHotkeys(bindings: Record<string, string>): Promise<unknown>;
  /** Quit FlightDirector; Electron main confirms first if any flight is working. */
  quit(): void;
  /** Open the folder with the daemon's log in Explorer. Electron main picks the folder. */
  openLogs(): void;
  /** Open a flight's folder in Explorer; main looks the folder up by the flight's id. */
  openFlightFolder(flightId: string): void;
  /** The path of a File dropped on the page ('' for one that has none); nothing else of it. */
  pathForFile(file: unknown): string;
  /** Tailscale Serve for device access (a PhoneServeStatus), read by Electron main. */
  phoneServeStatus(): Promise<unknown>;
  /**
   * Point Tailscale Serve's phone port at the daemon's phone listener (true) or stop that
   * (false). Electron main runs one fixed command; resolves to the PhoneServeStatus after it.
   */
  phoneServe(on: boolean): Promise<unknown>;
  /** Whether VS Code is installed, for Open in VS Code. */
  hasEditor(): Promise<boolean>;
  /** Open a flight's folder in VS Code, looked up by the flight's id like openFlightFolder. */
  openInEditor(flightId: string): void;
  /** A Houston toast was clicked; focus that flight. Returns a function that stops listening. */
  onFocusFlight(listener: (flightId: unknown) => void): () => void;
  /** A connected app asked to show a flight, or with null the board as it is (#691). */
  onPointOutFlight(listener: (flightId: unknown) => void): () => void;
  /** The next-flight hotkey was pressed (a global hotkey). Returns a function that stops listening. */
  onNextFlight(listener: () => void): () => void;
  /**
   * The Assistant is using this window, or has stopped (docs/SPEC.md, Assistant): the banner.
   * Returns a function that stops listening.
   */
  onAssistantDriving(listener: (on: unknown) => void): () => void;
  /** The user used the window while the Assistant drove it, or pressed Stop: it stands down. */
  assistantInterrupted(): void;
  /** The Assistant hotkey was pressed (a global hotkey). Returns a function that stops listening. */
  onAssistant(listener: () => void): () => void;
  /**
   * Quit was confirmed: send the closes waiting on Undo. Electron main waits (a short while) for
   * the promise before it stops the daemon. Returns a function that stops listening.
   */
  onFlushCloses(listener: () => Promise<void>): () => void;
  /** The board window was hidden (closed to the tray) or shown again. Returns a function that stops listening. */
  onBoardHidden(listener: (hidden: unknown) => void): () => void;
  /** The PC woke from sleep (#720). Returns a function that stops listening. */
  onPcAwake(listener: () => void): () => void;
}
