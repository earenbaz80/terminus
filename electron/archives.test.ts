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
  createArchiveRequest,
  extractArchiveRequest,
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
});
