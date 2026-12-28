import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from './apiClient';
import { saveLastNativeMount } from './lastMountStorage';
import {
  fetchWorkspaceFiles,
  mountNativeLocalDirectory,
  readNativeDirectory,
  readWorkspaceFile,
  toVirtualFiles,
  writeWorkspaceFile,
} from './localFileSystem';

vi.mock('./apiClient', () => ({ apiFetch: vi.fn() }));
vi.mock('./lastMountStorage', () => ({ saveLastNativeMount: vi.fn() }));

const apiFetchMock = vi.mocked(apiFetch);
const saveLastNativeMountMock = vi.mocked(saveLastNativeMount);

/** Directorio falso con la forma de FileSystemDirectoryHandle para `entries()`. */
function fakeDirectory(entries: Array<[string, any]>) {
  return {
    name: 'proyecto',
    entries: async function* () {
      for (const entry of entries) yield entry;
    },
  };
}

describe('localFileSystem', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
    saveLastNativeMountMock.mockReset();
  });

  it('lee un directorio nativo y descarta ocultos y node_modules', async () => {
    const file = { size: 11, lastModified: Date.UTC(2026, 0, 2), text: async () => 'hola mundo' };
    const dirHandle = fakeDirectory([
      ['.git', { kind: 'directory' }],
      ['node_modules', { kind: 'directory' }],
      ['src', { kind: 'directory' }],
      ['nota.txt', { kind: 'file', getFile: async () => file }],
      ['roto.txt', { kind: 'file', getFile: async () => ({ ...file, size: 5, text: async () => { throw new Error('sin texto'); } }) }],
    ]);

    const result = await readNativeDirectory(dirHandle);

    expect(result.map((entry) => entry.name)).toEqual(['src', 'nota.txt', 'roto.txt']);
    expect(result[0]).toMatchObject({ type: 'dir', path: '/src', handle: { kind: 'directory' } });
    expect(result[1]).toMatchObject({ type: 'file', path: '/nota.txt', size: 11, content: 'hola mundo' });
    expect(result[2].content).toBeUndefined();
  });

  it('no lee como texto los archivos de 500 KB o más', async () => {
    const text = vi.fn(async () => 'no debería llamarse');
    const dirHandle = fakeDirectory([
      ['grande.bin', { kind: 'file', getFile: async () => ({ size: 500 * 1024, lastModified: Date.UTC(2026, 0, 1), text }) }],
    ]);

    const [entry] = await readNativeDirectory(dirHandle);

    expect(entry.content).toBeUndefined();
    expect(text).not.toHaveBeenCalled();
  });

  it('mountNativeLocalDirectory avisa si el navegador no tiene showDirectoryPicker', async () => {
    const original = (window as any).showDirectoryPicker;
    delete (window as any).showDirectoryPicker;
    try {
      await expect(mountNativeLocalDirectory()).rejects.toThrow(/File System Access/);
    } finally {
      if (original) (window as any).showDirectoryPicker = original;
    }
  });

  it('mountNativeLocalDirectory monta la carpeta y recuerda el último montaje', async () => {
    const dirHandle = fakeDirectory([['a.txt', { kind: 'file', getFile: async () => ({ size: 1, lastModified: Date.UTC(2026, 0, 1), text: async () => 'x' }) }]]);
    (window as any).showDirectoryPicker = vi.fn(async () => dirHandle);
    try {
      const mounted = await mountNativeLocalDirectory();

      expect(mounted.name).toBe('proyecto');
      expect(mounted.handle).toBe(dirHandle);
      expect(mounted.files).toHaveLength(1);
      expect(saveLastNativeMountMock).toHaveBeenCalledWith({
        handle: dirHandle,
        name: 'proyecto',
        mountPath: '/local/proyecto',
      });
    } finally {
      delete (window as any).showDirectoryPicker;
    }
  });

  it('mountNativeLocalDirectory traduce la cancelación del usuario', async () => {
    const abort = Object.assign(new Error('cancelado'), { name: 'AbortError' });
    (window as any).showDirectoryPicker = vi.fn(async () => { throw abort; });
    try {
      await expect(mountNativeLocalDirectory()).rejects.toThrow(/cancelada/);
    } finally {
      delete (window as any).showDirectoryPicker;
    }
  });

  it('mountNativeLocalDirectory sigue si no se puede guardar el último montaje', async () => {
    const dirHandle = fakeDirectory([]);
    (window as any).showDirectoryPicker = vi.fn(async () => dirHandle);
    saveLastNativeMountMock.mockRejectedValueOnce(new Error('IndexedDB bloqueado'));
    try {
      await expect(mountNativeLocalDirectory()).resolves.toMatchObject({ name: 'proyecto' });
    } finally {
      delete (window as any).showDirectoryPicker;
    }
  });

  it('fetchWorkspaceFiles mapea la respuesta del backend', async () => {
    const updatedAt = '2026-01-02T00:00:00Z';
    apiFetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        root: '/tmp/ws',
        currentDir: '/tmp/ws',
        parentDir: null,
        items: [
          { name: 'src', isDirectory: true, path: '/tmp/ws/src', size: 0, updatedAt },
          { name: 'index.ts', isDirectory: false, path: '/tmp/ws/index.ts', size: 12, updatedAt },
        ],
      }),
    } as unknown as Response);

    const result = await fetchWorkspaceFiles('src/../');

    expect(apiFetchMock).toHaveBeenCalledWith('/api/local-fs/list?dir=src%2F..%2F');
    expect(result.root).toBe('/tmp/ws');
    expect(result.parentDir).toBeNull();
    expect(result.items[0]).toMatchObject({ name: 'src', type: 'dir', path: '/tmp/ws/src' });
    expect(result.items[1]).toMatchObject({ name: 'index.ts', type: 'file', size: 12 });
  });

  it('fetchWorkspaceFiles propaga el mensaje del servidor o uno por defecto', async () => {
    apiFetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ message: 'Sin permiso' }),
    } as unknown as Response);
    await expect(fetchWorkspaceFiles()).rejects.toThrow('Sin permiso');

    apiFetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => { throw new Error('sin JSON'); },
    } as unknown as Response);
    await expect(fetchWorkspaceFiles()).rejects.toThrow(/sistema de archivos/);
  });

  it('readWorkspaceFile devuelve el contenido y falla con el mensaje del servidor', async () => {
    apiFetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ path: 'a.txt', content: 'hola', size: 4, updatedAt: '2026-01-01' }),
    } as unknown as Response);

    await expect(readWorkspaceFile('a.txt')).resolves.toMatchObject({ content: 'hola' });
    expect(apiFetchMock).toHaveBeenCalledWith('/api/local-fs/read?file=a.txt');

    apiFetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ message: 'No existe' }),
    } as unknown as Response);
    await expect(readWorkspaceFile('b.txt')).rejects.toThrow('No existe');
  });

  it('writeWorkspaceFile envía el contenido como JSON y propaga errores', async () => {
    apiFetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) } as unknown as Response);

    await expect(writeWorkspaceFile('a.txt', 'hola')).resolves.toBe(true);
    const [url, init] = apiFetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/local-fs/write');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ file: 'a.txt', content: 'hola' });

    apiFetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ message: 'Disco lleno' }),
    } as unknown as Response);
    await expect(writeWorkspaceFile('a.txt', 'x')).rejects.toThrow('Disco lleno');

    apiFetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => { throw new Error('sin JSON'); },
    } as unknown as Response);
    await expect(writeWorkspaceFile('a.txt', 'x')).rejects.toThrow(/Error al guardar a\.txt/);
  });

  it('toVirtualFiles conserva tamaño, contenido y handle', () => {
    const handle = { kind: 'file' };
    const files = toVirtualFiles([
      { name: 'a.txt', type: 'file', path: '/a.txt', size: 4, content: 'hola', handle, updatedAt: '01/01/2026' },
      { name: 'src', type: 'dir', path: '/src' },
    ]);

    expect(files[0]).toMatchObject({ name: 'a.txt', type: 'file', size: 4, content: 'hola', handle, updatedAt: '01/01/2026' });
    expect(files[1].name).toBe('src');
    expect(files[1].updatedAt).toBeTruthy();
  });
});
