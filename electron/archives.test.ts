import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const childProcess = require('node:child_process') as {
  spawn: typeof import('node:child_process').spawn;
};
const originalSpawn = childProcess.spawn;
const {
  ARCHIVE_EXTRACT_TIMEOUT_MS,
  ARCHIVE_LIST_TIMEOUT_MS,
  MAX_ARCHIVE_ENTRIES,
  MAX_ARCHIVE_LIST_BYTES,
  archiveCompressCommand,
  archiveExtractCommand,
  archiveListCommand,
  compressArchiveWithSystemTool,
  createArchiveRequest,
  extractArchiveRequest,
  extractArchiveWithSystemTool,
  isSupportedArchive,
  isUnsafeArchiveEntry,
  listArchiveEntries,
} = require('./archives.cjs') as {
  ARCHIVE_EXTRACT_TIMEOUT_MS: number;
  ARCHIVE_LIST_TIMEOUT_MS: number;
  MAX_ARCHIVE_ENTRIES: number;
  MAX_ARCHIVE_LIST_BYTES: number;
  archiveCompressCommand: (source: string, destination: string) => {
    command: string;
    args: string[];
    cwd?: string;
  };
  archiveExtractCommand: (archive: string, destination: string) => { command: string; args: string[] };
  archiveListCommand: (archive: string) => { command: string; args: string[] };
  createArchiveRequest: (
    owner: unknown,
    request: Record<string, unknown>,
    dialog: FakeDialog
  ) => Promise<Record<string, unknown>>;
  extractArchiveRequest: (
    owner: unknown,
    request: Record<string, unknown>,
    dialog: FakeDialog
  ) => Promise<Record<string, unknown>>;
  extractArchiveWithSystemTool: (
    archive: string,
    destination: string
  ) => Promise<{ ok: boolean; error?: string; output?: string }>;
  compressArchiveWithSystemTool: (
    source: string,
    destination: string
  ) => Promise<{ ok: boolean; error?: string; output?: string }>;
  isSupportedArchive: (file: string) => boolean;
  isUnsafeArchiveEntry: (entry: string) => boolean;
  listArchiveEntries: (archive: string) => Promise<{ ok: boolean; error?: string; entries?: string[] }>;
};

type FakeDialog = {
  showOpenDialog: ReturnType<typeof vi.fn>;
  showSaveDialog: ReturnType<typeof vi.fn>;
};

type FakeChild = EventEmitter & {
  stdout?: EventEmitter;
  stderr?: EventEmitter;
  kill: ReturnType<typeof vi.fn>;
};

const fakeChild = (options: { stdout?: boolean; stderr?: boolean; killThrows?: boolean } = {}): FakeChild => {
  const child = new EventEmitter() as FakeChild;
  if (options.stdout !== false) child.stdout = new EventEmitter();
  if (options.stderr !== false) child.stderr = new EventEmitter();
  child.kill = vi.fn(() => {
    if (options.killThrows) throw new Error('kill falló');
  });
  return child;
};

const useSpawn = (child: FakeChild) => {
  const spawn = vi.fn(() => child);
  childProcess.spawn = spawn as unknown as typeof import('node:child_process').spawn;
  return spawn;
};

