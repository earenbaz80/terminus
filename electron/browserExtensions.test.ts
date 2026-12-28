import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const electronPath = require.resolve('electron');
const nativePath = require.resolve('./nativeBrowser.cjs');
const extensionsPath = require.resolve('./browserExtensions.cjs');

type SessionFake = {
  loadExtension: ReturnType<typeof vi.fn>;
  removeExtension: ReturnType<typeof vi.fn>;
};

const cache = require.cache as Record<string, NodeModule | undefined>;
const previousElectron = cache[electronPath];
const previousNative = cache[nativePath];
const previousExtensions = cache[extensionsPath];

let tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeExtensionDir(name = 'Extensión de prueba'): string {
  const dir = tempDir('terminus-ext-');
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name, version: '1.2.3' }),
    'utf8'
  );
  return dir;
}

function setModule(id: string, exports: unknown) {
  cache[id] = {
    id,
    filename: id,
    loaded: true,
    exports,
    children: [],
    paths: [],
  } as unknown as NodeModule;
}

function makeSession(extensionId?: string | (() => string)): SessionFake {
  let calls = 0;
  return {
    loadExtension: vi.fn(async () => {
      calls += 1;
      const id = typeof extensionId === 'function' ? extensionId() : extensionId;
      return id ? { id } : {};
    }),
    removeExtension: vi.fn(),
  };
}

function loadExtensions(sessions: SessionFake[], options: { throwSessions?: boolean } = {}) {
  const userDataDir = tempDir('terminus-ext-userdata-');
  const defaultSession = makeSession('no-debe-cargarse');
  const fakeElectron = {
    app: {
      getPath: vi.fn((name: string) => {
        expect(name).toBe('userData');
        return userDataDir;
      }),
    },
    session: { defaultSession },
  };
  const fakeNative = {
    listNativeSessions: vi.fn(() => {
      if (options.throwSessions) throw new Error('sin sesiones');
      return sessions;
    }),
  };
  setModule(electronPath, fakeElectron);
  setModule(nativePath, fakeNative);
  delete cache[extensionsPath];
  const mod = require('./browserExtensions.cjs') as {
    addBrowserExtension: (dir: string) => Promise<{ ok: boolean; error?: string; extensions?: unknown[] }>;
    listBrowserExtensions: () => Array<Record<string, unknown>>;
    loadBrowserExtensionsIntoSession: (target: unknown) => Promise<void>;
    removeBrowserExtension: (idOrPath: string) => Promise<{ ok: boolean; error?: string; extensions?: unknown[] }>;
  };
  return { mod, defaultSession, userDataDir };
}

beforeEach(() => {
  tempDirs = [];
});

afterEach(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  tempDirs = [];
  if (previousElectron) cache[electronPath] = previousElectron;
  else delete cache[electronPath];
  if (previousNative) cache[nativePath] = previousNative;
  else delete cache[nativePath];
  if (previousExtensions) cache[extensionsPath] = previousExtensions;
  else delete cache[extensionsPath];
});

describe('extensiones de navegador en el proceso principal', () => {
  it('empieza vacío y rechaza una carpeta sin manifiesto válido', async () => {
    const session = makeSession('ext-a');
    const { mod } = loadExtensions([session]);
    expect(mod.listBrowserExtensions()).toEqual([]);
    const invalid = await mod.addBrowserExtension(tempDir('terminus-ext-empty-'));
    expect(invalid).toEqual({ ok: false, error: 'manifest' });
    expect(session.loadExtension).not.toHaveBeenCalled();
  });

  it('carga la extensión solo en las sesiones de sitio y no la duplica', async () => {
    const sessionA = makeSession('ext-a');
    const sessionB = makeSession('ext-b');
    const { mod, defaultSession, userDataDir } = loadExtensions([sessionA, sessionB]);
    const dir = makeExtensionDir();

    const first = await mod.addBrowserExtension(dir);
    expect(first.ok).toBe(true);
    expect(sessionA.loadExtension).toHaveBeenCalledWith(dir, { allowFileAccess: true });
    expect(sessionB.loadExtension).toHaveBeenCalledWith(dir, { allowFileAccess: true });
    expect(defaultSession.loadExtension).not.toHaveBeenCalled();

    const listed = mod.listBrowserExtensions();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      path: dir,
      name: 'Extensión de prueba',
      version: '1.2.3',
      manifestVersion: 3,
      id: 'ext-b',
    });
    const stored = JSON.parse(fs.readFileSync(path.join(userDataDir, 'browser-extensions.json'), 'utf8'));
    expect(stored.extensions).toEqual([{ path: dir, id: 'ext-b' }]);

    const again = await mod.addBrowserExtension(dir);
    expect(again.ok).toBe(true);
    expect(again.extensions).toHaveLength(1);
    expect(sessionA.loadExtension).toHaveBeenCalledTimes(1);
    expect(sessionB.loadExtension).toHaveBeenCalledTimes(1);
  });

  it('tolera una extensión incompatible y no reintenta cargarla', async () => {
    const session: SessionFake = {
      loadExtension: vi.fn(async () => {
        throw new Error('incompatible');
      }),
      removeExtension: vi.fn(),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { mod } = loadExtensions([session]);
      const dir = makeExtensionDir();
      const result = await mod.addBrowserExtension(dir);
      expect(result.ok).toBe(true);
      expect(session.loadExtension).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalled();
      await mod.loadBrowserExtensionsIntoSession(session);
      expect(session.loadExtension).toHaveBeenCalledTimes(1);
      await mod.loadBrowserExtensionsIntoSession(null);
    } finally {
      warn.mockRestore();
    }
  });

  it('retira la extensión de las sesiones y responde not-found si no existe', async () => {
    const session = makeSession('ext-id');
    const { mod } = loadExtensions([session]);
    const dir = makeExtensionDir();
    await mod.addBrowserExtension(dir);
    const id = String(mod.listBrowserExtensions()[0].id);

    expect(await mod.removeBrowserExtension('no-existe')).toEqual({ ok: false, error: 'not-found' });
    const removed = await mod.removeBrowserExtension(id);
    expect(removed.ok).toBe(true);
    expect(removed.extensions).toEqual([]);
    expect(session.removeExtension).toHaveBeenCalledWith('ext-id');
    expect(mod.listBrowserExtensions()).toEqual([]);
  });

  it('si falla la lista de sesiones sigue respondiendo con el catálogo', async () => {
    const { mod } = loadExtensions([], { throwSessions: true });
    const dir = makeExtensionDir('Otra');
    const result = await mod.addBrowserExtension(dir);
    expect(result.ok).toBe(true);
    expect(result.extensions).toHaveLength(1);
    expect(mod.listBrowserExtensions()[0].name).toBe('Otra');
  });

  it('una sesión que cierra a mitad de la retirada no rompe el borrado', async () => {
    const session = makeSession('ext-id');
    session.removeExtension.mockImplementation(() => {
      throw new Error('sesión cerrada');
    });
    const { mod } = loadExtensions([session]);
    const dir = makeExtensionDir();
    await mod.addBrowserExtension(dir);
    const removed = await mod.removeBrowserExtension(dir);
    expect(removed.ok).toBe(true);
    expect(session.removeExtension).toHaveBeenCalled();
  });
});
