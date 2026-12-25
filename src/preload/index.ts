import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC_CHANNELS,
  type AppStreamEvent,
  type WindowAgentChatAPI
} from '../shared/types';

const api: WindowAgentChatAPI = {
  app: {
    getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.APP_GET_SETTINGS),
    updateSettings: (patch) => ipcRenderer.invoke(IPC_CHANNELS.APP_UPDATE_SETTINGS, patch),
    setActiveGroup: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.APP_SET_ACTIVE_GROUP, groupId),
    pickDirectory: (defaultPath) => ipcRenderer.invoke(IPC_CHANNELS.APP_PICK_DIRECTORY, defaultPath),
    pickFile: (options) => ipcRenderer.invoke(IPC_CHANNELS.APP_PICK_FILE, options),
    openExternalPath: (targetPath) =>
      ipcRenderer.invoke(IPC_CHANNELS.APP_OPEN_EXTERNAL_PATH, targetPath),
    exportGroupMarkdown: (groupId) =>
      ipcRenderer.invoke(IPC_CHANNELS.APP_EXPORT_GROUP_MARKDOWN, groupId)
  },

  cli: {
    listProviders: () => ipcRenderer.invoke(IPC_CHANNELS.CLI_LIST_PROVIDERS),
    checkAll: () => ipcRenderer.invoke(IPC_CHANNELS.CLI_CHECK_ALL),
    checkOne: (providerId) => ipcRenderer.invoke(IPC_CHANNELS.CLI_CHECK_ONE, providerId),
    refreshQuotas: (providerId) => ipcRenderer.invoke(IPC_CHANNELS.CLI_REFRESH_QUOTAS, providerId),
    setCustomPath: (providerId, executablePath) =>
      ipcRenderer.invoke(IPC_CHANNELS.CLI_SET_CUSTOM_PATH, providerId, executablePath),
    setEnabled: (providerId, enabled) =>
      ipcRenderer.invoke(IPC_CHANNELS.CLI_SET_ENABLED, providerId, enabled),
    ping: (providerId) => ipcRenderer.invoke(IPC_CHANNELS.CLI_PING, providerId),
    openLoginTerminal: (providerId) =>
      ipcRenderer.invoke(IPC_CHANNELS.CLI_OPEN_LOGIN_TERMINAL, providerId),
    toggleAgyServer: (action) => ipcRenderer.invoke(IPC_CHANNELS.CLI_TOGGLE_AGY_SERVER, action),
    getRegistryScan: () => ipcRenderer.invoke(IPC_CHANNELS.CLI_GET_REGISTRY_SCAN),
    scanRegistry: (options) => ipcRenderer.invoke(IPC_CHANNELS.CLI_SCAN_REGISTRY, options),
    inspectFolder: (folderPath, targetProviderId) =>
      ipcRenderer.invoke(IPC_CHANNELS.CLI_INSPECT_FOLDER, folderPath, targetProviderId),
    applyFolderMatch: (providerId, executablePath, folderPath) =>
      ipcRenderer.invoke(IPC_CHANNELS.CLI_APPLY_FOLDER_MATCH, providerId, executablePath, folderPath),
    removeCustomFolder: (folderPath) =>
      ipcRenderer.invoke(IPC_CHANNELS.CLI_REMOVE_CUSTOM_FOLDER, folderPath)
  },

  agents: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.AGENTS_LIST),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENTS_CREATE, input),
    update: (agentId, patch) => ipcRenderer.invoke(IPC_CHANNELS.AGENTS_UPDATE, agentId, patch),
    delete: (agentId) => ipcRenderer.invoke(IPC_CHANNELS.AGENTS_DELETE, agentId)
  },

  groups: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.GROUPS_LIST),
    get: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.GROUPS_GET, groupId),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.GROUPS_CREATE, input),
    openDirect: (agentId) => ipcRenderer.invoke(IPC_CHANNELS.GROUPS_OPEN_DIRECT, agentId),
    update: (groupId, patch) => ipcRenderer.invoke(IPC_CHANNELS.GROUPS_UPDATE, groupId, patch),
    delete: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.GROUPS_DELETE, groupId),
    markRead: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.GROUPS_MARK_READ, groupId),
    addMember: (groupId, agentId) =>
      ipcRenderer.invoke(IPC_CHANNELS.GROUPS_ADD_MEMBER, groupId, agentId),
    removeMember: (groupId, agentId) =>
      ipcRenderer.invoke(IPC_CHANNELS.GROUPS_REMOVE_MEMBER, groupId, agentId),
    updateMember: (groupId, agentId, patch) =>
      ipcRenderer.invoke(IPC_CHANNELS.GROUPS_UPDATE_MEMBER, groupId, agentId, patch),
    resetSessions: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.GROUPS_RESET_SESSIONS, groupId)
  },

  dm: {
    getBridgeInfo: () => ipcRenderer.invoke(IPC_CHANNELS.DM_GET_BRIDGE_INFO),
    sendTest: (agentId, content) => ipcRenderer.invoke(IPC_CHANNELS.DM_SEND_TEST, agentId, content)
  },

  harness: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.HARNESS_GET_STATUS),
    start: (options) => ipcRenderer.invoke(IPC_CHANNELS.HARNESS_START, options),
    stop: () => ipcRenderer.invoke(IPC_CHANNELS.HARNESS_STOP),
    restart: (options) => ipcRenderer.invoke(IPC_CHANNELS.HARNESS_RESTART, options),
    listSessions: (workspacePath) =>
      ipcRenderer.invoke(IPC_CHANNELS.HARNESS_LIST_SESSIONS, workspacePath),
    syncProfiles: () => ipcRenderer.invoke(IPC_CHANNELS.HARNESS_SYNC_PROFILES)
  },

  chat: {
    listMessages: (groupId, options) =>
      ipcRenderer.invoke(IPC_CHANNELS.CHAT_LIST_MESSAGES, groupId, options),
    sendMessage: (input) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_SEND_MESSAGE, input),
    continueDiscussion: (groupId, extraTurns) =>
      ipcRenderer.invoke(IPC_CHANNELS.CHAT_CONTINUE_DISCUSSION, groupId, extraTurns),
    stopGroup: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_STOP_GROUP, groupId),
    stopAll: () => ipcRenderer.invoke(IPC_CHANNELS.CHAT_STOP_ALL),
    clearMessages: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_CLEAR_MESSAGES, groupId),
    getActiveRuns: () => ipcRenderer.invoke(IPC_CHANNELS.CHAT_GET_ACTIVE_RUNS)
  },

  onStreamEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, payload: AppStreamEvent) => {
      listener(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.STREAM_EVENT, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.STREAM_EVENT, handler);
    };
  }
};

contextBridge.exposeInMainWorld('agentChat', api);