const dirs: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terminus-archives-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  childProcess.spawn = originalSpawn;
  vi.restoreAllMocks();
  vi.useRealTimers();
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe('archivos comprimidos', () => {
  it('reconoce solo las extensiones admitidas', () => {
    for (const name of ['a.zip', 'a.tar', 'a.tar.gz', 'a.TGZ', 'a.tar.bz2', 'a.tbz2', 'a.tar.xz', 'a.txz']) {
      expect(isSupportedArchive(name)).toBe(true);
    }
    for (const name of ['a.rar', 'a.7z', 'a.gz', 'a.txt', '']) {
      expect(isSupportedArchive(name)).toBe(false);
    }
  });

  it('rechaza rutas absolutas y componentes ..', () => {
    expect(isUnsafeArchiveEntry('carpeta/archivo.txt')).toBe(false);
    expect(isUnsafeArchiveEntry('./carpeta/archivo.txt')).toBe(false);
    expect(isUnsafeArchiveEntry('.')).toBe(false);
    expect(isUnsafeArchiveEntry('../fuera.txt')).toBe(true);
    expect(isUnsafeArchiveEntry('a/../../b')).toBe(true);
    expect(isUnsafeArchiveEntry('a\\..\\b')).toBe(true);
    expect(isUnsafeArchiveEntry('/absoluta')).toBe(true);
    expect(isUnsafeArchiveEntry('C:/Windows/win.ini')).toBe(true);
    expect(isUnsafeArchiveEntry('con\u0000nulo')).toBe(true);
    expect(isUnsafeArchiveEntry('')).toBe(false);
    expect(isUnsafeArchiveEntry(undefined as unknown as string)).toBe(false);
  });

  it('arma los comandos de Unix y usa los respaldos de tar.exe', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    const originalRoot = process.env.SystemRoot;
    const existsSpy = vi.spyOn(fs, 'existsSync').mockReturnValue(false);
    try {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      expect(archiveListCommand('/tmp/a.zip')).toEqual({ command: 'unzip', args: ['-Z1', '/tmp/a.zip'] });
      expect(archiveListCommand('/tmp/a.tar')).toEqual({ command: 'tar', args: ['-tf', '/tmp/a.tar'] });
      expect(archiveExtractCommand('/tmp/a.zip', '/destino')).toEqual({
        command: 'unzip',
        args: ['-o', '/tmp/a.zip', '-d', '/destino'],
      });
      expect(archiveExtractCommand('/tmp/a.tar', '/destino')).toEqual({
        command: 'tar',
        args: ['-xf', '/tmp/a.tar', '-C', '/destino'],
      });
      const base = tempDir();
      const source = path.join(base, 'carpeta');
      const zipOut = path.join(base, 'salida.zip');
      const tarOut = path.join(base, 'salida.tar');
      expect(archiveCompressCommand(source, zipOut)).toEqual({
        command: 'zip',
        args: ['-r', zipOut, 'carpeta'],
        cwd: base,
      });
      expect(archiveCompressCommand(source, tarOut)).toEqual({
        command: 'tar',
        args: ['-cf', tarOut, '-C', base, 'carpeta'],
      });

      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      delete process.env.SystemRoot;
      expect(archiveListCommand('/tmp/a.zip')).toEqual({ command: 'tar.exe', args: ['-tf', '/tmp/a.zip'] });
    } finally {
      existsSpy.mockRestore();
      if (originalRoot === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = originalRoot;
      if (descriptor) Object.defineProperty(process, 'platform', descriptor);
    }
  });

  it('arma el comando de listado según plataforma y extensión', () => {
    const zip = archiveListCommand('/tmp/a.zip');
    const tar = archiveListCommand('/tmp/a.tar.gz');
    if (process.platform === 'win32') {
      expect(path.basename(zip.command).toLowerCase()).toBe('tar.exe');
      expect(zip.args).toEqual(['-tf', '/tmp/a.zip']);
      expect(tar.args).toEqual(['-tf', '/tmp/a.tar.gz']);
    } else {
      expect(zip).toEqual({ command: 'unzip', args: ['-Z1', '/tmp/a.zip'] });
      expect(tar).toEqual({ command: 'tar', args: ['-tf', '/tmp/a.tar.gz'] });
    }
  });

  it('arma los comandos de extracción y compresión con los mismos argumentos', () => {
    const extractZip = archiveExtractCommand('/tmp/a.zip', '/destino');
    const extractTar = archiveExtractCommand('/tmp/a.tar', '/destino');
    if (process.platform === 'win32') {
      expect(extractZip.args).toEqual(['-xf', '/tmp/a.zip', '-C', '/destino']);
      expect(extractTar.args).toEqual(['-xf', '/tmp/a.tar', '-C', '/destino']);
    } else {
      expect(extractZip).toEqual({ command: 'unzip', args: ['-o', '/tmp/a.zip', '-d', '/destino'] });
      expect(extractTar).toEqual({ command: 'tar', args: ['-xf', '/tmp/a.tar', '-C', '/destino'] });
    }

    const source = path.join(tempDir(), 'carpeta');
    const zipOut = path.join(path.dirname(source), 'salida.zip');
    const tarOut = path.join(path.dirname(source), 'salida.tar');
    const zipSpec = archiveCompressCommand(source, zipOut);
    const tarSpec = archiveCompressCommand(source, tarOut);
    if (process.platform === 'win32') {
      expect(zipSpec.args).toEqual(['-a', '-cf', zipOut, '-C', path.dirname(source), 'carpeta']);
      expect(tarSpec.args).toEqual(['-cf', tarOut, '-C', path.dirname(source), 'carpeta']);
    } else {
      expect(zipSpec).toEqual({
        command: 'zip',
        args: ['-r', zipOut, 'carpeta'],
        cwd: path.dirname(source),
      });
      expect(tarSpec.args).toEqual(['-cf', tarOut, '-C', path.dirname(source), 'carpeta']);
    }
  });

  it('devuelve cancelado si el diálogo de extracción no elige archivo', async () => {
    const dialog: FakeDialog = {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
      showSaveDialog: vi.fn(),
    };
    await expect(extractArchiveRequest(null, {}, dialog)).resolves.toEqual({ ok: false, canceled: true });
    expect(dialog.showOpenDialog).toHaveBeenCalledTimes(1);
  });

  it('rechaza una extracción con extensión no admitida o archivo inexistente', async () => {
    const dialog: FakeDialog = { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() };
    const dir = tempDir();
    const rar = path.join(dir, 'a.rar');
    fs.writeFileSync(rar, 'x');

    await expect(extractArchiveRequest(null, { archivePath: rar, destination: dir }, dialog)).resolves.toEqual({
      ok: false,
      error: 'Solo se admiten archivos .zip, .tar, .tar.gz, .tgz, .tar.bz2 o .tar.xz.',
    });
    await expect(
      extractArchiveRequest(null, { archivePath: path.join(dir, 'no-existe.zip'), destination: dir }, dialog)
    ).resolves.toEqual({ ok: false, error: 'El archivo comprimido no existe.' });
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it('exige que el destino de la extracción sea un directorio existente', async () => {
    const dialog: FakeDialog = { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() };
    const dir = tempDir();
    const zip = path.join(dir, 'a.zip');
    fs.writeFileSync(zip, 'no es un zip real');

    await expect(
      extractArchiveRequest(null, { archivePath: zip, destination: path.join(dir, 'falta') }, dialog)
    ).resolves.toEqual({ ok: false, error: 'La carpeta de destino no existe o no es válida.' });
  });

  it('devuelve cancelado si el diálogo de creación no elige destino', async () => {
    const dir = tempDir();
    const source = path.join(dir, 'documento.txt');
    fs.writeFileSync(source, 'hola');
    const dialog: FakeDialog = {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
      showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: '' })),
    };
    await expect(createArchiveRequest(null, { sourcePath: source }, dialog)).resolves.toEqual({
      ok: false,
      canceled: true,
    });
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(1);
  });

  it('rechaza crear un comprimido con salida inválida o dentro del origen', async () => {
    const dialog: FakeDialog = { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() };
    const dir = tempDir();
    const folder = path.join(dir, 'carpeta');
    fs.mkdirSync(folder);
    const file = path.join(dir, 'documento.txt');
    fs.writeFileSync(file, 'hola');

    await expect(
      createArchiveRequest(null, { sourcePath: path.join(dir, 'nada'), destination: path.join(dir, 'x.zip') }, dialog)
    ).resolves.toEqual({ ok: false, error: 'La ruta de origen no existe.' });
    await expect(
      createArchiveRequest(null, { sourcePath: file, destination: path.join(dir, 'salida.rar') }, dialog)
    ).resolves.toEqual({ ok: false, error: 'El archivo de salida debe terminar en .zip o .tar.' });
    await expect(
      createArchiveRequest(null, { sourcePath: folder, destination: path.join(folder, 'dentro.zip') }, dialog)
    ).resolves.toEqual({
      ok: false,
      error: 'El archivo comprimido no puede guardarse dentro de la carpeta que se comprime.',
    });
    const zipSource = path.join(dir, 'mismo.zip');
    fs.writeFileSync(zipSource, 'zip');
    await expect(
      createArchiveRequest(null, { sourcePath: zipSource, destination: zipSource }, dialog)
    ).resolves.toEqual({
      ok: false,
      error: 'El archivo comprimido no puede ser el mismo archivo de origen.',
    });
  });

  it('informa de un fallo al listar un archivo que no existe', async () => {
    const result = await listArchiveEntries(path.join(tempDir(), 'no-existe.zip'));
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it('crea un .tar real, lo lista y lo extrae de vuelta', async () => {
    const dir = tempDir();
    const source = path.join(dir, 'workspace');
    fs.mkdirSync(path.join(source, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(source, 'a.txt'), 'hola terminus');
    fs.writeFileSync(path.join(source, 'sub', 'b.txt'), 'segunda parte');
    const destination = path.join(dir, 'salida.tar');
    const dialog: FakeDialog = { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() };

    const created = await createArchiveRequest(null, { sourcePath: source, destination }, dialog);
    expect(created).toMatchObject({ ok: true, sourcePath: source, destination });
    expect(fs.statSync(destination).size).toBeGreaterThan(0);

    const listed = await listArchiveEntries(destination);
    expect(listed.ok).toBe(true);
    expect(listed.entries?.some((entry) => entry.replace(/\\/g, '/').endsWith('workspace/a.txt'))).toBe(true);
    expect(listed.entries?.some((entry) => entry.replace(/\\/g, '/').endsWith('workspace/sub/b.txt'))).toBe(true);

    const extracted = path.join(dir, 'extraido');
    fs.mkdirSync(extracted);
    const result = await extractArchiveRequest(null, { archivePath: destination, destination: extracted }, dialog);
    expect(result).toMatchObject({ ok: true, archivePath: destination, destination: extracted });
    expect(fs.readFileSync(path.join(extracted, 'workspace', 'a.txt'), 'utf8')).toBe('hola terminus');
    expect(fs.readFileSync(path.join(extracted, 'workspace', 'sub', 'b.txt'), 'utf8')).toBe('segunda parte');
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it.runIf(process.platform === 'win32')('comprime un archivo y una carpeta a .zip reales y los extrae', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'suelto.txt');
    fs.writeFileSync(file, 'contenido suelto');
    const zip = path.join(dir, 'suelto.zip');
    const dialog: FakeDialog = { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() };

    const createdFile = await createArchiveRequest(null, { sourcePath: file, destination: zip }, dialog);
    expect(createdFile).toMatchObject({ ok: true, sourcePath: file, destination: zip });
    expect(fs.statSync(zip).size).toBeGreaterThan(0);
    const listed = await listArchiveEntries(zip);
    expect(listed.ok).toBe(true);
    expect(listed.entries?.some((entry) => entry.replace(/\\/g, '/').endsWith('suelto.txt'))).toBe(true);

    const outFile = path.join(dir, 'extraido-suelto');
    fs.mkdirSync(outFile);
    const extracted = await extractArchiveRequest(null, { archivePath: zip, destination: outFile }, dialog);
    expect(extracted).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(outFile, 'suelto.txt'), 'utf8')).toBe('contenido suelto');

    const folder = path.join(dir, 'carpeta');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'dentro.txt'), 'dentro de la carpeta');
    const sinExtension = path.join(dir, 'carpeta-comprimida');
    const createdFolder = await createArchiveRequest(null, { sourcePath: folder, destination: sinExtension }, dialog);
    expect(createdFolder).toMatchObject({ ok: true, destination: `${sinExtension}.zip` });
    expect(fs.existsSync(`${sinExtension}.zip`)).toBe(true);

    const outFolder = path.join(dir, 'extraido-carpeta');
    fs.mkdirSync(outFolder);
    const extractedFolder = await extractArchiveRequest(
      null,
      { archivePath: `${sinExtension}.zip`, destination: outFolder },
      dialog
    );
    expect(extractedFolder).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(outFolder, 'carpeta', 'dentro.txt'), 'utf8')).toBe('dentro de la carpeta');
  }, 20000);

  it('resuelve rutas relativas y entre comillas de defaultPath', async () => {
    const dir = tempDir();
    const source = path.join(dir, 'nota.txt');
    fs.writeFileSync(source, 'nota');
    const archive = path.join(dir, 'relativo.tar');
    const dialog: FakeDialog = { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() };

    const created = await createArchiveRequest(null, { defaultPath: '"nota.txt"', cwd: dir, destination: archive }, dialog);
    expect(created).toMatchObject({ ok: true, sourcePath: source, destination: archive });

    const out = path.join(dir, 'extraido');
    fs.mkdirSync(out);
    const extracted = await extractArchiveRequest(
      null,
      { defaultPath: 'relativo.tar', cwd: dir, destination: out },
      dialog
    );
    expect(extracted).toMatchObject({ ok: true, archivePath: archive, destination: out });
    expect(fs.readFileSync(path.join(out, 'nota.txt'), 'utf8')).toBe('nota');
  });

  it('usa los diálogos para elegir archivo y destino de la extracción y del comprimido', async () => {
    const dir = tempDir();
    const sourceFile = path.join(dir, 'origen.txt');
    fs.writeFileSync(sourceFile, 'origen');
    const tar = path.join(dir, 'elegido.tar');
    const created = await createArchiveRequest(null, { sourcePath: sourceFile, destination: tar }, {
      showOpenDialog: vi.fn(),
      showSaveDialog: vi.fn(),
    });
    expect(created).toMatchObject({ ok: true });

    const out = path.join(dir, 'destino-elegido');
    fs.mkdirSync(out);
    const dialog: FakeDialog = {
      showOpenDialog: vi
        .fn()
        .mockResolvedValueOnce({ canceled: false, filePaths: [tar] })
        .mockResolvedValueOnce({ canceled: false, filePaths: [out] }),
      showSaveDialog: vi.fn(),
    };
    const extracted = await extractArchiveRequest({ id: 1 }, { defaultPath: 'no-admitido.rar' }, dialog);
    expect(dialog.showOpenDialog).toHaveBeenCalledTimes(2);
    expect(extracted).toMatchObject({ ok: true, archivePath: tar, destination: out });
    expect(fs.existsSync(path.join(out, 'origen.txt'))).toBe(true);

    const savedTar = path.join(dir, 'elegido.tar');
    const saveDialog: FakeDialog = {
      showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: [sourceFile] })),
      showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: savedTar })),
    };
    const selected = await createArchiveRequest({ id: 1 }, {}, saveDialog);
    expect(saveDialog.showOpenDialog).toHaveBeenCalledTimes(1);
    expect(saveDialog.showSaveDialog).toHaveBeenCalledTimes(1);
    expect(selected).toMatchObject({ ok: true, destination: savedTar });
    expect(fs.existsSync(savedTar)).toBe(true);
    const listed = await listArchiveEntries(savedTar);
    expect(listed.ok).toBe(true);
  });

  it('rechaza archivos corruptos y errores de las herramientas del sistema', async () => {
    const dir = tempDir();
    const corrupt = path.join(dir, 'roto.tar');
    fs.writeFileSync(corrupt, 'esto no es un tar');
    const out = path.join(dir, 'extraido');
    fs.mkdirSync(out);
    const dialog: FakeDialog = { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() };

    const listed = await listArchiveEntries(corrupt);
    expect(listed.ok).toBe(false);
    expect(listed.error).toBeTruthy();

    const extracted = await extractArchiveRequest(null, { archivePath: corrupt, destination: out }, dialog);
    expect(extracted).toMatchObject({ ok: false });
    expect(String(extracted.error)).toBeTruthy();

    const directExtract = await extractArchiveWithSystemTool(corrupt, out);
    expect(directExtract.ok).toBe(false);
    expect(directExtract.error).toBeTruthy();

    const source = path.join(dir, 'fuente.txt');
    fs.writeFileSync(source, 'fuente');
    const directCompress = await compressArchiveWithSystemTool(source, path.join(dir, 'carpeta-que-no-existe', 'x.tar'));
    expect(directCompress.ok).toBe(false);
    expect(directCompress.error).toBeTruthy();

    const folderZip = path.join(dir, 'carpeta.zip');
    fs.mkdirSync(folderZip);
    await expect(
      extractArchiveRequest(null, { archivePath: folderZip, destination: out }, dialog)
    ).resolves.toEqual({ ok: false, error: 'La ruta seleccionada no es un archivo.' });

    await expect(
      createArchiveRequest(null, { sourcePath: source, destination: path.join(dir, 'sin-padre', 'x.tar') }, dialog)
    ).resolves.toEqual({ ok: false, error: 'La carpeta de destino no existe.' });
  });

  it('corta por timeout el listado, la extracción y la compresión', async () => {
    vi.useFakeTimers();
    const listChild = fakeChild({ killThrows: true });
    useSpawn(listChild);
    const listing = listArchiveEntries('/tmp/a.tar');
    await vi.advanceTimersByTimeAsync(ARCHIVE_LIST_TIMEOUT_MS);
    await expect(listing).resolves.toEqual({
      ok: false,
      error: 'El listado del archivo comprimido superó el límite de 30 segundos.',
    });
    expect(listChild.kill).toHaveBeenCalledTimes(1);
    listChild.emit('close', 0);

    const extractChild = fakeChild();
    useSpawn(extractChild);
    const extracting = extractArchiveWithSystemTool('/tmp/a.tar', '/tmp/out');
    await vi.advanceTimersByTimeAsync(ARCHIVE_EXTRACT_TIMEOUT_MS);
    await expect(extracting).resolves.toEqual({ ok: false, error: 'La extracción superó el límite de 5 minutos.' });
    expect(extractChild.kill).toHaveBeenCalledTimes(1);
    extractChild.emit('close', 0);

    const compressChild = fakeChild();
    useSpawn(compressChild);
    const compressing = compressArchiveWithSystemTool('/tmp/a.txt', '/tmp/a.tar');
    await vi.advanceTimersByTimeAsync(ARCHIVE_EXTRACT_TIMEOUT_MS);
    await expect(compressing).resolves.toEqual({ ok: false, error: 'La compresión superó el límite de 5 minutos.' });
    expect(compressChild.kill).toHaveBeenCalledTimes(1);
    compressChild.emit('close', 0);
  });

  it('informa del evento error y de excepciones al lanzar el proceso', async () => {
    const listChild = fakeChild({ stdout: false, stderr: false });
    const spawn = useSpawn(listChild);
    const listing = listArchiveEntries('/tmp/a.tar');
    expect(spawn).toHaveBeenCalledTimes(1);
    listChild.emit('error', new Error('listado falló'));
    await expect(listing).resolves.toEqual({ ok: false, error: 'No se pudo inspeccionar el archivo comprimido: listado falló' });

    const extractChild = fakeChild({ stdout: false, stderr: false });
    useSpawn(extractChild);
    const extracting = extractArchiveWithSystemTool('/tmp/a.tar', '/tmp/out');
    extractChild.emit('error', new Error('extractor falló'));
    await expect(extracting).resolves.toEqual({ ok: false, error: 'No se pudo iniciar el extractor: extractor falló' });

    const compressChild = fakeChild({ stdout: false, stderr: false });
    useSpawn(compressChild);
    const compressing = compressArchiveWithSystemTool('/tmp/a.txt', '/tmp/a.tar');
    compressChild.emit('error', new Error('compresor falló'));
    await expect(compressing).resolves.toEqual({ ok: false, error: 'No se pudo iniciar el compresor: compresor falló' });

    childProcess.spawn = vi.fn(() => {
      throw new Error('sin binario');
    }) as unknown as typeof import('node:child_process').spawn;
    await expect(listArchiveEntries('/tmp/a.tar')).resolves.toEqual({ ok: false, error: 'sin binario' });
    await expect(extractArchiveWithSystemTool('/tmp/a.tar', '/tmp/out')).resolves.toEqual({ ok: false, error: 'sin binario' });
    await expect(compressArchiveWithSystemTool('/tmp/a.txt', '/tmp/a.tar')).resolves.toEqual({ ok: false, error: 'sin binario' });

    childProcess.spawn = vi.fn(() => {
      throw 'texto plano';
    }) as unknown as typeof import('node:child_process').spawn;
    await expect(listArchiveEntries('/tmp/a.tar')).resolves.toEqual({ ok: false, error: 'texto plano' });
    await expect(extractArchiveWithSystemTool('/tmp/a.tar', '/tmp/out')).resolves.toEqual({ ok: false, error: 'texto plano' });
    await expect(compressArchiveWithSystemTool('/tmp/a.txt', '/tmp/a.tar')).resolves.toEqual({ ok: false, error: 'texto plano' });
  });

  it('aplica los límites de tamaño y de entradas al listar y rechaza entradas no seguras', async () => {
    const bigChild = fakeChild({ killThrows: true });
    useSpawn(bigChild);
    const tooBig = listArchiveEntries('/tmp/a.tar');
    bigChild.stdout!.emit('data', 'a'.repeat(MAX_ARCHIVE_LIST_BYTES));
    bigChild.stdout!.emit('data', 'b');
    await expect(tooBig).resolves.toEqual({
      ok: false,
      error: 'El archivo comprimido contiene demasiadas rutas para validarlo.',
    });
    expect(bigChild.kill).toHaveBeenCalledTimes(1);
    bigChild.stdout!.emit('data', 'c');
    expect(bigChild.kill).toHaveBeenCalledTimes(2);

    const entriesChild = fakeChild();
    useSpawn(entriesChild);
    const tooMany = listArchiveEntries('/tmp/a.tar');
    entriesChild.stdout!.emit('data', 'entrada\n'.repeat(MAX_ARCHIVE_ENTRIES + 1));
    entriesChild.emit('close', 0);
    await expect(tooMany).resolves.toEqual({ ok: false, error: 'El archivo comprimido supera el máximo de 20.000 entradas.' });

    const unsafeChild = fakeChild();
    useSpawn(unsafeChild);
    const unsafe = listArchiveEntries('/tmp/a.tar');
    unsafeChild.stdout!.emit('data', 'carpeta/ok.txt\n\n../fuera.txt\n');
    unsafeChild.emit('close', 0);
    await expect(unsafe).resolves.toEqual({
      ok: false,
      error: 'Entrada no segura en el archivo comprimido: ../fuera.txt',
    });
  });

  it('informa de fallos al cerrar el listador, el extractor y el compresor', async () => {
    const listNoStderr = fakeChild();
    useSpawn(listNoStderr);
    const l1 = listArchiveEntries('/tmp/a.tar');
    listNoStderr.emit('close', 1);
    await expect(l1).resolves.toEqual({ ok: false, error: 'El listador terminó con código 1.' });

    const listNull = fakeChild();
    useSpawn(listNull);
    const l1b = listArchiveEntries('/tmp/a.tar');
    listNull.emit('close', null);
    await expect(l1b).resolves.toEqual({ ok: false, error: 'El listador terminó con código desconocido.' });

    const listStderr = fakeChild();
    useSpawn(listStderr);
    const l2 = listArchiveEntries('/tmp/a.tar');
    listStderr.stderr!.emit('data', 'error de tar\n');
    listStderr.emit('close', 2);
    await expect(l2).resolves.toEqual({ ok: false, error: 'error de tar' });

    const listLongStderr = fakeChild();
    useSpawn(listLongStderr);
    const l3 = listArchiveEntries('/tmp/a.tar');
    listLongStderr.stderr!.emit('data', 'x'.repeat(9000));
    listLongStderr.stderr!.emit('data', 'y'.repeat(100));
    listLongStderr.emit('close', 3);
    await expect(l3).resolves.toEqual({ ok: false, error: 'x'.repeat(8192) });

    const extractNoStderr = fakeChild();
    useSpawn(extractNoStderr);
    const e1 = extractArchiveWithSystemTool('/tmp/a.tar', '/tmp/out');
    extractNoStderr.emit('close', 1);
    await expect(e1).resolves.toEqual({ ok: false, error: 'El extractor terminó con código 1.' });

    const extractNoStderrNull = fakeChild();
    useSpawn(extractNoStderrNull);
    const e1b = extractArchiveWithSystemTool('/tmp/a.tar', '/tmp/out');
    extractNoStderrNull.emit('close', null);
    await expect(e1b).resolves.toEqual({ ok: false, error: 'El extractor terminó con código desconocido.' });

    const extractOutput = fakeChild();
    useSpawn(extractOutput);
    const e2 = extractArchiveWithSystemTool('/tmp/a.tar', '/tmp/out');
    extractOutput.stdout!.emit('data', 'salida del extractor');
    extractOutput.stdout!.emit('data', 'otra');
    extractOutput.emit('close', 3);
    await expect(e2).resolves.toEqual({ ok: false, error: 'salida del extractorotra' });

    const extractStderr = fakeChild();
    useSpawn(extractStderr);
    const e3 = extractArchiveWithSystemTool('/tmp/a.tar', '/tmp/out');
    extractStderr.stderr!.emit('data', 'z'.repeat(9000));
    extractStderr.stderr!.emit('data', 'w'.repeat(100));
    extractStderr.emit('close', 2);
    await expect(e3).resolves.toEqual({ ok: false, error: 'z'.repeat(8192) });

    const extractLongOutput = fakeChild();
    useSpawn(extractLongOutput);
    const e4 = extractArchiveWithSystemTool('/tmp/a.tar', '/tmp/out');
    extractLongOutput.stdout!.emit('data', 'o'.repeat(9000));
    extractLongOutput.stdout!.emit('data', 'recorte');
    extractLongOutput.emit('close', 0);
    await expect(e4).resolves.toEqual({ ok: true, output: 'o'.repeat(8192) });

    const compressNoStderr = fakeChild();
    useSpawn(compressNoStderr);
    const c1 = compressArchiveWithSystemTool('/tmp/a.txt', '/tmp/a.tar');
    compressNoStderr.emit('close', null);
    await expect(c1).resolves.toEqual({ ok: false, error: 'El compresor terminó con código desconocido.' });

    const compressOutput = fakeChild();
    useSpawn(compressOutput);
    const c2 = compressArchiveWithSystemTool('/tmp/a.txt', '/tmp/a.tar');
    compressOutput.stdout!.emit('data', 'salida compresor');
    compressOutput.stdout!.emit('data', 'otra');
    compressOutput.emit('close', 1);
    await expect(c2).resolves.toEqual({ ok: false, error: 'salida compresorotra' });

    const compressStderr = fakeChild();
    useSpawn(compressStderr);
    const c3 = compressArchiveWithSystemTool('/tmp/a.txt', '/tmp/a.tar');
    compressStderr.stderr!.emit('data', 'v'.repeat(9000));
    compressStderr.stderr!.emit('data', 'u'.repeat(100));
    compressStderr.emit('close', 2);
    await expect(c3).resolves.toEqual({ ok: false, error: 'v'.repeat(8192) });

    const compressLongOutput = fakeChild();
    useSpawn(compressLongOutput);
    const c4 = compressArchiveWithSystemTool('/tmp/a.txt', '/tmp/a.tar');
    compressLongOutput.stdout!.emit('data', 'p'.repeat(9000));
    compressLongOutput.stdout!.emit('data', 'recorte');
    compressLongOutput.emit('close', 0);
    await expect(c4).resolves.toEqual({ ok: true, output: 'p'.repeat(8192) });
  });

  it('cubre cancelaciones, destinos inválidos, orígenes especiales y raíz de unidad', async () => {
    const dir = tempDir();
    const sourceFile = path.join(dir, 'origen.txt');
    fs.writeFileSync(sourceFile, 'origen');
    const dummyTar = path.join(dir, 'dummy.tar');
    fs.writeFileSync(dummyTar, 'no es tar');
    const canceledDialog: FakeDialog = {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
      showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: '' })),
    };

    await expect(
      extractArchiveRequest(null, { defaultPath: '   ' }, canceledDialog)
    ).resolves.toEqual({ ok: false, canceled: true });

    const emptyPathDialog: FakeDialog = {
      showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: [] })),
      showSaveDialog: vi.fn(),
    };
    await expect(
      extractArchiveRequest(null, { defaultPath: '   ' }, emptyPathDialog)
    ).resolves.toEqual({ ok: false, canceled: true });
    await expect(
      extractArchiveRequest(null, { archivePath: dummyTar }, emptyPathDialog)
    ).resolves.toEqual({ ok: false, canceled: true });

    await expect(
      extractArchiveRequest(null, { defaultPath: dummyTar }, canceledDialog)
    ).resolves.toEqual({ ok: false, canceled: true });

    const archiveFile = path.join(dir, 'otro.zip');
    fs.writeFileSync(archiveFile, 'x');
    await expect(
      extractArchiveRequest(null, { archivePath: archiveFile, destination: sourceFile }, canceledDialog)
    ).resolves.toEqual({ ok: false, error: 'La carpeta de destino no existe o no es válida.' });

    await expect(
      createArchiveRequest(null, { defaultPath: '""' }, canceledDialog)
    ).resolves.toEqual({ ok: false, canceled: true });
    await expect(
      createArchiveRequest(null, { defaultPath: path.join(dir, 'no-existe.txt') }, canceledDialog)
    ).resolves.toEqual({ ok: false, canceled: true });
    await expect(
      createArchiveRequest(null, { cwd: path.join(dir, 'no-cwd'), defaultPath: '""' }, emptyPathDialog)
    ).resolves.toEqual({ ok: false, canceled: true });

    const notFileOrDir = { isFile: () => false, isDirectory: () => false } as fs.Stats;
    const statSpy = vi.spyOn(fs, 'statSync').mockReturnValueOnce(notFileOrDir);
    await expect(
      createArchiveRequest(null, { defaultPath: sourceFile }, canceledDialog)
    ).resolves.toEqual({ ok: false, canceled: true });
    expect(statSpy).toHaveBeenCalled();

    statSpy.mockReturnValueOnce(notFileOrDir);
    await expect(
      createArchiveRequest(null, { sourcePath: sourceFile, destination: path.join(dir, 'x.zip') }, canceledDialog)
    ).resolves.toEqual({ ok: false, error: 'La ruta de origen no es un archivo ni una carpeta.' });
    statSpy.mockRestore();

    const root = path.parse(dir).root;
    await expect(
      createArchiveRequest(null, { sourcePath: root, destination: path.join(dir, 'raiz.zip') }, canceledDialog)
    ).resolves.toEqual({ ok: false, error: 'No se puede comprimir la raíz de una unidad.' });

    const emptySaveDialog: FakeDialog = {
      showOpenDialog: vi.fn(),
      showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: '' })),
    };
    await expect(
      createArchiveRequest(null, { sourcePath: sourceFile }, emptySaveDialog)
    ).resolves.toEqual({ ok: false, canceled: true });

    const parentIsFileDialog: FakeDialog = { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() };
    await expect(
      createArchiveRequest(
        null,
        { sourcePath: sourceFile, destination: path.join(sourceFile, 'salida.zip') },
        parentIsFileDialog
      )
    ).resolves.toEqual({ ok: false, error: 'La carpeta de destino no existe.' });
  });
});
