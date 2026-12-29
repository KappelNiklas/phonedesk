'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE = new Set(['devices', 'images', 'plan', 'create', 'cancel', 'start', 'stop', 'delete', 'acceleration', 'pair', 'pair-end',
  'phone:info', 'phone:rotate', 'phone:on-top', 'phone:panel', 'phone:screenshot', 'phone:show-screenshot', 'phone:pick', 'phone:send-file', 'phone:battery',
  'phone:battery-get', 'phone:location', 'phone:sms', 'phone:call', 'phone:microphone', 'phone:library']);
const SEND = new Set(['phone:ack', 'phone:view', 'phone:touch', 'phone:type', 'phone:key', 'phone:shortcut', 'phone:resize', 'phone:minimize', 'phone:close', 'phone:picture']);
const RECEIVE = new Set(['devices', 'progress', 'state', 'frame', 'power', 'audio', 'sound', 'toast', 'cursor', 'video', 'control', 'snapshot']);

contextBridge.exposeInMainWorld('api', {
  async invoke(channel, ...args) {
    if (!INVOKE.has(channel)) throw new Error(`Unbekannter Kanal ${channel}`);
    const { value, error } = await ipcRenderer.invoke(channel, ...args);
    if (error) throw new Error(error);
    return value;
  },
  send(channel, ...args) { if (SEND.has(channel)) ipcRenderer.send(channel, ...args); },
  on(channel, fn) { if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, value) => fn(value)); },
  pathOf: (file) => webUtils.getPathForFile(file),
});
