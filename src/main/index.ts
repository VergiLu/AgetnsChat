import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  Notification,
  shell,
  Tray,
  type NativeImage
} from 'electron';
import { IPC_CHANNELS, type AppStreamEvent } from '../shared/types';
import {
  BridgeHttpServer,
  BridgeRelayEngine,
  resolveBridgeCliScriptPath,
  resolveBridgeMcpScriptPath
} from './bridge/index';
import { ChatOrchestrator } from './chat/index';
import {
  CliManager,
  HarnessWebManager,
  getInstallerScanSnapshotPath,
  isGlobalDshBridgeMcpRegistered,
  QuotaPoller
} from './cli/index';
import { AppStore } from './db/store';
import { DmBridgeServer, resolveDmCliScriptPath } from './dm/bridge-server';
import { DirectMessageService } from './dm/dm-service';
import { registerIpcHandlers } from './ipc';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let store: AppStore | null = null;
let cliManager: CliManager | null = null;
let orchestrator: ChatOrchestrator | null = null;
let dmService: DirectMessageService | null = null;
let dmBridge: DmBridgeServer | null = null;
let quotaPoller: QuotaPoller | null = null;
let harnessManager: HarnessWebManager | null = null;
let bridgeRelay: BridgeRelayEngine | null = null;
let bridgeHttp: BridgeHttpServer | null = null;
let activeGroupId: string | null = 'group-default';
let isQuitting = false;

app.setName('AgentsChat');

function getEnvFlag(primary: string, legacy: string): string | undefined {
  return process.env[primary] ?? process.env[legacy];
}

const allowMultiInstance =
  getEnvFlag('AGENTSCHAT_ALLOW_MULTI_INSTANCE', 'AGENTWECHAT_ALLOW_MULTI_INSTANCE') === '1';

if (!allowMultiInstance) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      focusMainWindow();
    });
  }
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function isMainWindowFocused(): boolean {
  return Boolean(
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()
  );
}

function broadcastEvent(event: AppStreamEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.STREAM_EVENT, event);
    }
  }

  // Push group summary refresh + optional desktop notification on completed agent messages
  if (
    store &&
    orchestrator &&
    event.type === 'message.updated' &&
    event.message.senderType === 'agent' &&
    event.message.status === 'done'
  ) {
    const details = store.getGroupDetails(
      event.groupId,
      orchestrator.getActiveAgentIds(event.groupId)
    );
    if (details) {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.STREAM_EVENT, {
            type: 'group.updated',
            group: details
          } satisfies AppStreamEvent);
        }
      }
      if ((event.message.metadata?.sentDmCount ?? 0) === 0) {
        maybeShowNotification(
          details.id,
          details.name,
          details.muted,
          event.message.senderId,
          event.message.content
        );
      }
    }
  }
}

function maybeShowNotification(
  groupId: string,
  groupName: string,
  groupMuted: boolean,
  senderId: string,
  content: string
): void {
  if (!store || groupMuted) return;
  if (!Notification.isSupported()) return;

  const settings = store.getSettings();
  if (!settings.enableNotifications) return;

  if (isMainWindowFocused()) return;

  const agent = store.getAgent(senderId);
  const senderName = agent?.name ?? senderId;
  const preview = content.replace(/\s+/g, ' ').trim().slice(0, 120) || '收到一条新回复';

  const notification = new Notification({
    title: `${groupName} · ${senderName}`,
    body: preview
  });
  notification.on('click', () => {
    focusMainWindow();
    broadcastEvent({ type: 'app.focus_group', groupId });
  });
  notification.show();
}

