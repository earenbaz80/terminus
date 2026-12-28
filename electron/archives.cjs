'use strict';

/**
 * Archivos comprimidos: listar, validar rutas, extraer y crear con las
 * herramientas del sistema. Vive fuera de `main.cjs` para poder probar sus
 * reglas puras sin arrancar Electron; los diálogos se reciben como parámetro.
 */

const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ARCHIVE_EXTENSIONS = ['.zip', '.tar', '.tar.gz', '.tgz', '.tar.bz2', '.tbz2', '.tar.xz', '.txz'];
const ARCHIVE_EXTRACT_TIMEOUT_MS = 5 * 60 * 1000;
const ARCHIVE_LIST_TIMEOUT_MS = 30 * 1000;
const MAX_ARCHIVE_ENTRIES = 20000;
const MAX_ARCHIVE_LIST_BYTES = 2 * 1024 * 1024;

function isSupportedArchive(filePath) {
  const lower = String(filePath || '').toLowerCase();
  return ARCHIVE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** Reject absolute paths and any `..` component before handing an archive to the extractor. */
function isUnsafeArchiveEntry(entry) {
  const normalized = String(entry || '').replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (!normalized || normalized === '.') return false;
  if (normalized.includes('\0')) return true;
  if (normalized.startsWith('/') || normalized.startsWith('//') || /^[a-z]:\//i.test(normalized)) {
    return true;
  }
  return normalized.split('/').some((part) => part === '..');
}

function systemTarCommand() {
  const systemTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return fs.existsSync(systemTar) ? systemTar : 'tar.exe';
}

function archiveListCommand(archivePath) {
  const isZip = archivePath.toLowerCase().endsWith('.zip');
  if (process.platform === 'win32') {
    return { command: systemTarCommand(), args: ['-tf', archivePath] };
  }
  if (isZip) return { command: 'unzip', args: ['-Z1', archivePath] };
  return { command: 'tar', args: ['-tf', archivePath] };
}

function archiveExtractCommand(archivePath, destination) {
  const isZip = archivePath.toLowerCase().endsWith('.zip');
  if (process.platform === 'win32') {
    // Git Bash ships GNU tar, which cannot read zip; Windows' bsdtar can.
    return { command: systemTarCommand(), args: ['-xf', archivePath, '-C', destination] };
  }
  if (isZip) return { command: 'unzip', args: ['-o', archivePath, '-d', destination] };
  return { command: 'tar', args: ['-xf', archivePath, '-C', destination] };
}

function archiveCompressCommand(sourcePath, destination) {
  const isZip = destination.toLowerCase().endsWith('.zip');
  const parent = path.dirname(sourcePath);
  const base = path.basename(sourcePath);
  if (process.platform === 'win32') {
    return {
      command: systemTarCommand(),
      args: isZip ? ['-a', '-cf', destination, '-C', parent, base] : ['-cf', destination, '-C', parent, base],
    };
  }
  if (isZip) return { command: 'zip', args: ['-r', destination, base], cwd: parent };
  return { command: 'tar', args: ['-cf', destination, '-C', parent, base] };
}

function listArchiveEntries(archivePath) {
  return new Promise((resolve) => {
    let child;
    try {
      const spec = archiveListCommand(archivePath);
      child = childProcess.spawn(spec.command, spec.args, { windowsHide: true });
    } catch (error) {
      resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }

    let output = '';
    let stderr = '';
    let settled = false;
    let timer;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish({ ok: false, error: 'El listado del archivo comprimido superó el límite de 30 segundos.' });
    }, ARCHIVE_LIST_TIMEOUT_MS);

    child.stdout?.on('data', (chunk) => {
      output += chunk.toString();
      if (output.length > MAX_ARCHIVE_LIST_BYTES) {
        try {
          child.kill();
        } catch {}
        finish({ ok: false, error: 'El archivo comprimido contiene demasiadas rutas para validarlo.' });
      }
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 8192) stderr += chunk.toString();
    });
    child.once('error', (error) => {
      finish({ ok: false, error: `No se pudo inspeccionar el archivo comprimido: ${error.message}` });
    });
    child.once('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        const detail = (stderr || `El listador terminó con código ${code ?? 'desconocido'}.`).trim();
        finish({ ok: false, error: detail.slice(0, 8192) });
        return;
      }

      const entries = output.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
      if (entries.length > MAX_ARCHIVE_ENTRIES) {
        finish({ ok: false, error: 'El archivo comprimido supera el máximo de 20.000 entradas.' });
        return;
      }
      const unsafe = entries.find(isUnsafeArchiveEntry);
      if (unsafe) {
        finish({ ok: false, error: `Entrada no segura en el archivo comprimido: ${unsafe.slice(0, 200)}` });
        return;
      }
      finish({ ok: true, entries });
    });
  });
}

