import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLastNativeMount,
  loadLastNativeMount,
  queryNativeMountPermission,
  requestNativeMountPermission,
  saveLastNativeMount,
} from './lastMountStorage';

interface FakeDbBehavior {
  blocked?: boolean;
  openError?: Error;
  record?: any;
  putError?: Error;
  putAbortWithoutError?: boolean;
  getError?: Error;
  deleteError?: Error;
  deleteAbortWithoutError?: boolean;
}

/**
 * IndexedDB mínima en memoria: suficiente para ejercitar la apertura, el upgrade,
 * las transacciones y los errores del módulo sin dependencias externas.
 */
function installFakeIndexedDb(behavior: FakeDbBehavior = {}) {
  const data = new Map<string, any>();
  if (behavior.record !== undefined) data.set('last', behavior.record);

  const open = vi.fn((_name: string, _version: number) => {
    const request: any = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
    };
    queueMicrotask(() => {
      if (behavior.blocked) {
        request.onblocked?.();
        return;
      }
      if (behavior.openError) {
        request.error = behavior.openError;
        request.onerror?.();
        return;
      }
      const stores = new Set<string>();
      request.result = {
        objectStoreNames: { contains: (name: string) => stores.has(name) },
        createObjectStore: (name: string) => stores.add(name),
        close: vi.fn(),
        transaction: () => {
          const tx: any = { oncomplete: null, onerror: null, onabort: null, error: null };
          tx.objectStore = () => ({
            put: (value: any, key: string) => {
              queueMicrotask(() => {
                if (behavior.putError) {
                  tx.error = behavior.putError;
                  tx.onerror?.();
                } else if (behavior.putAbortWithoutError) {
                  tx.error = null;
                  tx.onabort?.();
                } else {
                  data.set(key, value);
                  tx.oncomplete?.();
                }
              });
            },
            get: (key: string) => {
              const getRequest: any = { result: undefined, error: null, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                if (behavior.getError) {
                  getRequest.error = behavior.getError;
                  getRequest.onerror?.();
                } else {
                  getRequest.result = data.get(key);
                  getRequest.onsuccess?.();
                }
              });
              return getRequest;
            },
            delete: (key: string) => {
              queueMicrotask(() => {
                if (behavior.deleteError) {
                  tx.error = behavior.deleteError;
                  tx.onerror?.();
                } else if (behavior.deleteAbortWithoutError) {
                  tx.error = null;
                  tx.onabort?.();
                } else {
                  data.delete(key);
                  tx.oncomplete?.();
                }
              });
            },
          });
          return tx;
        },
      };
      request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  });

  vi.stubGlobal('indexedDB', { open });
  return { open, data };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('last native mount permissions', () => {
  it('queries read/write access on the remembered handle', async () => {
    const handle = { queryPermission: vi.fn().mockResolvedValue('granted') };

    await expect(queryNativeMountPermission(handle)).resolves.toBe('granted');
    expect(handle.queryPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
  });

  it('treats a failed permission query as pending', async () => {
    const handle = {
      queryPermission: vi.fn().mockRejectedValue(new Error('blocked')),
    };

    await expect(queryNativeMountPermission(handle)).resolves.toBe('prompt');
  });

  it('requests read/write access from a user gesture', async () => {
    const handle = { requestPermission: vi.fn().mockResolvedValue('granted') };

    await expect(requestNativeMountPermission(handle)).resolves.toBe('granted');
    expect(handle.requestPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
  });

  it('assumes granted when the browser exposes no permission API', async () => {
    await expect(queryNativeMountPermission({})).resolves.toBe('granted');
  });

  it('normaliza permisos desconocidos y cubre negado, prompt y error', async () => {
    await expect(queryNativeMountPermission(null)).resolves.toBe('denied');
    await expect(requestNativeMountPermission(null)).resolves.toBe('denied');
    await expect(
      queryNativeMountPermission({ queryPermission: vi.fn().mockResolvedValue('unknown') })
    ).resolves.toBe('prompt');
    await expect(
      queryNativeMountPermission({ queryPermission: vi.fn().mockResolvedValue('prompt') })
    ).resolves.toBe('prompt');
    await expect(
      queryNativeMountPermission({ queryPermission: vi.fn().mockResolvedValue('denied') })
    ).resolves.toBe('denied');
    await expect(
      requestNativeMountPermission({ requestPermission: vi.fn().mockResolvedValue('denied') })
    ).resolves.toBe('denied');
    await expect(
      requestNativeMountPermission({
        requestPermission: vi.fn().mockRejectedValue(new Error('sin gesto')),
      })
    ).resolves.toBe('denied');
  });

  it('pide permiso con el método de consulta si no existe requestPermission', async () => {
    const handle = { queryPermission: vi.fn().mockResolvedValue('granted') };

    await expect(requestNativeMountPermission(handle)).resolves.toBe('granted');
    expect(handle.queryPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
  });
});

describe('last native mount persistence', () => {
  it('no hace nada sin IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(
      saveLastNativeMount({ handle: {}, name: 'x', mountPath: '/local/x' })
    ).resolves.toBeUndefined();
    await expect(loadLastNativeMount()).resolves.toBeNull();
    await expect(clearLastNativeMount()).resolves.toBeUndefined();
  });

  it('guarda, carga y olvida una carpeta con su handle', async () => {
    const { data } = installFakeIndexedDb();
    const handle = { kind: 'directory', name: 'proyecto' };

    await saveLastNativeMount({ handle, name: 'proyecto', mountPath: '/local/proyecto' });

    expect(data.get('last')).toMatchObject({
      handle,
      name: 'proyecto',
      mountPath: '/local/proyecto',
    });
    expect(typeof data.get('last').mountedAt).toBe('string');

    await expect(loadLastNativeMount()).resolves.toMatchObject({
      handle,
      name: 'proyecto',
      mountPath: '/local/proyecto',
    });

    await clearLastNativeMount();
    await expect(loadLastNativeMount()).resolves.toBeNull();
  });

  it('respeta mountedAt si se guarda y lo rellena si falta al leer', async () => {
    const { data } = installFakeIndexedDb();
    await saveLastNativeMount({
      handle: { kind: 'directory' },
      name: 'docs',
      mountPath: '/local/docs',
      mountedAt: '2026-01-02T03:04:05.000Z',
    });
    expect(data.get('last').mountedAt).toBe('2026-01-02T03:04:05.000Z');

    installFakeIndexedDb({
      record: { handle: { kind: 'directory' }, name: 'docs', mountPath: '/local/docs' },
    });
    const loaded = await loadLastNativeMount();
    expect(loaded?.name).toBe('docs');
    expect(Number.isNaN(Date.parse(loaded!.mountedAt))).toBe(false);
  });

  it('rechaza registros corruptos o incompletos', async () => {
    const invalid = [
      undefined,
      {},
      { handle: {}, name: 'x', mountPath: '/local/x' },
      { handle: { kind: 'file' }, name: 'x', mountPath: '/local/x' },
      { handle: { kind: 'directory' }, name: 5, mountPath: '/local/x' },
      { handle: { kind: 'directory' }, name: 'x', mountPath: 9 },
    ];
    for (const record of invalid) {
      installFakeIndexedDb({ record });
      await expect(loadLastNativeMount()).resolves.toBeNull();
    }
  });

  it('rechaza al guardar si el almacenamiento está bloqueado', async () => {
    installFakeIndexedDb({ blocked: true });
    await expect(
      saveLastNativeMount({ handle: {}, name: 'x', mountPath: '/local/x' })
    ).rejects.toThrow('El almacenamiento de carpetas locales está bloqueado por otra pestaña.');
  });

  it('usa el mensaje por defecto si la apertura falla sin error del navegador', async () => {
    const { open } = installFakeIndexedDb();
    open.mockImplementation(() => {
      const request: any = { onerror: null, onsuccess: null, onupgradeneeded: null, onblocked: null };
      queueMicrotask(() => {
        request.error = null;
        request.onerror?.();
      });
      return request;
    });

    await expect(
      saveLastNativeMount({ handle: {}, name: 'x', mountPath: '/local/x' })
    ).rejects.toThrow('No se pudo abrir el almacenamiento de carpetas locales.');
    await expect(clearLastNativeMount()).rejects.toThrow(
      'No se pudo abrir el almacenamiento de carpetas locales.'
    );
    await expect(loadLastNativeMount()).resolves.toBeNull();
  });

  it('propaga el error de escritura y usa el mensaje por defecto si aborta sin error', async () => {
    installFakeIndexedDb({ putError: new Error('disco lleno') });
    await expect(
      saveLastNativeMount({ handle: {}, name: 'x', mountPath: '/local/x' })
    ).rejects.toThrow('disco lleno');

    installFakeIndexedDb({ putAbortWithoutError: true });
    await expect(
      saveLastNativeMount({ handle: {}, name: 'x', mountPath: '/local/x' })
    ).rejects.toThrow('No se pudo recordar la carpeta local.');
  });

  it('propaga el error de borrado y usa el mensaje por defecto si aborta sin error', async () => {
    installFakeIndexedDb({ deleteError: new Error('sin permiso') });
    await expect(clearLastNativeMount()).rejects.toThrow('sin permiso');

    installFakeIndexedDb({ deleteAbortWithoutError: true });
    await expect(clearLastNativeMount()).rejects.toThrow('No se pudo olvidar la carpeta local.');
  });

  it('devuelve null si la lectura de la carpeta falla', async () => {
    installFakeIndexedDb({ getError: new Error('lectura rota') });
    await expect(loadLastNativeMount()).resolves.toBeNull();
  });
});
