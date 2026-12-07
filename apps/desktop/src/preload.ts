// The menu-bar panel's bridge to the app: a fixed set of requests, nothing else of Node or Electron.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { PopoverState } from './popover-state.ts';

const call = (action: string, ...args: unknown[]) => ipcRenderer.invoke('oit:panel', action, ...args);

contextBridge.exposeInMainWorld('oit', {
  state: () => call('state') as Promise<PopoverState>,
  onState: (listener: (state: PopoverState) => void) => { ipcRenderer.on('oit:state', (_event, state: PopoverState) => listener(state)); },
  // A dropped file's path comes from Electron; the page itself never sees the file system.
  translateFiles: (files: File[]) => call('translate', files.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  translatePaths: (paths: string[]) => call('translate', paths),
  chooseFiles: () => call('choose-files'),
  setLanguage: (code: string) => call('language', code),
  chooseService: (kind: string) => call('service', kind),
  chooseModel: (kind: string, model: string) => call('model', kind, model),
  openDocuments: () => call('open-documents'),
  openJob: (key: number) => call('open-job', key),
  clearFinished: () => call('clear-finished'),
  quit: () => call('quit'),
  hide: () => call('hide'),
  setHeight: (height: number) => call('height', height),
});