function extractArchiveWithSystemTool(archivePath, destination) {
  return new Promise((resolve) => {
    let child;
    try {
      const spec = archiveExtractCommand(archivePath, destination);
      child = childProcess.spawn(spec.command, spec.args, { windowsHide: true });
    } catch (error) {
      resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }

    let output = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish({ ok: false, error: 'La extracción superó el límite de 5 minutos.' });
    }, ARCHIVE_EXTRACT_TIMEOUT_MS);

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.stdout?.on('data', (chunk) => {
      if (output.length < 8192) output += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 8192) stderr += chunk.toString();
    });
    child.once('error', (error) => {
      finish({ ok: false, error: `No se pudo iniciar el extractor: ${error.message}` });
    });
    child.once('close', (code) => {
      if (code === 0) {
        finish({ ok: true, output: output.slice(0, 8192) });
        return;
      }
      const detail = (stderr || output || `El extractor terminó con código ${code ?? 'desconocido'}.`).trim();
      finish({ ok: false, error: detail.slice(0, 8192) });
    });
  });
}

async function extractArchiveRequest(owner, request, dialog) {
  const requestCwd = typeof request?.cwd === 'string' ? request.cwd : '';
  let archivePath = typeof request?.archivePath === 'string' ? request.archivePath.trim() : '';
  let destination = typeof request?.destination === 'string' ? request.destination.trim() : '';

  if (!archivePath && typeof request?.defaultPath === 'string') {
    const candidate = request.defaultPath.trim();
    if (candidate) {
      const resolved = path.isAbsolute(candidate) ? candidate : requestCwd ? path.resolve(requestCwd, candidate) : candidate;
      try {
        if (fs.statSync(resolved).isFile() && isSupportedArchive(resolved)) archivePath = resolved;
      } catch {}
    }
  }

  if (!archivePath) {
    const options = {
      title: 'Seleccionar archivo comprimido',
      properties: ['openFile'],
      filters: [
        { name: 'Archivos comprimidos', extensions: ['zip', 'tar', 'tgz', 'gz', 'bz2', 'xz'] },
        { name: 'Todos los archivos', extensions: ['*'] },
      ],
    };
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
    archivePath = picked.filePaths[0];
  }

  archivePath = path.resolve(archivePath);
  if (!isSupportedArchive(archivePath)) {
    return { ok: false, error: 'Solo se admiten archivos .zip, .tar, .tar.gz, .tgz, .tar.bz2 o .tar.xz.' };
  }

  let archiveStat;
  try {
    archiveStat = fs.statSync(archivePath);
  } catch {
    return { ok: false, error: 'El archivo comprimido no existe.' };
  }
  if (!archiveStat.isFile()) return { ok: false, error: 'La ruta seleccionada no es un archivo.' };

  if (!destination) {
    const options = {
      title: 'Seleccionar carpeta de destino',
      defaultPath: path.dirname(archivePath),
      properties: ['openDirectory', 'createDirectory'],
    };
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
    destination = picked.filePaths[0];
  }

  destination = path.resolve(destination);
  try {
    if (!fs.statSync(destination).isDirectory()) throw new Error('not a directory');
  } catch {
    return { ok: false, error: 'La carpeta de destino no existe o no es válida.' };
  }

  const listing = await listArchiveEntries(archivePath);
  if (!listing.ok) return { ok: false, error: listing.error };

  const result = await extractArchiveWithSystemTool(archivePath, destination);
  return { ...result, archivePath, destination };
}

