import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const {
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

const dirs: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terminus-archives-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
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
  });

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
});
