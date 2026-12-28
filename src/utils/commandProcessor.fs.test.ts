import { afterEach, describe, expect, it, vi } from 'vitest';
import { processCommand } from './commandProcessor';
import { makeCommandContext, makeTab, jsonResponse, routeFetch } from '../test/commandContext';
import { translateConsole } from '../i18n';

const es = (key: Parameters<typeof translateConsole>[1], vars?: Record<string, string | number>) =>
  translateConsole('es', key, vars);

const localList = (items: Array<Record<string, unknown>>) =>
  jsonResponse({
    root: '/workspace',
    currentDir: '',
    parentDir: null,
    items: items.map((item) => ({
      path: `/${item.name}`,
      size: 10,
      updatedAt: '2026-12-28T10:00:00.000Z',
      ...item,
    })),
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as any).showDirectoryPicker;
});

describe('comandos de sistema de archivos: ls, dir, cd, pwd, mkdir, touch, rm y mc', () => {
  it('ls y dir listan el sistema virtual con sus acciones interactivas', async () => {
    const { ctx } = makeCommandContext({
      currentPath: '/home/user',
      fileSystem: {
        '/home/user': [
          { name: 'docs', type: 'dir', updatedAt: '07-11-2026' },
          { name: 'app.py', type: 'file', size: 12, content: 'print(1)' },
          { name: 'run.sh', type: 'file', size: 5, content: 'echo' },
          { name: 'notas.txt', type: 'file', size: 7, content: 'hola' },
        ],
      },
    });

    const ls = await processCommand('ls', ctx);
    expect(ls.type).toBe('stdout');
    expect(ls.output).toContain('[DIR] docs/');
    expect(ls.output).toContain('notas.txt');
    expect(ls.interactiveFiles).toEqual([
      { name: 'docs', type: 'dir', action: 'cd docs' },
      { name: 'app.py', type: 'file', action: 'python app.py' },
      { name: 'run.sh', type: 'file', action: 'bash -c "cat run.sh"' },
      { name: 'notas.txt', type: 'file', action: 'cat notas.txt' },
    ]);

    const dir = await processCommand('dir', ctx);
    expect(dir.type).toBe('stdout');
    expect(dir.output).toContain('<DIR>');
    expect(dir.output).toContain(es('out.dosFiles', { n: 3 }));
    expect(dir.output).toContain(es('out.dosFolders', { n: 1 }));
  });

  it('ls en una carpeta vacía usa el aviso de directorio vacío', async () => {
    const { ctx } = makeCommandContext({ currentPath: '/home/user', fileSystem: {} });
    const ls = await processCommand('ls', ctx);
    expect(ls.output).toContain(es('out.emptyDir'));
    const dir = await processCommand('dir', ctx);
    expect(dir.output).toContain(es('out.emptyDir'));
  });

  it('ls y cd bajo /workspace leen el disco real por la API', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/local-fs/list': (url) =>
          url.includes('dir=src')
            ? localList([{ name: 'index.ts', isDirectory: false }])
            : localList([
                { name: 'src', isDirectory: true },
                { name: 'app.py', isDirectory: false },
              ]),
      })
    );
    const { ctx, state } = makeCommandContext({ currentPath: '/workspace', fileSystem: {} });

    const ls = await processCommand('ls', ctx);
    expect(ls.type).toBe('stdout');
    expect(ls.output).toContain('[DIR] src/');
    expect(state.fileSystem['/workspace']).toHaveLength(2);
    expect(state.currentPath).toBe('/workspace');

    const cd = await processCommand('cd src', ctx);
    expect(cd.type).toBe('system');
    expect(state.currentPath).toBe('/workspace/src');
    expect(cd.interactiveFiles?.[0]).toMatchObject({ name: 'index.ts', isLocal: true });
  });

  it('ls y cd informan de los errores del servidor', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/local-fs/list': () => jsonResponse({ message: 'carpeta prohibida' }, { status: 403 }),
      })
    );
    const { ctx } = makeCommandContext({ currentPath: '/workspace' });

    const ls = await processCommand('ls', ctx);
    expect(ls).toMatchObject({ type: 'stderr', output: 'ls: carpeta prohibida' });

    const cd = await processCommand('cd /workspace/otra', ctx);
    expect(cd.type).toBe('stderr');
    expect(cd.output).toBe(es('out.cdError', { message: 'carpeta prohibida' }));
  });

  it('cd cubre raíz, home, rutas existentes, subdirectorios y errores', async () => {
    const { ctx, state } = makeCommandContext({
      currentPath: '/home/user',
      fileSystem: {
        '/home/user': [
          { name: 'docs', type: 'dir' },
          { name: 'readme.txt', type: 'file', content: 'hola' },
        ],
        '/tmp': [],
      },
    });

    const home = await processCommand('cd', ctx);
    expect(home.output).toBe(es('out.cwd', { path: '/home/user' }));
    expect(state.currentPath).toBe('/home/user');

    const root = await processCommand('cd /', ctx);
    expect(root.output).toBe(es('out.cwd', { path: '/' }));
    expect(state.currentPath).toBe('/');

    const absolute = await processCommand('cd /tmp', ctx);
    expect(absolute.output).toBe(es('out.changedDir', { path: '/tmp' }));
    expect(state.currentPath).toBe('/tmp');

    await processCommand('cd /home/user', ctx);
    const nested = await processCommand('cd docs', ctx);
    expect(nested.output).toBe(es('out.changedDir', { path: '/home/user/docs' }));
    expect(state.currentPath).toBe('/home/user/docs');

    const parent = await processCommand('cd ..', ctx);
    expect(parent.output).toBe(es('out.cwd', { path: '/home/user' }));

    const missing = await processCommand('cd no-existe', ctx);
    expect(missing.type).toBe('stderr');
    expect(missing.output).toBe(es('out.cdMissing', { target: 'no-existe', path: '/home/user' }));
  });

  it('cd entra en una subcarpeta nativa leyendo su handle y avisa si falla', async () => {
    const childHandle = {
      kind: 'file',
      getFile: async () => ({
        size: 12,
        text: async () => 'contenido',
        lastModified: 0,
      }),
    };
    const dirHandle = {
      kind: 'directory',
      entries: async function* () {
        yield ['.oculto', { kind: 'file' }];
        yield ['leeme.txt', childHandle];
      },
    };
    const { ctx, state } = makeCommandContext({
      currentPath: '/local/docs',
      fileSystem: {
        '/local/docs': [{ name: 'sub', type: 'dir', handle: dirHandle }],
      },
    });

    const entered = await processCommand('cd sub', ctx);
    expect(entered.type).toBe('system');
    expect(state.currentPath).toBe('/local/docs/sub');
    expect(state.fileSystem['/local/docs/sub']).toEqual([
      expect.objectContaining({ name: 'leeme.txt', type: 'file', content: 'contenido' }),
    ]);
    expect(entered.output).toBe(es('out.cwdLocalFolder', { path: '/local/docs/sub', n: 1 }));

    const broken = makeCommandContext({
      currentPath: '/local/docs',
      fileSystem: {
        '/local/docs': [
          {
            name: 'roto',
            type: 'dir',
            handle: {
              kind: 'directory',
              entries: () => ({
                [Symbol.asyncIterator]: () => ({
                  next: async () => {
                    throw new Error('permiso denegado');
                  },
                }),
              }),
            },
          },
        ],
      },
    });
    const err = await processCommand('cd roto', broken.ctx);
    expect(err).toMatchObject({
      type: 'stderr',
      output: es('out.cdError', { message: 'permiso denegado' }),
    });
  });

  it('pwd, mkdir, touch y rm mantienen el sistema virtual', async () => {
    const { ctx, state } = makeCommandContext({ currentPath: '/home/user' });
    await expect(processCommand('pwd', ctx)).resolves.toMatchObject({
      type: 'stdout',
      output: '/home/user',
    });

    await expect(processCommand('mkdir', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: 'Uso: mkdir <nombre_directorio>',
    });
    await processCommand('mkdir proyectos', ctx);
    expect(state.fileSystem['/home/user/proyectos']).toEqual([]);
    expect(state.fileSystem['/home/user']).toEqual([
      expect.objectContaining({ name: 'proyectos', type: 'dir' }),
    ]);

    await expect(processCommand('touch', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: 'Uso: touch <nombre_archivo>',
    });
    await processCommand('touch notas.txt', ctx);
    const before = state.fileSystem['/home/user'];
    await processCommand('touch notas.txt', ctx);
    expect(state.fileSystem['/home/user']).toHaveLength(before.length);
    expect(state.fileSystem['/home/user'].at(-1)).toMatchObject({
      name: 'notas.txt',
      type: 'file',
      content: '',
    });

    await expect(processCommand('rm', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: 'Uso: rm <nombre_archivo_o_directorio>',
    });
    await processCommand('rm notas.txt', ctx);
    expect(state.fileSystem['/home/user'].some((f: any) => f.name === 'notas.txt')).toBe(false);
  });

  it('mc abre el explorador de archivos', async () => {
    const { ctx, calls } = makeCommandContext();
    const log = await processCommand('mc', ctx);
    expect(calls.openFileExplorer).toHaveBeenCalledTimes(1);
    expect(log.type).toBe('system');
    expect(log.output).toBe(es('out.fileExplorer'));
  });

  it('cat lee archivos virtuales, del workspace y explica los errores', async () => {
    const virtual = makeCommandContext({
      currentPath: '/home/user',
      fileSystem: {
        '/home/user': [
          { name: 'app.py', type: 'file', content: 'print(1)' },
          { name: 'vacio.txt', type: 'file', content: '' },
          { name: 'sin-contenido.txt', type: 'file' },
        ],
      },
    });
    await expect(processCommand('cat', virtual.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.catUsage'),
    });
    const app = await processCommand('cat app.py', virtual.ctx);
    expect(app).toMatchObject({ type: 'stdout', output: 'print(1)' });
    expect(app.interactiveFiles?.[0]).toMatchObject({ name: 'app.py', action: 'python app.py' });

    const empty = await processCommand('cat vacio.txt', virtual.ctx);
    expect(empty.output).toBe(es('out.emptyFile'));
    const noContent = await processCommand('cat sin-contenido.txt', virtual.ctx);
    expect(noContent.output).toBe(es('out.emptyFile'));
    await expect(processCommand('type app.py', virtual.ctx)).resolves.toMatchObject({
      type: 'stdout',
      output: 'print(1)',
    });
    await expect(processCommand('cat nada.txt', virtual.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.catMissing', { file: 'nada.txt', path: '/home/user' }),
    });

    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/local-fs/read': (url) => {
          if (url.includes('roto.txt')) {
            return jsonResponse({ message: 'no se pudo abrir' }, { status: 404 });
          }
          return jsonResponse({
            path: 'app.py',
            content: 'print(2)',
            size: 8,
            updatedAt: '2026-12-28T10:00:00.000Z',
          });
        },
      })
    );
    const workspace = makeCommandContext({ currentPath: '/workspace', fileSystem: {} });
    const ws = await processCommand('cat app.py', workspace.ctx);
    expect(ws.type).toBe('stdout');
    expect(ws.output).toContain('=== ARCHIVO LOCAL [app.py] (8 bytes) ===');
    expect(ws.output).toContain('print(2)');
    expect(ws.interactiveFiles?.[0]).toMatchObject({ action: 'python app.py' });

    const broken = await processCommand('cat roto.txt', workspace.ctx);
    expect(broken).toMatchObject({
      type: 'stderr',
      output: 'cat: roto.txt: no se pudo abrir',
    });
  });
});

