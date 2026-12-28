import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const electronPath = require.resolve('electron');
const nativePath = require.resolve('./nativeBrowser.cjs');
const cache = require.cache as Record<string, NodeModule | undefined>;
const previousElectron = cache[electronPath];
const previousNative = cache[nativePath];

const ENV_NAMES = ['TERMINUS_E2E_PERMISSION_ANSWER', 'TERMINUS_E2E_GEO_ANSWER', 'TERMINUS_E2E_CAM_ANSWER'];
const savedEnv: Record<string, string | undefined> = {};
let tempDirs: string[] = [];

type SessionFake = {
  setUserAgent: ReturnType<typeof vi.fn>;
  setPermissionRequestHandler: ReturnType<typeof vi.fn>;
  setPermissionCheckHandler: ReturnType<typeof vi.fn>;
  _request?: (contents: unknown, permission: string, callback: (allowed: boolean) => void, details?: unknown) => void;
  _check?: (contents: unknown, permission: string, origin: string) => boolean;
};

type ContentsFake = EventEmitter & {
  getType: ReturnType<typeof vi.fn>;
  session: SessionFake;
  setUserAgent: ReturnType<typeof vi.fn>;
  setWindowOpenHandler: ReturnType<typeof vi.fn>;
  getURL: ReturnType<typeof vi.fn>;
  isDestroyed: ReturnType<typeof vi.fn>;
  windowOpenHandler?: (details: { url: string }) => { action: string };
};

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terminus-native-'));
  tempDirs.push(dir);
  return dir;
}

function makeSession(): SessionFake {
  const session: SessionFake = {
    setUserAgent: vi.fn(),
    setPermissionRequestHandler: vi.fn((handler) => {
      session._request = handler;
    }),
    setPermissionCheckHandler: vi.fn((handler) => {
      session._check = handler;
    }),
  };
  return session;
}

function makeContents(type: string, session: SessionFake, url = 'https://origen.test/pagina'): ContentsFake {
  const contents = new EventEmitter() as ContentsFake;
  contents.getType = vi.fn(() => type);
  contents.session = session;
  contents.setUserAgent = vi.fn();
  contents.setWindowOpenHandler = vi.fn((handler) => {
    contents.windowOpenHandler = handler;
  });
  contents.getURL = vi.fn(() => url);
  contents.isDestroyed = vi.fn(() => false);
  return contents;
}

function loadNative() {
  const userDataDir = tempDir();
  const app = new EventEmitter() as EventEmitter & {
    getPath: ReturnType<typeof vi.fn>;
    getLocale: ReturnType<typeof vi.fn>;
  };
  app.getPath = vi.fn(() => userDataDir);
  app.getLocale = vi.fn(() => 'es');
  const dialog = { showMessageBox: vi.fn(async () => ({ response: 0 })) };
  const screen = { getCursorScreenPoint: vi.fn(() => ({ x: 15, y: 25 })) };
  cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: { app, dialog, screen },
    children: [],
    paths: [],
  } as unknown as NodeModule;
  delete cache[nativePath];
  const mod = require('./nativeBrowser.cjs') as {
    registerNativeGuests: (options?: {
      getWindow?: () => unknown;
      onSessionCreated?: (session: SessionFake) => void;
      isBlocked?: (url: string) => boolean;
    }) => void;
    listNativeSessions: () => unknown[];
  };
  return { mod, app, dialog, screen, userDataDir };
}

function makeHostWindow(options: { destroyed?: () => boolean } = {}) {
  const webContents = new EventEmitter() as EventEmitter & { send: ReturnType<typeof vi.fn> };
  webContents.send = vi.fn();
  return {
    webContents,
    isDestroyed: vi.fn(() => options.destroyed?.() ?? false),
    getContentBounds: vi.fn(() => ({ x: 10, y: 20, width: 800, height: 600 })),
  };
}

const ask = (session: SessionFake, contents: ContentsFake, permission: string, details?: unknown) =>
  new Promise<boolean>((resolve) => {
    session._request?.(contents, permission, resolve, details);
  });

beforeEach(() => {
  for (const key of ENV_NAMES) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  tempDirs = [];
});

