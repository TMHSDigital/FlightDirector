// Sandboxed preload. CommonJS because sandboxed preloads cannot be ES modules.
import type { FdApi } from './preload-api.js';

const { contextBridge, ipcRenderer, webUtils } = require('electron') as typeof import('electron');

contextBridge.exposeInMainWorld('fd', {
  getConnection: (): Promise<unknown> => ipcRenderer.invoke('fd:connection'),
  getUpdateStatus: (): Promise<unknown> => ipcRenderer.invoke('fd:get-update-status'),
  installUpdate: (): Promise<unknown> => ipcRenderer.invoke('fd:install-update'),
  onUpdateStatus: (listener: (status: unknown) => void): (() => void) => {
    const handler = (_event: unknown, status: unknown) => listener(status);
    ipcRenderer.on('fd:update-status', handler);
    return () => ipcRenderer.off('fd:update-status', handler);
  },
  popout: (flightId: string, title: string): Promise<unknown> =>
    ipcRenderer.invoke('fd:popout', flightId, title),
  focusPopout: (flightId: string): void => ipcRenderer.send('fd:focus-popout', flightId),
  getPopouts: (): Promise<unknown> => ipcRenderer.invoke('fd:get-popouts'),
  onPopouts: (listener: (flightIds: unknown) => void): (() => void) => {
    const handler = (_event: unknown, ids: unknown) => listener(ids);
    ipcRenderer.on('fd:popouts', handler);
    return () => ipcRenderer.off('fd:popouts', handler);
  },
  pickFolder: (purpose?: string): Promise<unknown> => ipcRenderer.invoke('fd:pick-folder', purpose),
  pickPackage: (): Promise<unknown> => ipcRenderer.invoke('fd:pick-package'),
  pickFolders: (): Promise<unknown> => ipcRenderer.invoke('fd:pick-folders'),
  setHouston: (state: unknown): void => ipcRenderer.send('fd:houston', state),
  setUnsaved: (count: number): void => ipcRenderer.send('fd:unsaved', count),
  quit: (): void => ipcRenderer.send('fd:quit'),
  openLogs: (): void => ipcRenderer.send('fd:open-logs'),
  openFlightFolder: (flightId: string): void => ipcRenderer.send('fd:open-flight-folder', flightId),
  // A file dropped on a tile (#302): its path only, read here, where Electron allows it.
  pathForFile: (file: unknown): string => {
    try {
      return webUtils.getPathForFile(file as Parameters<typeof webUtils.getPathForFile>[0]);
    } catch {
      return '';
    }
  },
  phoneServeStatus: (): Promise<unknown> => ipcRenderer.invoke('fd:phone-serve-status'),
  phoneServe: (on: boolean): Promise<unknown> => ipcRenderer.invoke('fd:phone-serve', on),
  hasEditor: (): Promise<boolean> => ipcRenderer.invoke('fd:has-editor'),
  openInEditor: (flightId: string): void => ipcRenderer.send('fd:open-in-editor', flightId),
  setGlobalHotkeys: (bindings: Record<string, string>): Promise<unknown> =>
    ipcRenderer.invoke('fd:set-global-hotkeys', bindings),
  openExternal: (url: string): void => ipcRenderer.send('fd:open-external', url),
  openLegal: (file: string): Promise<unknown> => ipcRenderer.invoke('fd:open-legal', file),
  onFocusFlight: (listener: (flightId: unknown) => void): (() => void) => {
    const handler = (_event: unknown, flightId: unknown) => listener(flightId);
    ipcRenderer.on('fd:focus-flight', handler);
    return () => ipcRenderer.off('fd:focus-flight', handler);
  },
  onPointOutFlight: (listener: (flightId: unknown) => void): (() => void) => {
    const handler = (_event: unknown, flightId: unknown) => listener(flightId);
    ipcRenderer.on('fd:point-out-flight', handler);
    return () => ipcRenderer.off('fd:point-out-flight', handler);
  },
  onNextFlight: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('fd:next-flight', handler);
    return () => ipcRenderer.off('fd:next-flight', handler);
  },
  onAssistantDriving: (listener: (on: unknown) => void): (() => void) => {
    const handler = (_event: unknown, on: unknown) => listener(on);
    ipcRenderer.on('fd:assistant-driving', handler);
    return () => ipcRenderer.off('fd:assistant-driving', handler);
  },
  assistantInterrupted: (): void => ipcRenderer.send('fd:assistant-interrupted'),
  onAssistant: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('fd:assistant', handler);
    return () => ipcRenderer.off('fd:assistant', handler);
  },
  onFlushCloses: (listener: () => Promise<void>): (() => void) => {
    const handler = () => {
      void listener()
        .catch(() => {})
        .finally(() => ipcRenderer.send('fd:closes-flushed'));
    };
    ipcRenderer.on('fd:flush-closes', handler);
    return () => ipcRenderer.off('fd:flush-closes', handler);
  },
  onBoardHidden: (listener: (hidden: unknown) => void): (() => void) => {
    const handler = (_event: unknown, hidden: unknown) => listener(hidden);
    ipcRenderer.on('fd:board-hidden', handler);
    return () => ipcRenderer.off('fd:board-hidden', handler);
  },
  onPcAwake: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('fd:pc-awake', handler);
    return () => ipcRenderer.off('fd:pc-awake', handler);
  },
} satisfies FdApi);