describe('comandos fs / localfs / disk', () => {
  it('fs workspace monta la lista del servidor y arma las acciones', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/local-fs/list': () =>
          localList([
            { name: 'src', isDirectory: true },
            { name: 'app.py', isDirectory: false },
            { name: 'leeme.txt', isDirectory: false },
          ]),
      })
    );
    const { ctx, state } = makeCommandContext();

    const log = await processCommand('fs workspace', ctx);

    expect(log.type).toBe('system');
    expect(log.output).toBe(es('out.workspaceMounted', { n: 3 }));
    expect(state.currentPath).toBe('/workspace');
    expect(log.interactiveFiles).toEqual([
      { name: 'src', type: 'dir', isLocal: true, action: 'cd src' },
      { name: 'app.py', type: 'file', isLocal: true, action: 'python app.py' },
      { name: 'leeme.txt', type: 'file', isLocal: true, action: 'cat leeme.txt' },
    ]);
  });

  it('fs workspace informa del error de montaje', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/local-fs/list': () => jsonResponse({ message: 'sin acceso' }, { status: 403 }),
      })
    );
    const { ctx } = makeCommandContext();
    const log = await processCommand('localfs server', ctx);
    expect(log.type).toBe('stderr');
    expect(log.output).toBe(es('out.mountError', { message: 'sin acceso' }));
  });

  it('fs mount abre el selector nativo, guarda la carpeta y registra el montaje', async () => {
    const fileHandle = {
      kind: 'file',
      getFile: async () => ({ size: 4, text: async () => 'hola', lastModified: 0 }),
    };
    (window as any).showDirectoryPicker = vi.fn(async () => ({
      name: 'documentos',
      entries: async function* () {
        yield ['notas.txt', fileHandle];
      },
    }));
    const { ctx, state, calls } = makeCommandContext();

    const log = await processCommand('fs mount', ctx);

    expect(log.type).toBe('system');
    expect(log.output).toBe(
      es('out.fsMount', { name: 'documentos', path: '/local/documentos', count: 1 })
    );
    expect(state.currentPath).toBe('/local/documentos');
    expect(state.fileSystem['/local']).toEqual([
      expect.objectContaining({ name: 'documentos', type: 'dir' }),
    ]);
    expect(state.fileSystem['/local/documentos']).toEqual([
      expect.objectContaining({ name: 'notas.txt', type: 'file', content: 'hola' }),
    ]);
    expect(calls.onNativeMountSaved).toHaveBeenCalledWith('documentos', '/local/documentos');
    expect(log.interactiveFiles?.[0]).toMatchObject({
      name: 'notas.txt',
      isLocal: true,
      action: 'cat notas.txt',
    });
  });

  it('fs mount informa si el selector no está disponible', async () => {
    const { ctx } = makeCommandContext();
    const log = await processCommand('disk mount', ctx);
    expect(log.type).toBe('stderr');
    expect(log.output).toContain('fs mount:');
    expect(log.output).toContain('File System Access');
  });

  it('fs cat lee del workspace, quita el prefijo y valida el uso', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/local-fs/read': () =>
          jsonResponse({ path: 'app.py', content: 'print(3)', size: 16, updatedAt: '' }),
      })
    );
    const { ctx } = makeCommandContext();

    await expect(processCommand('fs cat', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: 'Uso: fs cat <ruta_archivo>',
    });

    const log = await processCommand('fs cat /workspace/app.py', ctx);
    expect(log.type).toBe('stdout');
    expect(log.output).toContain('=== ARCHIVO LOCAL: app.py (16 bytes) ===');
    expect(log.output).toContain('print(3)');
    expect(log.interactiveFiles?.[0]).toMatchObject({
      name: 'app.py',
      action: 'python app.py',
    });
  });

  it('fs cat y fs write informan de los errores del servidor', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/local-fs/read': () => jsonResponse({ message: 'no existe' }, { status: 404 }),
        '/api/local-fs/write': () => jsonResponse({ message: 'solo lectura' }, { status: 403 }),
      })
    );
    const { ctx } = makeCommandContext();

    const read = await processCommand('fs read roto.txt', ctx);
    expect(read).toMatchObject({ type: 'stderr', output: 'fs cat: no existe' });

    const write = await processCommand('fs write notas.txt hola mundo', ctx);
    expect(write).toMatchObject({ type: 'stderr', output: 'fs write: solo lectura' });
  });

  it('fs write valida el uso y guarda el contenido en el workspace', async () => {
    const writes: any[] = [];
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/local-fs/write': (_url, init) => {
          writes.push(JSON.parse(String(init.body)));
          return jsonResponse({ ok: true });
        },
      })
    );
    const { ctx } = makeCommandContext();

    await expect(processCommand('fs write', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.fsWriteUsage'),
    });

    const log = await processCommand('fs write /workspace/notas.txt hola mundo', ctx);
    expect(log.type).toBe('system');
    expect(log.output).toBe(es('out.fileSaved', { path: 'notas.txt' }));
    expect(writes).toEqual([{ file: 'notas.txt', content: 'hola mundo' }]);
  });

  it('fs sin subcomando muestra el estado y disk cat conserva la ruta', async () => {
    const { ctx } = makeCommandContext({ currentPath: '/home/user' });
    const status = await processCommand('fs', ctx);
    expect(status.type).toBe('stdout');
    expect(status.output).toContain('/home/user');
    await expect(processCommand('fs desconocido', ctx)).resolves.toMatchObject({ type: 'stdout' });
  });
});
