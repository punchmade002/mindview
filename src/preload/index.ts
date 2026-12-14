// The only bridge between the window and the main process.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ChatItem, FleetSnapshot, MindViewApi } from '../shared/types';

function on<A extends unknown[]>(channel: string, cb: (...args: A) => void) {
  const h = (_e: IpcRendererEvent, ...args: unknown[]) => cb(...(args as A));
  ipcRenderer.on(channel, h);
  return () => void ipcRenderer.off(channel, h);
}

const api: MindViewApi = {
  setup: () => ipcRenderer.invoke('setup'),
  pickRepo: () => ipcRenderer.invoke('pickRepo'),
  spawn: (task, kind) => ipcRenderer.invoke('spawn', task, kind),
  send: (id, text) => ipcRenderer.invoke('send', id, text),
  answer: (askId, allow, message) => ipcRenderer.invoke('answer', askId, allow, message),
  stop: (id) => ipcRenderer.invoke('stop', id),
  adopt: (id) => ipcRenderer.invoke('adopt', id),
  archive: (id) => ipcRenderer.invoke('archive', id),
  undo: (id) => ipcRenderer.invoke('undo', id),
  diff: (id) => ipcRenderer.invoke('diff', id),
  chat: (id) => ipcRenderer.invoke('chat', id),
  context: (id) => ipcRenderer.invoke('context', id),
  ask: (q) => ipcRenderer.invoke('ask', q),
  addRule: (t) => ipcRenderer.invoke('addRule', t),
  ptyOpen: (id, c, r) => ipcRenderer.invoke('ptyOpen', id, c, r),
  ptyInput: (id, d) => ipcRenderer.send('ptyInput', id, d),
  ptyResize: (id, c, r) => ipcRenderer.send('ptyResize', id, c, r),
  openExternal: (url) => ipcRenderer.send('openExternal', url),
  onFleet: (cb) => on<[FleetSnapshot]>('fleet', cb),
  onChat: (cb) => on<[string, ChatItem]>('chat', cb),
  onPty: (cb) => on<[string, string]>('pty', cb),
};

contextBridge.exposeInMainWorld('mindview', api);
