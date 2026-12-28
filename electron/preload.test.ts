import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const electronPath = require.resolve('electron');
const preloadPath = require.resolve('./preload.cjs');

type Listener = (...args: unknown[]) => void;

const previousElectron = require.cache[electronPath];
const previousPreload = require.cache[preloadPath];

let exposed: Record<string, any>;
let listeners: Map<string, Set<Listener>>;
let send: ReturnType<typeof vi.fn>;
let invoke: ReturnType<typeof vi.fn>;

function loadPreload() {
  exposed = {};
  listeners = new Map();
  send = vi.fn();
  invoke = vi.fn(async () => 'ok');
  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld: (name: string, api: unknown) => {
        exposed[name] = api;
      },
    },
    ipcRenderer: {
      send,
      invoke,
      on: (channel: string, listener: Listener) => {
        if (!listeners.has(channel)) listeners.set(channel, new Set());
        listeners.get(channel)?.add(listener);
      },
      removeListener: (channel: string, listener: Listener) => {
        listeners.get(channel)?.delete(listener);
      },
    },
  };
  (require.cache as Record<string, NodeModule | undefined>)[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: fakeElectron,
    children: [],
    paths: [],
  } as unknown as NodeModule;
  delete (require.cache as Record<string, NodeModule | undefined>)[preloadPath];
  require('./preload.cjs');
}

const emit = (channel: string, ...args: unknown[]) => {
  for (const listener of [...(listeners.get(channel) ?? [])]) listener(...args);
};

afterEach(() => {
  if (previousElectron) (require.cache as Record<string, NodeModule | undefined>)[electronPath] = previousElectron;
  else delete (require.cache as Record<string, NodeModule | undefined>)[electronPath];
  if (previousPreload) (require.cache as Record<string, NodeModule | undefined>)[preloadPath] = previousPreload;
  else delete (require.cache as Record<string, NodeModule | undefined>)[preloadPath];
});