function createWindow(appIcon: NativeImage): BrowserWindow {
  const initialTheme = store?.getSettings().theme ?? 'light';
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: 'AgentsChat',
    icon: appIcon,
    autoHideMenuBar: true,
    backgroundColor: initialTheme === 'dark' ? '#191919' : '#F5F5F5',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false
    }
  });

  // Strictly restrict embedded <webview> to the locally spawned DeepSeek Harness loopback origin
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;

    const allowedOrigin = harnessManager?.getAllowedOrigin();
    const src = String(params.src || '');
    if (!allowedOrigin || !src.startsWith(`${allowedOrigin}/`)) {
      event.preventDefault();
    }
  });

  win.setMenuBarVisibility(false);

  win.on('ready-to-show', () => {
    win.show();
  });

  win.on('hide', () => {
    quotaPoller?.pause();
  });

  win.on('minimize', () => {
    quotaPoller?.pause();
  });

  win.on('show', () => {
    quotaPoller?.resume();
  });

  win.on('focus', () => {
    quotaPoller?.resume();
  });

  win.on('close', (event) => {
    if (
      !isQuitting &&
      store?.getSettings().minimizeToTray &&
      getEnvFlag('AGENTSCHAT_NO_TRAY_MINIMIZE', 'AGENTWECHAT_NO_TRAY_MINIMIZE') !== '1' &&
      tray
    ) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  if (rendererUrl) {
    void win.loadURL(rendererUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return win;
}

function createTray(appIcon: NativeImage): Tray | null {
  if (getEnvFlag('AGENTSCHAT_DISABLE_TRAY', 'AGENTWECHAT_DISABLE_TRAY') === '1') {
    return null;
  }

  try {
    const t = new Tray(appIcon.resize({ width: 16, height: 16 }));
    t.setToolTip('AgentsChat — 多 Agent 微信协作端');

    const contextMenu = Menu.buildFromTemplate([
      {
        label: '打开 AgentsChat',
        click: () => {
          if (!mainWindow || mainWindow.isDestroyed()) {
            mainWindow = createWindow(appIcon);
          } else {
            focusMainWindow();
          }
        }
      },
      {
        label: '重新检测全部 CLI',
        click: () => {
          void cliManager?.checkAll();
        }
      },
      {
        label: '扫描注册表查找 Agent',
        click: () => {
          void cliManager?.scanRegistry({ origin: 'manual', autoApply: true });
        }
      },
      {
        label: '急停全部 Agent',
        click: () => {
          orchestrator?.stopAll();
          bridgeRelay?.stopAll();
        }
      },
      { type: 'separator' },
      {
        label: '退出 AgentsChat',
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ]);

    t.setContextMenu(contextMenu);
    t.on('click', () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        mainWindow = createWindow(appIcon);
      } else if (mainWindow.isVisible()) {
        focusMainWindow();
      } else {
        focusMainWindow();
      }
    });
    return t;
  } catch {
    return null;
  }
}

/**
 * Loads the high-resolution bespoke AgentsChat PNG icon from disk
 * (packaged resources/icon.png -> dev resources/icon.png -> build/icon.png),
 * keeping the procedural PNG generator only as a last-resort fallback.
 */
function createAppIcon(): NativeImage {
  const candidates = [
    ...(app.isPackaged ? [join(process.resourcesPath, 'icon.png')] : []),
    join(__dirname, '../../resources/icon.png'),
    join(__dirname, '../../build/icon.png'),
    join(process.resourcesPath, 'icon.png')
  ];

  for (const candidate of candidates) {
    if (!candidate || !existsSync(candidate)) continue;
    try {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) {
        return img;
      }
    } catch {
      // Try next candidate
    }
  }

  return createFallbackAppIcon();
}

/**
 * Last-resort procedural 32x32 WeChat-green PNG icon if disk assets are unavailable.
 */
function createFallbackAppIcon(): NativeImage {
  const size = 32;
  const rgba = Buffer.alloc(size * size * 4, 0);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Rounded square mask (radius 7)
      const cx = x < 7 ? 7 - x : x > size - 8 ? x - (size - 8) : 0;
      const cy = y < 7 ? 7 - y : y > size - 8 ? y - (size - 8) : 0;
      if (cx * cx + cy * cy > 49) continue;

      // Default background: WeChat green (#07C160)
      let r = 7;
      let g = 193;
      let b = 96;
      const a = 255;

      // Primary chat bubble oval (white)
      const dx1 = (x - 14.5) / 8.5;
      const dy1 = (y - 14.5) / 6.8;
      const inBubble1 = dx1 * dx1 + dy1 * dy1 <= 1;

      // Secondary overlapping mini-bubble (soft mint-white)
      const dx2 = (x - 20.5) / 5.5;
      const dy2 = (y - 19.5) / 4.4;
      const inBubble2 = dx2 * dx2 + dy2 * dy2 <= 1;

      if (inBubble1 || inBubble2) {
        r = 255;
        g = 255;
        b = 255;
      }

      // Two subtle green eyes inside main bubble
      const eye1 = (x - 11.5) ** 2 + (y - 13.8) ** 2 <= 1.8;
      const eye2 = (x - 16.5) ** 2 + (y - 13.8) ** 2 <= 1.8;
      if (eye1 || eye2) {
        r = 7;
        g = 193;
        b = 96;
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
    }
  }

  return nativeImage.createFromBuffer(encodePng(size, size, rgba));
}

function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw);

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ============================================================================
// Application Lifecycle
// ============================================================================