function compressArchiveWithSystemTool(sourcePath, destination) {
  return new Promise((resolve) => {
    let spec;
    let child;
    try {
      spec = archiveCompressCommand(sourcePath, destination);
      child = childProcess.spawn(spec.command, spec.args, { windowsHide: true, cwd: spec.cwd });
    } catch (error) {
      resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }

    let output = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish({ ok: false, error: 'La compresión superó el límite de 5 minutos.' });
    }, ARCHIVE_EXTRACT_TIMEOUT_MS);

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.stdout?.on('data', (chunk) => {
      if (output.length < 8192) output += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 8192) stderr += chunk.toString();
    });
    child.once('error', (error) => {
      finish({ ok: false, error: `No se pudo iniciar el compresor: ${error.message}` });
    });
    child.once('close', (code) => {
      if (code === 0) {
        finish({ ok: true, output: output.slice(0, 8192) });
        return;
      }
      const detail = (stderr || output || `El compresor terminó con código ${code ?? 'desconocido'}.`).trim();
      finish({ ok: false, error: detail.slice(0, 8192) });
    });
  });
}

async function createArchiveRequest(owner, request, dialog) {
  const requestCwd = typeof request?.cwd === 'string' ? request.cwd : '';
  let sourcePath = typeof request?.sourcePath === 'string' ? request.sourcePath.trim() : '';
  let destination = typeof request?.destination === 'string' ? request.destination.trim() : '';

  if (!sourcePath && typeof request?.defaultPath === 'string') {
    const candidate = request.defaultPath.trim().replace(/^["']|["']$/g, '');
    if (candidate) {
      const resolved = path.isAbsolute(candidate) ? candidate : requestCwd ? path.resolve(requestCwd, candidate) : candidate;
      try {
        const stat = fs.statSync(resolved);
        if (stat.isFile() || stat.isDirectory()) sourcePath = resolved;
      } catch {}
    }
  }

  if (!sourcePath) {
    const options = {
      title: 'Seleccionar carpeta para comprimir',
      defaultPath: requestCwd && fs.existsSync(requestCwd) ? requestCwd : undefined,
      properties: ['openDirectory'],
    };
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
    sourcePath = picked.filePaths[0];
  }

  sourcePath = path.resolve(sourcePath);
  let sourceStat;
  try {
    sourceStat = fs.statSync(sourcePath);
  } catch {
    return { ok: false, error: 'La ruta de origen no existe.' };
  }
  if (!sourceStat.isFile() && !sourceStat.isDirectory()) {
    return { ok: false, error: 'La ruta de origen no es un archivo ni una carpeta.' };
  }
  if (sourceStat.isDirectory() && !path.basename(sourcePath)) {
    return { ok: false, error: 'No se puede comprimir la raíz de una unidad.' };
  }

  if (!destination) {
    const options = {
      title: 'Guardar archivo comprimido',
      defaultPath: path.join(path.dirname(sourcePath), `${path.basename(sourcePath)}.zip`),
      filters: [
        { name: 'Archivo ZIP', extensions: ['zip'] },
        { name: 'Archivo TAR', extensions: ['tar'] },
      ],
    };
    const picked = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    destination = picked.filePath;
  }

  destination = path.resolve(destination);
  if (!path.extname(destination)) destination += '.zip';
  if (!/\.(zip|tar)$/i.test(destination)) {
    return { ok: false, error: 'El archivo de salida debe terminar en .zip o .tar.' };
  }

  try {
    if (!fs.statSync(path.dirname(destination)).isDirectory()) throw new Error('not a directory');
  } catch {
    return { ok: false, error: 'La carpeta de destino no existe.' };
  }

  const relative = path.relative(sourcePath, destination);
  if (sourceStat.isDirectory() && relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return { ok: false, error: 'El archivo comprimido no puede guardarse dentro de la carpeta que se comprime.' };
  }
  if (!sourceStat.isDirectory() && destination === sourcePath) {
    return { ok: false, error: 'El archivo comprimido no puede ser el mismo archivo de origen.' };
  }

  const result = await compressArchiveWithSystemTool(sourcePath, destination);
  return { ...result, sourcePath, destination };
}

module.exports = {
  ARCHIVE_EXTENSIONS,
  ARCHIVE_EXTRACT_TIMEOUT_MS,
  ARCHIVE_LIST_TIMEOUT_MS,
  MAX_ARCHIVE_ENTRIES,
  MAX_ARCHIVE_LIST_BYTES,
  archiveListCommand,
  archiveExtractCommand,
  archiveCompressCommand,
  isSupportedArchive,
  isUnsafeArchiveEntry,
  listArchiveEntries,
  extractArchiveWithSystemTool,
  compressArchiveWithSystemTool,
  extractArchiveRequest,
  createArchiveRequest,
};