describe('preload de Electron', () => {
  it('expone las API de escritorio con su plataforma', () => {
    loadPreload();
    expect(Object.keys(exposed)).toEqual(
      expect.arrayContaining([
        'terminusDesktop',
        'terminusNative',
        'terminusShell',
        'terminusFs',
        'terminusArchive',
        'terminusPty',
      ])
    );
    expect(exposed.terminusNative).toEqual({ available: true });
    expect(exposed.terminusDesktop.platform).toBe(process.platform);
    expect(exposed.terminusShell).toMatchObject({ platform: process.platform, available: true });
    expect(exposed.terminusFs).toMatchObject({ platform: process.platform, available: true });
    expect(exposed.terminusArchive.available).toBe(true);
    expect(exposed.terminusPty.available).toBe(true);
  });

  it('reenvía los métodos de ventana, descargas, red, extensiones y actualizaciones', async () => {
    loadPreload();
    const desktop = exposed.terminusDesktop;
    desktop.minimize();
    desktop.close();
    await desktop.toggleMaximize();
    await desktop.isMaximized();
    await desktop.listDownloads();
    await desktop.cancelDownload('d1');
    await desktop.showDownload('d1');
    await desktop.getAdblockCosmetics('https://a.test');
    await desktop.getAdblockState();
    await desktop.setAdblockEnabled(false);
    await desktop.getNetworkState();
    await desktop.setAllowPrivateNetworks(true);
    await desktop.listBrowserExtensions();
    await desktop.addBrowserExtension();
    await desktop.removeBrowserExtension('ext1');
    await desktop.getUpdateState();
    await desktop.setUpdateMode('manual');
    await desktop.checkForUpdates();
    await desktop.installUpdate();

    expect(send).toHaveBeenCalledWith('terminus:window:minimize');
    expect(send).toHaveBeenCalledWith('terminus:window:close');
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([
      'terminus:window:toggle-maximize',
      'terminus:window:is-maximized',
      'terminus:downloads:list',
      'terminus:downloads:cancel',
      'terminus:downloads:show',
      'terminus:adblock:cosmetics',
      'terminus:adblock:state',
      'terminus:adblock:set-enabled',
      'terminus:network:state',
      'terminus:network:set-allow-private',
      'terminus:extensions:list',
      'terminus:extensions:add',
      'terminus:extensions:remove',
      'terminus:updates:state',
      'terminus:updates:set-mode',
      'terminus:updates:check',
      'terminus:updates:install',
    ]);
    expect(invoke).toHaveBeenCalledWith('terminus:network:set-allow-private', true);
    expect(invoke).toHaveBeenCalledWith('terminus:extensions:remove', 'ext1');
  });

  it('reenvía shell, archivos, archivos comprimidos y PTY', () => {
    loadPreload();
    exposed.terminusShell.run({ command: 'echo' });
    exposed.terminusFs.info();
    exposed.terminusFs.resolveDirectory({ path: 'C:/' });
    exposed.terminusArchive.extract({ archive: 'a.zip' });
    exposed.terminusArchive.create({ dir: 'C:/x' });
    exposed.terminusPty.create({ cols: 80, rows: 24 });
    exposed.terminusPty.write('p1', 'hola');
    exposed.terminusPty.resize('p1', 100, 30);
    exposed.terminusPty.kill('p1');

    expect(invoke).toHaveBeenCalledWith('terminus:shell:run', { command: 'echo' });
    expect(invoke).toHaveBeenCalledWith('terminus:fs:info');
    expect(invoke).toHaveBeenCalledWith('terminus:fs:resolve-directory', { path: 'C:/' });
    expect(invoke).toHaveBeenCalledWith('terminus:archive:extract', { archive: 'a.zip' });
    expect(invoke).toHaveBeenCalledWith('terminus:archive:create', { dir: 'C:/x' });
    expect(invoke).toHaveBeenCalledWith('terminus:pty:create', { cols: 80, rows: 24 });
    expect(send).toHaveBeenCalledWith('terminus:pty:write', { id: 'p1', data: 'hola' });
    expect(send).toHaveBeenCalledWith('terminus:pty:resize', { id: 'p1', cols: 100, rows: 30 });
    expect(send).toHaveBeenCalledWith('terminus:pty:kill', 'p1');
  });

  it('suscribe y desuscribe eventos, y tolera callbacks que no son función', () => {
    loadPreload();
    const desktop = exposed.terminusDesktop;

    expect(desktop.onMaximizedChange('no')(undefined)).toBeUndefined();
    expect(listeners.get('terminus:window:maximized-changed')?.size ?? 0).toBe(0);
    const maxCallback = vi.fn();
    const offMax = desktop.onMaximizedChange(maxCallback);
    expect(listeners.get('terminus:window:maximized-changed')?.size).toBe(1);
    emit('terminus:window:maximized-changed', {}, 1);
    expect(maxCallback).toHaveBeenCalledWith(true);
    offMax();
    expect(listeners.get('terminus:window:maximized-changed')?.size).toBe(0);

    const contextCallback = vi.fn();
    desktop.onFrameContextMenu(contextCallback);
    emit('terminus:frame-context-menu', {});
    expect(contextCallback).not.toHaveBeenCalled();
    emit('terminus:context-menu:frame', null);
    expect(contextCallback).toHaveBeenCalledWith({});
    emit('terminus:context-menu:frame', {}, { x: 3, y: 4 });
    expect(contextCallback).toHaveBeenLastCalledWith({ x: 3, y: 4 });

    const findCallback = vi.fn();
    desktop.onFindShortcut(findCallback);
    emit('terminus:find:shortcut');
    expect(findCallback).toHaveBeenCalledTimes(1);

    const openCallback = vi.fn();
    desktop.onOpenTab(openCallback);
    emit('terminus:browser:open-tab', {}, '');
    emit('terminus:browser:open-tab', {}, 42);
    expect(openCallback).not.toHaveBeenCalled();
    emit('terminus:browser:open-tab', {}, 'https://nueva.test/');
    expect(openCallback).toHaveBeenCalledWith('https://nueva.test/');

    expect(desktop.onDownloadsUpdate('x')).toBeTypeOf('function');
    const downloadsCallback = vi.fn();
    desktop.onDownloadsUpdate(downloadsCallback);
    emit('terminus:downloads:update', {}, { items: [] });
    expect(downloadsCallback).toHaveBeenCalledWith({ items: [] });

    const updateCallback = vi.fn();
    desktop.onUpdateProgress(updateCallback);
    emit('terminus:updates:progress', {}, { phase: 'checking' });
    expect(updateCallback).toHaveBeenCalledWith({ phase: 'checking' });

    const dataCallback = vi.fn();
    const exitCallback = vi.fn();
    exposed.terminusPty.onData(dataCallback);
    exposed.terminusPty.onExit(exitCallback);
    emit('terminus:pty:data', {}, { id: 'p1', data: 'x' });
    emit('terminus:pty:exit', {}, { id: 'p1', code: 0 });
    expect(dataCallback).toHaveBeenCalledWith({ id: 'p1', data: 'x' });
    expect(exitCallback).toHaveBeenCalledWith({ id: 'p1', code: 0 });
  });
});
