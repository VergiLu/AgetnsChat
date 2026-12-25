import { copyFileSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import {
  IPC_CHANNELS,
  type AgyServerStatus,
  type AppSettings,
  type AppStreamEvent,
  type BridgeAskInput,
  type ChatMode,
  type CliProviderId,
  type CreateAgentInput,
  type CreateGroupInput,
  type MessageAttachment,
  type MessageRecord,
  type SendMessageInput,
  type UpdateAgentInput,
  type UpdateGroupInput
} from '../shared/types';
import type { BridgeHttpServer, BridgeRelayEngine } from './bridge/index';
import type { ChatOrchestrator } from './chat/index';
import {
  listHarnessSessions,
  registerGlobalDshBridgeMcp,
  type CliManager,
  type HarnessWebManager,
  type QuotaPoller
} from './cli/index';
import type { AppStore } from './db/store';
import type { DmBridgeServer } from './dm/bridge-server';
import type { DirectMessageService } from './dm/dm-service';
import {
  inspectDroppedPaths,
  listDirectoryEntries,
  parseRawFileTarget,
  readFilePreview,
  resolveFilePaths,
  revealPathInExplorer,
  saveClipboardImage
} from './files/index';

export interface IpcDependencies {
  store: AppStore;
  dataDir: string;
  cliManager: CliManager;
  orchestrator: ChatOrchestrator;
  dmService: DirectMessageService;
  dmBridge: DmBridgeServer;
  quotaPoller: QuotaPoller;
  harnessManager?: HarnessWebManager;
  bridgeRelay: BridgeRelayEngine;
  bridgeHttp: BridgeHttpServer;
  setActiveGroupId: (groupId: string | null) => void;
  getMainWindow: () => BrowserWindow | null;
  emit: (event: AppStreamEvent) => void;
}

const CHAT_MODE_LABELS: Record<ChatMode, string> = {
  mention: '@点名模式',
  auto_discuss: '自由互聊模式',
  round_robin: '圆桌轮流模式',
  pipeline: '流水线接力模式'
};

export function registerIpcHandlers(deps: IpcDependencies): void {
  const {
    store,
    dataDir,
    cliManager,
    orchestrator,
    dmService,
    dmBridge,
    quotaPoller,
    harnessManager,
    bridgeRelay,
    bridgeHttp,
    setActiveGroupId,
    getMainWindow,
    emit
  } = deps;

  const emitGroupUpdated = (groupId: string): void => {
    const details = store.getGroupDetails(groupId, orchestrator.getActiveAgentIds(groupId));
    if (details) {
      emit({ type: 'group.updated', group: details });
    }
  };

  const appendSystemNoticeMessage = (
    groupId: string,
    content: string,
    noticeKind: 'info' | 'warning' = 'info'
  ): MessageRecord => {
    const msg = store.appendMessage({
      groupId,
      senderType: 'system',
      senderId: 'system',
      content,
      status: 'done',
      metadata: { noticeKind }
    });
    emit({ type: 'message.created', groupId, message: msg });
    return msg;
  };

  // Remove any previously registered handlers if re-initialized
  for (const channel of Object.values(IPC_CHANNELS)) {
    if (channel !== IPC_CHANNELS.STREAM_EVENT) {
      ipcMain.removeHandler(channel);
    }
  }

  // ==========================================================================
  // App & Native Dialogs
  // ==========================================================================

  ipcMain.handle(IPC_CHANNELS.APP_GET_SETTINGS, () => {
    return store.getSettings();
  });

  ipcMain.handle(
    IPC_CHANNELS.APP_UPDATE_SETTINGS,
    async (_event, patch: Partial<AppSettings>) => {
      const prev = store.getSettings();
      const next = store.updateSettings(patch ?? {});

      if (prev.enableLocalDmBridge !== next.enableLocalDmBridge) {
        dmBridge.setEnabled(next.enableLocalDmBridge);
        if (next.enableLocalDmBridge) {
          try {
            await dmBridge.start();
          } catch (err) {
            emit({
              type: 'system.notice',
              level: 'warning',
              text: `本地 DM Bridge 启动失败: ${err instanceof Error ? err.message : String(err)}`
            });
          }
        } else {
          await dmBridge.stop();
        }
      }

      if (prev.quotaRefreshIntervalSec !== next.quotaRefreshIntervalSec) {
        quotaPoller.setIntervalSec(next.quotaRefreshIntervalSec);
      }

      return next;
    }
  );

  ipcMain.handle(IPC_CHANNELS.APP_SET_ACTIVE_GROUP, (_event, groupId: string | null) => {
    setActiveGroupId(groupId ?? null);
    return { ok: true };
  });

  ipcMain.handle(IPC_CHANNELS.APP_PICK_DIRECTORY, async (_event, defaultPath?: string) => {
    const win = getMainWindow();
    const options: Electron.OpenDialogOptions = {
      title: '选择工作区目录',
      properties: ['openDirectory', 'createDirectory'],
      ...(defaultPath ? { defaultPath } : {})
    };
    const res = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle(
    IPC_CHANNELS.APP_PICK_FILE,
    async (
      _event,
      options?: {
        title?: string;
        filters?: Array<{ name: string; extensions: string[] }>;
        defaultPath?: string;
        multi?: boolean;
      }
    ) => {
      const win = getMainWindow();
      const properties: Electron.OpenDialogOptions['properties'] = ['openFile'];
      if (options?.multi) properties.push('multiSelections');

      const dialogOptions: Electron.OpenDialogOptions = {
        title: options?.title || '选择文件',
        properties,
        ...(options?.defaultPath ? { defaultPath: options.defaultPath } : {}),
        ...(options?.filters ? { filters: options.filters } : {})
      };
      const res = win
        ? await dialog.showOpenDialog(win, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (res.canceled) return [];
      return res.filePaths;
    }
  );

  ipcMain.handle(IPC_CHANNELS.APP_OPEN_EXTERNAL_PATH, async (_event, targetPath: string) => {
    if (!targetPath) return;
    if (/^https?:\/\//i.test(targetPath)) {
      await shell.openExternal(targetPath);
    } else {
      await shell.openPath(targetPath);
    }
  });

  ipcMain.handle(IPC_CHANNELS.APP_EXPORT_GROUP_MARKDOWN, async (_event, groupId: string) => {
    const group = store.getGroup(groupId);
    if (!group) {
      return { canceled: true };
    }

    const safeFileName =
      group.name.replace(/[\\/:*?"<>|]+/g, '_').trim() || `group-${group.id}`;
    const win = getMainWindow();
    const saveOptions: Electron.SaveDialogOptions = {
      title: '导出群聊记录为 Markdown',
      defaultPath: `${safeFileName}.md`,
      filters: [{ name: 'Markdown 文件', extensions: ['md'] }]
    };

    const res = win
      ? await dialog.showSaveDialog(win, saveOptions)
      : await dialog.showSaveDialog(saveOptions);

    if (res.canceled || !res.filePath) {
      return { canceled: true };
    }

    const markdown = renderGroupMarkdown(store, groupId);
    writeFileSync(res.filePath, markdown, 'utf8');
    return { canceled: false, filePath: res.filePath };
  });

  // ==========================================================================
  // CLI Discovery & Health
  // ==========================================================================

  ipcMain.handle(IPC_CHANNELS.CLI_LIST_PROVIDERS, () => {
    return cliManager.listProviders();
  });

  ipcMain.handle(IPC_CHANNELS.CLI_CHECK_ALL, async () => {
    return cliManager.checkAll();
  });

  ipcMain.handle(IPC_CHANNELS.CLI_CHECK_ONE, async (_event, providerId: CliProviderId) => {
    return cliManager.checkOne(providerId);
  });

  ipcMain.handle(IPC_CHANNELS.CLI_REFRESH_QUOTAS, async (_event, providerId?: CliProviderId) => {
    return cliManager.refreshQuotas(providerId);
  });

  ipcMain.handle(
    IPC_CHANNELS.CLI_SET_CUSTOM_PATH,
    async (_event, providerId: CliProviderId, executablePath: string | null) => {
      return cliManager.setCustomPath(providerId, executablePath);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.CLI_SET_ENABLED,
    async (_event, providerId: CliProviderId, enabled: boolean) => {
      return cliManager.setEnabled(providerId, enabled);
    }
  );

  ipcMain.handle(IPC_CHANNELS.CLI_PING, async (_event, providerId: CliProviderId) => {
    return cliManager.ping(providerId);
  });

  ipcMain.handle(
    IPC_CHANNELS.CLI_OPEN_LOGIN_TERMINAL,
    async (_event, providerId: CliProviderId) => {
      return cliManager.openLoginTerminal(providerId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.CLI_TOGGLE_AGY_SERVER,
    async (_event, action: 'start' | 'stop' | 'status') => {
      const result: { ok: boolean; status: AgyServerStatus; output: string } =
        await cliManager.toggleAgyServer(action);
      return result;
    }
  );

  ipcMain.handle(IPC_CHANNELS.CLI_GET_REGISTRY_SCAN, () => {
    return cliManager.getRegistryScan();
  });

  ipcMain.handle(
    IPC_CHANNELS.CLI_SCAN_REGISTRY,
    async (_event, options?: { autoApply?: boolean }) => {
      const result = await cliManager.scanRegistry({
        origin: 'manual',
        autoApply: options?.autoApply ?? true
      });
      if (!store.getSettings().initialRegistryScanCompleted) {
        store.updateSettings({ initialRegistryScanCompleted: true });
      }
      return result;
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.CLI_INSPECT_FOLDER,
    async (_event, folderPath: string, targetProviderId?: CliProviderId | null) => {
      return cliManager.inspectFolder(folderPath, targetProviderId ?? null);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.CLI_APPLY_FOLDER_MATCH,
    async (_event, providerId: CliProviderId, executablePath: string, folderPath?: string) => {
      return cliManager.applyFolderMatch(providerId, executablePath, folderPath);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.CLI_REMOVE_CUSTOM_FOLDER,
    (_event, folderPath: string) => {
      return cliManager.removeCustomFolder(folderPath);
    }
  );

  // ==========================================================================
  // Agents Directory
  // ==========================================================================

  ipcMain.handle(IPC_CHANNELS.AGENTS_LIST, () => {
    return store.listAgents();
  });

  ipcMain.handle(IPC_CHANNELS.AGENTS_CREATE, (_event, input: CreateAgentInput) => {
    return store.createAgent(input);
  });

  ipcMain.handle(
    IPC_CHANNELS.AGENTS_UPDATE,
    (_event, agentId: string, patch: UpdateAgentInput) => {
      const updated = store.updateAgent(agentId, patch);
      if (!updated) {
        throw new Error(`Agent not found: ${agentId}`);
      }
      if (patch.name !== undefined) {
        for (const group of store.listGroups()) {
          if (group.kind === 'direct' && group.directAgentId === agentId) {
            emitGroupUpdated(group.id);
          }
        }
      }
      return updated;
    }
  );

  ipcMain.handle(IPC_CHANNELS.AGENTS_DELETE, (_event, agentId: string) => {
    const ok = store.deleteAgent(agentId);
    if (ok) {
      for (const group of store.listGroups()) {
        emitGroupUpdated(group.id);
      }
    }
    return { ok };
  });

  // ==========================================================================
  // Groups & Members
  // ==========================================================================

  ipcMain.handle(IPC_CHANNELS.GROUPS_LIST, () => {
    return store.listGroupDetails(orchestrator.getActiveRunsMap());
  });

  ipcMain.handle(IPC_CHANNELS.GROUPS_GET, (_event, groupId: string) => {
    return store.getGroupDetails(groupId, orchestrator.getActiveAgentIds(groupId));
  });

  ipcMain.handle(IPC_CHANNELS.GROUPS_CREATE, (_event, input: CreateGroupInput) => {
    const created = store.createGroup(input);
    const details = store.getGroupDetails(created.id, []);
    if (!details) {
      throw new Error(`Failed to load created group: ${created.id}`);
    }
    emit({ type: 'group.updated', group: details });
    return details;
  });

  ipcMain.handle(IPC_CHANNELS.GROUPS_OPEN_DIRECT, (_event, agentId: string) => {
    const details = store.ensureDirectConversation(agentId);
    emitGroupUpdated(details.id);
    return details;
  });

  ipcMain.handle(
    IPC_CHANNELS.GROUPS_UPDATE,
    (_event, groupId: string, patch: UpdateGroupInput) => {
      const previous = store.getGroup(groupId);
      const updated = store.updateGroup(groupId, patch);
      if (!updated) {
        throw new Error(`Group not found: ${groupId}`);
      }

      if (previous && patch.chatMode && patch.chatMode !== previous.chatMode) {
        appendSystemNoticeMessage(
          groupId,
          `群聊模式已切换为「${CHAT_MODE_LABELS[patch.chatMode] ?? patch.chatMode}」。`
        );
      }

      const details = store.getGroupDetails(groupId, orchestrator.getActiveAgentIds(groupId));
      if (!details) {
        throw new Error(`Failed to load group details: ${groupId}`);
      }
      emit({ type: 'group.updated', group: details });
      return details;
    }
  );

  ipcMain.handle(IPC_CHANNELS.GROUPS_DELETE, (_event, groupId: string) => {
    orchestrator.stopGroup(groupId);
    const ok = store.deleteGroup(groupId);
    return { ok };
  });

  ipcMain.handle(IPC_CHANNELS.GROUPS_MARK_READ, (_event, groupId: string) => {
    setActiveGroupId(groupId);
    store.clearUnread(groupId);
    emitGroupUpdated(groupId);
    return { ok: true };
  });

  ipcMain.handle(IPC_CHANNELS.GROUPS_ADD_MEMBER, (_event, groupId: string, agentId: string) => {
    const group = store.getGroup(groupId);
    if (group?.kind === 'direct') {
      throw new Error('私聊会话不支持添加其他成员');
    }
    const agent = store.getAgent(agentId);
    if (!agent) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    const alreadyMember = store.getGroupMember(groupId, agentId);
    store.addGroupMember(groupId, agentId, { allowWrite: false });
    if (!alreadyMember) {
      appendSystemNoticeMessage(groupId, `${agent.name} 已加入群聊。`);
    }
    const details = store.getGroupDetails(groupId, orchestrator.getActiveAgentIds(groupId));
    if (!details) {
      throw new Error(`Group not found: ${groupId}`);
    }
    emit({ type: 'group.updated', group: details });
    return details;
  });

  ipcMain.handle(
    IPC_CHANNELS.GROUPS_REMOVE_MEMBER,
    (_event, groupId: string, agentId: string) => {
      const group = store.getGroup(groupId);
      if (group?.kind === 'direct') {
        throw new Error('私聊会话不可移除目标 Agent');
      }
      const agent = store.getAgent(agentId);
      const removed = store.removeGroupMember(groupId, agentId);
      if (removed && agent) {
        appendSystemNoticeMessage(groupId, `${agent.name} 已移出群聊。`);
      }
      const details = store.getGroupDetails(groupId, orchestrator.getActiveAgentIds(groupId));
      if (!details) {
        throw new Error(`Group not found: ${groupId}`);
      }
      emit({ type: 'group.updated', group: details });
      return details;
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.GROUPS_UPDATE_MEMBER,
    (
      _event,
      groupId: string,
      agentId: string,
      patch: { allowWrite?: boolean; sortOrder?: number; externalSessionId?: string | null }
    ) => {
      const updated = store.updateGroupMember(groupId, agentId, patch);
      if (!updated) {
        throw new Error(`Group member not found: ${groupId} / ${agentId}`);
      }
      const details = store.getGroupDetails(groupId, orchestrator.getActiveAgentIds(groupId));
      if (!details) {
        throw new Error(`Group not found: ${groupId}`);
      }
      emit({ type: 'group.updated', group: details });
      return details;
    }
  );

  ipcMain.handle(IPC_CHANNELS.GROUPS_RESET_SESSIONS, (_event, groupId: string) => {
    orchestrator.stopGroup(groupId);
    const dividerMessage = orchestrator.insertContextDivider(groupId);
    emitGroupUpdated(groupId);
    return { ok: true, dividerMessage };
  });

  // ==========================================================================
  // Direct Messaging & Local Bridge
  // ==========================================================================

  ipcMain.handle(IPC_CHANNELS.DM_GET_BRIDGE_INFO, () => {
    return dmBridge.getInfo();
  });

  ipcMain.handle(
    IPC_CHANNELS.DM_SEND_TEST,
    (_event, agentId?: string, content?: string) => {
      const res = dmService.deliverAgentDm({
        agentId: agentId || 'agent-codex',
        content:
          content?.trim() ||
          '这是一条来自本地 DM Bridge 的测试私信，点击可直达 1对1 任务会话。',
        origin: {
          kind: 'bridge_push',
          title: '测试私信提醒',
          priority: 'normal'
        }
      });
      return res.message;
    }
  );

  // ==========================================================================
  // DeepSeek Harness Embedded Workbench & Session Sync
  // ==========================================================================

  ipcMain.handle(IPC_CHANNELS.HARNESS_GET_STATUS, () => {
    if (!harnessManager) {
      return {
        state: 'stopped',
        url: null,
        port: null,
        version: null,
        profileName: 'web',
        syncedPlugins: [],
        headlessPlugins: [],
        desktopModel: null,
        desktopReasoningEffort: null,
        startedAt: null,
        error: null
      };
    }
    return harnessManager.getStatus();
  });

  ipcMain.handle(
    IPC_CHANNELS.HARNESS_START,
    async (_event, options?: { syncPlugins?: boolean }) => {
      if (!harnessManager) {
        throw new Error('HarnessWebManager 未初始化');
      }
      return harnessManager.start(options);
    }
  );

  ipcMain.handle(IPC_CHANNELS.HARNESS_STOP, async () => {
    if (!harnessManager) {
      throw new Error('HarnessWebManager 未初始化');
    }
    return harnessManager.stop();
  });

  ipcMain.handle(
    IPC_CHANNELS.HARNESS_RESTART,
    async (_event, options?: { syncPlugins?: boolean }) => {
      if (!harnessManager) {
        throw new Error('HarnessWebManager 未初始化');
      }
      return harnessManager.restart(options);
    }
  );

  ipcMain.handle(IPC_CHANNELS.HARNESS_LIST_SESSIONS, (_event, workspacePath?: string | null) => {
    return listHarnessSessions(workspacePath ?? null);
  });

  ipcMain.handle(IPC_CHANNELS.HARNESS_SYNC_PROFILES, () => {
    if (!harnessManager) {
      throw new Error('HarnessWebManager 未初始化');
    }
    const synced = harnessManager.syncProfiles();
    return {
      webProfile: synced.webProfile,
      headlessProfile: synced.headlessProfile,
      webPlugins: synced.webPlugins,
      headlessPlugins: synced.headlessPlugins
    };
  });

  // ==========================================================================
  // WeChat File Access, Preview, Explorer Tracing & Forwarding
  // ==========================================================================

  ipcMain.handle(IPC_CHANNELS.FILES_INSPECT_PATHS, (_event, paths: string[]) => {
    return inspectDroppedPaths(Array.isArray(paths) ? paths : [], {
      generateImagePreview: true,
      source: 'drop'
    });
  });

  ipcMain.handle(
    IPC_CHANNELS.FILES_RESOLVE_PATHS,
    (_event, rawPaths: string[], workspacePath?: string | null) => {
      return resolveFilePaths(Array.isArray(rawPaths) ? rawPaths : [], workspacePath ?? null);
    }
  );

  ipcMain.handle(IPC_CHANNELS.FILES_REVEAL_IN_EXPLORER, (_event, targetPath: string) => {
    return revealPathInExplorer(String(targetPath || ''), {
      showItemInFolder: (p) => shell.showItemInFolder(p)
    });
  });

  ipcMain.handle(IPC_CHANNELS.FILES_OPEN_FILE, async (_event, targetPath: string) => {
    const raw = String(targetPath || '').trim();
    if (!raw) return { ok: false, error: '路径为空' };
    const parsed = parseRawFileTarget(raw);
    const cleaned = parsed.pathPart || raw;
    if (!existsSync(cleaned)) {
      return { ok: false, error: '目标文件不存在' };
    }
    try {
      const errMsg = await shell.openPath(cleaned);
      if (errMsg) return { ok: false, error: errMsg };
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.FILES_SAVE_AS,
    async (_event, sourcePath: string, defaultName?: string) => {
      const raw = String(sourcePath || '').trim();
      const parsed = parseRawFileTarget(raw);
      const cleaned = parsed.pathPart || raw;
      if (!cleaned || !existsSync(cleaned)) {
        return { canceled: true, error: '源文件不存在' };
      }
      try {
        if (statSync(cleaned).isDirectory()) {
          return { canceled: true, error: '暂不支持将文件夹直接另存为单个文件' };
        }
      } catch {
        return { canceled: true, error: '无法读取源文件状态' };
      }

      const win = getMainWindow();
      const saveOptions: Electron.SaveDialogOptions = {
        title: '另存为',
        defaultPath: defaultName?.trim() || basename(cleaned)
      };
      const res = win
        ? await dialog.showSaveDialog(win, saveOptions)
        : await dialog.showSaveDialog(saveOptions);
      if (res.canceled || !res.filePath) {
        return { canceled: true };
      }

      try {
        copyFileSync(cleaned, res.filePath);
        return { canceled: false, filePath: res.filePath };
      } catch (err) {
        return {
          canceled: false,
          error: err instanceof Error ? err.message : String(err)
        };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.FILES_SAVE_CLIPBOARD_IMAGE,
    (_event, dataUrl: string, ext?: string) => {
      return saveClipboardImage(dataDir, String(dataUrl || ''), ext);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.FILES_READ_PREVIEW,
    (_event, targetPath: string, options?: { maxBytes?: number }) => {
      return readFilePreview(String(targetPath || ''), options);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.FILES_LIST_DIR,
    (_event, dirPath: string, options?: { showHidden?: boolean }) => {
      return listDirectoryEntries(String(dirPath || ''), options);
    }
  );

  ipcMain.handle(IPC_CHANNELS.FILES_LIST_CHAT_FILES, (_event, groupId?: string | null) => {
    return store.listChatFiles(groupId ?? null);
  });

  ipcMain.handle(
    IPC_CHANNELS.FILES_SEARCH_MESSAGES,
    (
      _event,
      options: {
        query: string;
        groupId?: string | null;
        filter?: 'all' | 'files' | 'images';
        senderId?: string | null;
        limit?: number;
      }
    ) => {
      return store.searchMessages(options ?? { query: '' });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.FILES_FORWARD_FILES,
    (
      _event,
      input: {
        targetGroupIds: string[];
        attachments: MessageAttachment[];
        note?: string;
      }
    ) => {
      const targetGroupIds = Array.from(
        new Set((input?.targetGroupIds ?? []).filter((id) => typeof id === 'string' && id.trim()))
      );
      const rawAtts = Array.isArray(input?.attachments) ? input.attachments : [];
      if (targetGroupIds.length === 0 || rawAtts.length === 0) {
        return { ok: false, sentCount: 0 };
      }

      const forwardedAttachments: MessageAttachment[] = rawAtts.map((att) => ({
        ...att,
        source: 'forward'
      }));
      const note = input?.note?.trim() || '';
      const defaultContent =
        note ||
        `[转发文件] ${forwardedAttachments.map((a) => a.name).join('、')}`;

      let sentCount = 0;
      for (const groupId of targetGroupIds) {
        const group = store.getGroup(groupId);
        if (!group) continue;
        const { completion } = orchestrator.sendMessage({
          groupId,
          content: defaultContent,
          attachments: forwardedAttachments
        });
        emitGroupUpdated(groupId);
        void completion
          .catch((err) => {
            emit({
              type: 'system.notice',
              groupId,
              level: 'error',
              text: `转发文件后编排异常: ${err instanceof Error ? err.message : String(err)}`
            });
          })
          .finally(() => {
            emitGroupUpdated(groupId);
          });
        sentCount++;
      }

      return { ok: sentCount > 0, sentCount };
    }
  );

  // ==========================================================================
  // Bridge Mode (Primary Harness <-> Downstream CLIs)
  // ==========================================================================

  ipcMain.handle(IPC_CHANNELS.BRIDGE_GET_INFO, () => {
    return bridgeHttp.getInfo();
  });

  ipcMain.handle(IPC_CHANNELS.BRIDGE_LIST_RELAYS, (_event, limit?: number) => {
    return bridgeRelay.listRelays(limit);
  });

  ipcMain.handle(IPC_CHANNELS.BRIDGE_ASK, async (_event, input: BridgeAskInput) => {
    return bridgeRelay.ask(input);
  });

  ipcMain.handle(
    IPC_CHANNELS.BRIDGE_APPROVE,
    (_event, relayId: string, options?: { alwaysAllowTarget?: boolean }) => {
      return bridgeRelay.approve(relayId, options);
    }
  );

  ipcMain.handle(IPC_CHANNELS.BRIDGE_REJECT, (_event, relayId: string, reason?: string) => {
    return bridgeRelay.reject(relayId, reason);
  });

  ipcMain.handle(IPC_CHANNELS.BRIDGE_ABORT, (_event, relayId: string) => {
    return bridgeRelay.abort(relayId);
  });

  ipcMain.handle(IPC_CHANNELS.BRIDGE_STOP_ALL, () => {
    return bridgeRelay.stopAll();
  });

  ipcMain.handle(IPC_CHANNELS.BRIDGE_CLEAR_RELAYS, () => {
    return bridgeRelay.clearRelays();
  });

  ipcMain.handle(
    IPC_CHANNELS.BRIDGE_SET_GLOBAL_DSH_REGISTERED,
    (_event, enabled: boolean) => {
      const res = registerGlobalDshBridgeMcp(Boolean(enabled), {
        bridgeMcpScriptPath: bridgeHttp.mcpScriptPath,
        bridgeDataDir: dataDir
      });
      store.updateSettings({ bridgeGlobalDshRegistered: res.registered });
      bridgeRelay.emitStatusUpdated();
      return res;
    }
  );

  // ==========================================================================
  // Chat Messages & Orchestration
  // ==========================================================================

  ipcMain.handle(
    IPC_CHANNELS.CHAT_LIST_MESSAGES,
    (_event, groupId: string, options?: { sinceSeq?: number; limit?: number }) => {
      return store.listMessages(groupId, options);
    }
  );

  ipcMain.handle(IPC_CHANNELS.CHAT_SEND_MESSAGE, (_event, input: SendMessageInput) => {
    const { userMessage, completion } = orchestrator.sendMessage(input);
    emitGroupUpdated(input.groupId);

    void completion
      .catch((err) => {
        emit({
          type: 'system.notice',
          groupId: input.groupId,
          level: 'error',
          text: `群聊编排异常: ${err instanceof Error ? err.message : String(err)}`
        });
      })
      .finally(() => {
        emitGroupUpdated(input.groupId);
      });

    return { userMessage };
  });

  ipcMain.handle(
    IPC_CHANNELS.CHAT_CONTINUE_DISCUSSION,
    (_event, groupId: string, extraTurns?: number) => {
      const result = orchestrator.continueDiscussion(groupId, extraTurns ?? 2);
      if (result.ok) {
        void result.completion
          .catch((err) => {
            emit({
              type: 'system.notice',
              groupId,
              level: 'error',
              text: `继续讨论异常: ${err instanceof Error ? err.message : String(err)}`
            });
          })
          .finally(() => {
            emitGroupUpdated(groupId);
          });
      }
      return { ok: result.ok };
    }
  );

  ipcMain.handle(IPC_CHANNELS.CHAT_STOP_GROUP, (_event, groupId: string) => {
    const res = orchestrator.stopGroup(groupId);
    emitGroupUpdated(groupId);
    return res;
  });

  ipcMain.handle(IPC_CHANNELS.CHAT_STOP_ALL, () => {
    const res = orchestrator.stopAll();
    for (const group of store.listGroups()) {
      emitGroupUpdated(group.id);
    }
    return res;
  });

  ipcMain.handle(IPC_CHANNELS.CHAT_CLEAR_MESSAGES, (_event, groupId: string) => {
    orchestrator.stopGroup(groupId);
    store.clearMessages(groupId);
    emitGroupUpdated(groupId);
    return { ok: true };
  });

  ipcMain.handle(IPC_CHANNELS.CHAT_GET_ACTIVE_RUNS, () => {
    return orchestrator.getActiveRuns();
  });
}

function renderGroupMarkdown(store: AppStore, groupId: string): string {
  const group = store.getGroup(groupId);
  if (!group) return '';

  const agents = new Map(store.listAgents().map((a) => [a.id, a]));
  const members = store.getGroupMembers(groupId);
  const messages = store.listMessages(groupId, { limit: 1000 });
  const msgById = new Map(messages.map((m) => [m.messageId, m]));
  const isDirect = group.kind === 'direct';
  const directTargetName =
    (group.directAgentId ? agents.get(group.directAgentId)?.name : null) ??
    members.map((m) => agents.get(m.agentId)?.name ?? m.agentId)[0] ??
    group.name;

  const lines: string[] = [
    `# ${isDirect ? `${directTargetName}（1对1私聊）` : group.name}`,
    '',
    ...(isDirect
      ? [
          `- **会话类型**: 1对1 Agent 私聊`,
          `- **对话 Agent**: ${directTargetName}`
        ]
      : [
          `- **群聊模式**: ${CHAT_MODE_LABELS[group.chatMode] ?? group.chatMode}`,
          `- **群成员**: ${members.map((m) => agents.get(m.agentId)?.name ?? m.agentId).join('、') || '无'}`
        ]),
    `- **工作区**: ${group.workspacePath || '未绑定'}`,
    `- **导出时间**: ${new Date().toLocaleString('zh-CN')}`,
    ''
  ];

  if (!isDirect && group.announcement.trim()) {
    lines.push('## 群公告', '', `> ${group.announcement.trim().replace(/\r?\n/g, '\n> ')}`, '');
  }

  lines.push('## 聊天记录', '');

  for (const msg of messages) {
    const time = new Date(msg.createdAt).toLocaleString('zh-CN');
    const sender =
      msg.senderType === 'user'
        ? '我 (用户)'
        : msg.senderType === 'system'
          ? '系统提示'
          : (agents.get(msg.senderId)?.name ?? msg.senderId);

    if (msg.senderType === 'system') {
      lines.push(`---`, `*[${time}] 系统：${msg.content}*`, '');
      continue;
    }

    const latency = msg.latencyMs != null ? ` · ${(msg.latencyMs / 1000).toFixed(1)}s` : '';
    const statusTag = msg.status !== 'done' ? ` [${msg.status}]` : '';
    lines.push(`### ${sender} (${time}${latency}${statusTag})`, '');

    if (msg.replyToMessageId) {
      const quoted = msgById.get(msg.replyToMessageId);
      if (quoted) {
        const snippet = quoted.content.replace(/\s+/g, ' ').slice(0, 120);
        lines.push(`> 引用: ${snippet}`, '');
      }
    }

    if (msg.thinkingText.trim()) {
      lines.push(
        '<details>',
        '<summary>思考过程</summary>',
        '',
        msg.thinkingText.trim(),
        '',
        '</details>',
        ''
      );
    }

    lines.push(msg.content || '*(空消息)*', '');
  }

  return lines.join('\n');
}