afterEach(() => {
  vi.useRealTimers();
  for (const key of ENV_NAMES) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  tempDirs = [];
  if (previousElectron) cache[electronPath] = previousElectron;
  else delete cache[electronPath];
  if (previousNative) cache[nativePath] = previousNative;
  else delete cache[nativePath];
});

describe('invitados nativos del proceso principal', () => {
  it('reescribe el UA en la webview adjunta y configura cada sesión de invitado una vez', () => {
    const { mod, app } = loadNative();
    const host = makeHostWindow();
    const onSessionCreated = vi.fn();
    mod.registerNativeGuests({ getWindow: () => host, onSessionCreated, isBlocked: () => false });

    const window = { webContents: new EventEmitter() };
    app.emit('browser-window-created', {}, window);
    const attached = window.webContents.listeners('did-attach-webview') as Array<
      (event: unknown, contents: { setUserAgent: ReturnType<typeof vi.fn> }) => void
    >;
    expect(attached).toHaveLength(1);
    const guestContents = { setUserAgent: vi.fn() };
    attached[0]({}, guestContents);
    expect(guestContents.setUserAgent).toHaveBeenCalledWith(expect.stringContaining('Chrome'));

    app.emit('web-contents-created', {}, makeContents('page', makeSession()));
    const session = makeSession();
    const guest = makeContents('webview', session);
    app.emit('web-contents-created', {}, guest);

    expect(mod.listNativeSessions()).toEqual([session]);
    expect(session.setUserAgent).toHaveBeenCalledWith(expect.stringContaining('Chrome'));
    expect(session.setPermissionRequestHandler).toHaveBeenCalledTimes(1);
    expect(session.setPermissionCheckHandler).toHaveBeenCalledTimes(1);
    expect(onSessionCreated).toHaveBeenCalledWith(session);

    // Otra webview con la misma sesión no la vuelve a configurar.
    app.emit('web-contents-created', {}, makeContents('webview', session));
    expect(session.setUserAgent).toHaveBeenCalledTimes(1);
    expect(session.setPermissionRequestHandler).toHaveBeenCalledTimes(1);
    expect(mod.listNativeSessions()).toHaveLength(1);
  });

  it('un fallo al avisar la sesión nueva no impide crear el invitado', () => {
    const { mod, app } = loadNative();
    const host = makeHostWindow();
    mod.registerNativeGuests({
      getWindow: () => host,
      onSessionCreated: () => {
        throw new Error('bloqueador roto');
      },
    });
    const session = makeSession();
    expect(() => app.emit('web-contents-created', {}, makeContents('webview', session))).not.toThrow();
    expect(session.setPermissionRequestHandler).toHaveBeenCalled();
  });

  it('pregunta permisos con el gancho del E2E, recuerda la decisión y contesta el chequeo', async () => {
    const { mod, app, userDataDir } = loadNative();
    const host = makeHostWindow();
    mod.registerNativeGuests({ getWindow: () => host });
    const session = makeSession();
    const contents = makeContents('webview', session, 'https://geo.test/x');
    app.emit('web-contents-created', {}, contents);

    process.env.TERMINUS_E2E_GEO_ANSWER = 'allow';
    expect(await ask(session, contents, 'geolocation')).toBe(true);
    expect(session._check?.(contents, 'geolocation', 'https://geo.test')).toBe(true);
    expect(fs.existsSync(path.join(userDataDir, 'permissions.json'))).toBe(true);

    delete process.env.TERMINUS_E2E_GEO_ANSWER;
    process.env.TERMINUS_E2E_PERMISSION_ANSWER = 'deny';
    const other = makeContents('webview', session, 'https://denegado.test/y');
    expect(await ask(session, other, 'media')).toBe(false);
    expect(session._check?.(contents, 'media', 'https://denegado.test')).toBe(false);

    delete process.env.TERMINUS_E2E_PERMISSION_ANSWER;
    const dialogContents = makeContents('webview', session, 'https://dialogo.test/z');
    expect(await ask(session, dialogContents, 'notifications')).toBe(true);
    expect(session._check?.(contents, 'notifications', 'https://dialogo.test')).toBe(true);
  });

  it('pregunta por diálogo y deniega permisos no preguntables o sin origen', async () => {
    const { mod, app, dialog } = loadNative();
    const host = makeHostWindow();
    mod.registerNativeGuests({ getWindow: () => host });
    const session = makeSession();
    const contents = makeContents('webview', session, 'https://pregunta.test/a');
    app.emit('web-contents-created', {}, contents);

    expect(await ask(session, contents, 'clipboard-read')).toBe(true);
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
    const firstDialogCall = dialog.showMessageBox.mock.calls[0] as unknown as [unknown, { message?: string }];
    expect(firstDialogCall[1].message).toContain('pregunta.test');

    dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
    const deniedContents = makeContents('webview', session, 'https://otro-dialogo.test/b');
    expect(await ask(session, deniedContents, 'media')).toBe(false);

    const calls = dialog.showMessageBox.mock.calls.length;
    expect(await ask(session, contents, 'midi')).toBe(false);
    expect(await ask(session, makeContents('webview', session, ''), 'media', { requestingUrl: '' })).toBe(false);
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(calls);
  });

  it('sin ventana disponible no pregunta nada', async () => {
    const { mod, app, dialog } = loadNative();
    let destroyed = false;
    const host = makeHostWindow({ destroyed: () => destroyed });
    mod.registerNativeGuests({ getWindow: () => host });
    const session = makeSession();
    const contents = makeContents('webview', session, 'https://sin-ventana.test/a');
    app.emit('web-contents-created', {}, contents);
    destroyed = true;
    expect(await ask(session, contents, 'media')).toBe(false);
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('abre target=_blank como pestaña nueva, deniega esquemas no web y bloqueados', async () => {
    const { mod, app } = loadNative();
    const host = makeHostWindow();
    mod.registerNativeGuests({
      getWindow: () => host,
      isBlocked: (url) => url.includes('bloqueada'),
    });
    const session = makeSession();
    const contents = makeContents('webview', session);
    app.emit('web-contents-created', {}, contents);

    expect(contents.windowOpenHandler?.({ url: 'https://nueva.test/a' })).toEqual({ action: 'deny' });
    expect(host.webContents.send).toHaveBeenCalledWith('terminus:browser:open-tab', 'https://nueva.test/a');

    host.webContents.send.mockClear();
    expect(contents.windowOpenHandler?.({ url: 'file:///C:/x' })).toEqual({ action: 'deny' });
    expect(contents.windowOpenHandler?.({ url: 'https://bloqueada.test/a' })).toEqual({ action: 'deny' });
    expect(host.webContents.send).not.toHaveBeenCalled();
  });

  it('bloquea navegación no web y reenvía el menú contextual con coordenadas', () => {
    const { mod, app } = loadNative();
    const host = makeHostWindow();
    mod.registerNativeGuests({ getWindow: () => host });
    const session = makeSession();
    const contents = makeContents('webview', session);
    app.emit('web-contents-created', {}, contents);

    const [navigate] = contents.listeners('will-navigate') as Array<(event: { preventDefault: () => void }, url: string) => void>;
    const fileEvent = { preventDefault: vi.fn() };
    navigate(fileEvent, 'file:///C:/secreto');
    expect(fileEvent.preventDefault).toHaveBeenCalled();
    const webEvent = { preventDefault: vi.fn() };
    navigate(webEvent, 'https://permitida.test/a');
    expect(webEvent.preventDefault).not.toHaveBeenCalled();

    const [menu] = contents.listeners('context-menu') as Array<
      (event: unknown, params: { linkURL?: string; selectionText?: string }) => void
    >;
    menu({}, { linkURL: 'https://enlace.test/', selectionText: 'texto' });
    expect(host.webContents.send).toHaveBeenCalledWith('terminus:context-menu:frame', {
      x: 5,
      y: 5,
      pageURL: 'https://origen.test/pagina',
      linkURL: 'https://enlace.test/',
      selectionText: 'texto',
    });

    host.webContents.send.mockClear();
    contents.isDestroyed.mockReturnValue(true);
    menu({}, { linkURL: 'https://enlace.test/' });
    expect(host.webContents.send).not.toHaveBeenCalled();
  });
});