app.whenReady().then(() => {
  app.setAppUserModelId('com.agentschat.desktop');

  const dataDir =
    getEnvFlag('AGENTSCHAT_DATA_DIR', 'AGENTWECHAT_DATA_DIR') ||
    join(app.getPath('userData'), 'data');
  store = new AppStore(dataDir);

  cliManager = new CliManager(store, {
    onEvent: broadcastEvent
  });

  dmService = new DirectMessageService({
    store,
    getActiveGroupId: () => activeGroupId,
    isWindowFocused: () => isMainWindowFocused(),
    getActiveAgentIds: (gid) => orchestrator?.getActiveAgentIds(gid) ?? [],
    emit: broadcastEvent,
    onNotify: ({ group, title, body, urgent }) => {
      if (!store || !Notification.isSupported()) return;
      const winFocused = isMainWindowFocused();
      if (!store.getSettings().enableNotifications || group.muted) return;
      if (winFocused && !urgent) return;

      const notification = new Notification({ title, body });
      notification.on('click', () => {
        focusMainWindow();
        broadcastEvent({ type: 'app.focus_group', groupId: group.id });
      });
      notification.show();
    }
  });

  const initialSettings = store.getSettings();
  dmBridge = new DmBridgeServer({
    dataDir,
    dmService,
    enabled: initialSettings.enableLocalDmBridge,
    cliScriptPath: resolveDmCliScriptPath()
  });

  if (initialSettings.enableLocalDmBridge) {
    void dmBridge.start().catch((err) => {
      broadcastEvent({
        type: 'system.notice',
        level: 'warning',
        text: `本地 DM Bridge 启动失败: ${err instanceof Error ? err.message : String(err)}`
      });
    });
  }

  orchestrator = new ChatOrchestrator({
    store,
    getAdapter: (providerId) => cliManager?.getAdapter(providerId),
    emit: broadcastEvent,
    onAgentDm: (payload) => {
      if (!dmService) return null;
      const res = dmService.deliverAgentDm({
        agentId: payload.agentId,
        providerId: payload.providerId,
        content: payload.content,
        title: payload.title,
        priority: payload.priority,
        origin: {
          kind: 'group_private',
          title: payload.title ?? null,
          priority: payload.priority,
          sourceGroupId: payload.sourceGroupId,
          sourceGroupName: payload.sourceGroupName,
          sourceMessageId: payload.sourceMessageId
        }
      });
      return { messageId: res.message.messageId };
    },
    onTurnFinished: (providerId) => {
      void cliManager?.refreshQuotas(providerId).catch(() => {});
    },
    getExtraEnv: ({ agentId }) =>
      store?.getSettings().enableLocalDmBridge ? dmBridge?.getSubprocessEnv(agentId) : undefined
  });

  quotaPoller = new QuotaPoller({
    refreshOne: (providerId) =>
      cliManager ? cliManager.refreshQuotas(providerId) : Promise.resolve([]),
    refreshAll: () => (cliManager ? cliManager.refreshQuotas() : Promise.resolve([])),
    getIntervalSec: () => store?.getSettings().quotaRefreshIntervalSec ?? 60,
    onError: () => {}
  });

  const bridgeMcpScriptPath = resolveBridgeMcpScriptPath();
  const bridgeCliScriptPath = resolveBridgeCliScriptPath();

  // Sync persisted bridgeGlobalDshRegistered setting with actual ~/.dsh/cordis.patch.yml state
  const detectedGlobalDsh = isGlobalDshBridgeMcpRegistered();
  if (initialSettings.bridgeGlobalDshRegistered !== detectedGlobalDsh) {
    store.updateSettings({ bridgeGlobalDshRegistered: detectedGlobalDsh });
  }

  bridgeRelay = new BridgeRelayEngine({
    store,
    getAdapter: (providerId) => cliManager?.getAdapter(providerId),
    getProvider: (providerId) => cliManager?.getProvider(providerId) ?? null,
    emit: broadcastEvent,
    mcpScriptPath: bridgeMcpScriptPath,
    cliScriptPath: bridgeCliScriptPath,
    isGlobalDshRegistered: () => isGlobalDshBridgeMcpRegistered(),
    onRelayFinished: (providerId) => {
      void cliManager?.refreshQuotas(providerId).catch(() => {});
    },
    onNotifyUser: (payload) => {
      if (!dmService) return { ok: false, error: 'DM service unavailable' };
      try {
        const res = dmService.deliverAgentDm({
          agentId: payload.fromAgent || 'agent-dsh',
          providerId: 'dsh',
          content: payload.message,
          title: payload.title ?? '桥接模式提醒',
          priority: payload.priority ?? 'normal',
          origin: {
            kind: 'bridge_push',
            title: payload.title ?? '桥接模式提醒',
            priority: payload.priority ?? 'normal'
          }
        });
        return {
          ok: true,
          groupId: res.group.id,
          messageId: res.message.messageId
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        };
      }
    },
    getExtraEnv: ({ targetAgentId }) => {
      const env: Record<string, string> = {};
      if (store?.getSettings().enableLocalDmBridge && dmBridge) {
        Object.assign(env, dmBridge.getSubprocessEnv(targetAgentId));
      }
      if (bridgeHttp) {
        Object.assign(env, bridgeHttp.getSubprocessEnv());
      }
      return Object.keys(env).length > 0 ? env : undefined;
    }
  });

  bridgeHttp = new BridgeHttpServer({
    dataDir,
    engine: bridgeRelay,
    mcpScriptPath: bridgeMcpScriptPath,
    cliScriptPath: bridgeCliScriptPath
  });

  void bridgeHttp.start().catch((err) => {
    broadcastEvent({
      type: 'system.notice',
      level: 'warning',
      text: `桥接模式本地服务启动失败: ${err instanceof Error ? err.message : String(err)}`
    });
  });

  harnessManager = new HarnessWebManager({
    getDshProvider: () => cliManager?.getProvider('dsh') ?? null,
    ensureDshChecked: () => (cliManager ? cliManager.checkOne('dsh') : Promise.resolve(null)),
    emit: broadcastEvent,
    bridgeMcpScriptPath,
    dataDir
  });

  registerIpcHandlers({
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
    setActiveGroupId: (gid) => {
      activeGroupId = gid;
    },
    getMainWindow: () => mainWindow,
    emit: broadcastEvent
  });

  const appIcon = createAppIcon();
  tray = createTray(appIcon);
  mainWindow = createWindow(appIcon);

  // Trigger non-blocking parallel startup CLI discovery + Layer 1 & Layer 2 health inspection.
  // On first launch, post-install launch, or whenever a fresh NSIS installer scan snapshot is present,
  // run the full Windows Registry Agent scan first (which saves the report, emits cli.registry_scan_updated,
  // and immediately feeds matched providers into checkAll()).
  if (getEnvFlag('AGENTSCHAT_SKIP_STARTUP_CHECK', 'AGENTWECHAT_SKIP_STARTUP_CHECK') !== '1') {
    const isPostInstallFlag = process.argv.includes('--post-install-scan');
    const installerSnapshotPath = getInstallerScanSnapshotPath();
    const savedReport = store.getRegistryScanReport();
    const savedScannedMs = savedReport ? Date.parse(savedReport.scannedAt) : NaN;
    let hasFreshInstallerSnapshot = false;
    if (installerSnapshotPath && existsSync(installerSnapshotPath)) {
      try {
        const snapMtimeMs = statSync(installerSnapshotPath).mtimeMs;
        hasFreshInstallerSnapshot =
          !savedReport ||
          !Number.isFinite(savedScannedMs) ||
          snapMtimeMs > savedScannedMs + 1_000;
      } catch {
        hasFreshInstallerSnapshot = false;
      }
    }

    const needsInitialRegistryScan =
      isPostInstallFlag ||
      !initialSettings.initialRegistryScanCompleted ||
      !savedReport ||
      hasFreshInstallerSnapshot;

    const startupProbe = needsInitialRegistryScan
      ? cliManager
          .scanRegistry({
            origin:
              isPostInstallFlag || hasFreshInstallerSnapshot ? 'installer' : 'first_launch',
            autoApply: true,
            preferInstallerSnapshot: true
          })
          .then(({ report }) => {
            store?.updateSettings({ initialRegistryScanCompleted: true });
            if (report.error) {
              broadcastEvent({
                type: 'system.notice',
                level: 'warning',
                text: `启动注册表扫描部分受限: ${report.error}`
              });
            }
          })
      : cliManager.checkAll().then(() => undefined);

    void startupProbe
      .catch((err) => {
        broadcastEvent({
          type: 'system.notice',
          level: 'warning',
          text: `启动 CLI 自动检测异常: ${err instanceof Error ? err.message : String(err)}`
        });
      })
      .finally(() => {
        quotaPoller?.start();
      });
  } else {
    quotaPoller.start();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(appIcon);
    } else {
      focusMainWindow();
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  try {
    quotaPoller?.stop();
  } catch {
    // ignore
  }
  try {
    bridgeRelay?.stopAll();
  } catch {
    // ignore
  }
  try {
    void bridgeHttp?.stop().catch(() => {});
  } catch {
    // ignore
  }
  try {
    void dmBridge?.stop().catch(() => {});
  } catch {
    // ignore
  }
  try {
    void harnessManager?.stop().catch(() => {});
  } catch {
    // ignore
  }
  try {
    orchestrator?.stopAll();
  } catch {
    // ignore
  }
  if (tray) {
    tray.destroy();
    tray = null;
  }
  try {
    store?.close();
  } catch {
    // ignore
  }
});

app.on('window-all-closed', () => {
  const keepInTray =
    Boolean(tray) &&
    Boolean(store?.getSettings().minimizeToTray) &&
    getEnvFlag('AGENTSCHAT_NO_TRAY_MINIMIZE', 'AGENTWECHAT_NO_TRAY_MINIMIZE') !== '1' &&
    !isQuitting;
  if (process.platform !== 'darwin' && !keepInTray) {
    app.quit();
  }
});
