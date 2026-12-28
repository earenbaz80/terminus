import { formatAsciiBox } from '../asciiBox';
import {
  fetchWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
  mountNativeLocalDirectory,
  toVirtualFiles,
} from '../localFileSystem';
import type { CommandContext, CommandHandlerDeps, CommandHandlerResult } from './types';

/**
 * Comandos `fs` / `localfs` / `disk`: workspace del servidor y carpeta nativa.
 * Devuelve null si el comando no es de este grupo.
 */
export async function runFsCommand(
  primaryCmd: string,
  args: string[],
  ctx: CommandContext,
  { timestamp }: CommandHandlerDeps
): Promise<CommandHandlerResult> {
  if (primaryCmd !== 'fs' && primaryCmd !== 'localfs' && primaryCmd !== 'disk') return null;

  const sub = (args[0] || 'status').toLowerCase();

  if (sub === 'workspace' || sub === 'server' || sub === 'ws') {
    try {
      const wsData = await fetchWorkspaceFiles('');
      const rootItems = toVirtualFiles(wsData.items);
      ctx.setFileSystem((prev) => ({
        ...prev,
        '/workspace': rootItems,
      }));
      ctx.setCurrentPath('/workspace');

      const interactiveFiles = rootItems.map((f) => ({
        name: f.name,
        type: f.type,
        isLocal: true,
        action: f.type === 'dir' ? `cd ${f.name}` : f.name.endsWith('.py') ? `python ${f.name}` : `cat ${f.name}`,
      }));

      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        interactiveFiles,
        output: `${ctx.tc('out.workspaceMounted', { n: rootItems.length })}`,
      };
    } catch (err: any) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.mountError', { message: err.message }),
      };
    }
  }

  if (sub === 'mount' || sub === 'local') {
    try {
      const res = await mountNativeLocalDirectory();
      const vFiles = toVirtualFiles(res.files);
      const mountPath = `/local/${res.name}`;
      ctx.setFileSystem((prev) => ({
        ...prev,
        '/local': [{ name: res.name, type: 'dir', updatedAt: new Date().toLocaleDateString() }],
        [mountPath]: vFiles,
      }));
      ctx.setCurrentPath(mountPath);
      ctx.onNativeMountSaved?.(res.name, mountPath);

      const interactiveFiles = vFiles.map((f) => ({
        name: f.name,
        type: f.type,
        isLocal: true,
        action: f.type === 'dir' ? `cd ${f.name}` : f.name.endsWith('.py') ? `python ${f.name}` : `cat ${f.name}`,
      }));

      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        interactiveFiles,
        output: ctx.tc('out.fsMount', { name: res.name, path: mountPath, count: vFiles.length }),
      };
    } catch (err: any) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: `fs mount: ${err.message}`,
      };
    }
  }

  if (sub === 'cat' || sub === 'read') {
    const targetFile = args[1];
    if (!targetFile) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: 'Uso: fs cat <ruta_archivo>' };
    }
    try {
      const cleanPath = targetFile.replace(/^\/workspace\/?/, '');
      const fileData = await readWorkspaceFile(cleanPath);
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        interactiveFiles: [
          {
            name: fileData.path,
            type: 'file',
            action: fileData.path.endsWith('.py') ? `python ${fileData.path}` : `cat ${fileData.path}`,
          },
        ],
        output: `=== ARCHIVO LOCAL: ${fileData.path} (${fileData.size} bytes) ===\n${fileData.content}`,
      };
    } catch (err: any) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: `fs cat: ${err.message}` };
    }
  }

  if (sub === 'write' || sub === 'save') {
    const targetFile = args[1];
    const content = args.slice(2).join(' ');
    if (!targetFile) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.fsWriteUsage') };
    }
    try {
      const cleanPath = targetFile.replace(/^\/workspace\/?/, '');
      await writeWorkspaceFile(cleanPath, content);
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: `${ctx.tc('out.fileSaved', { path: cleanPath })}`,
      };
    } catch (err: any) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: `fs write: ${err.message}` };
    }
  }

  // Default status
  return {
    id: `cmd_${Date.now()}`,
    timestamp,
    type: 'stdout',
    output: `${formatAsciiBox(ctx.tc('out.fsStatusTitle'))}\n${ctx.tc('out.fsStatusBody', { path: ctx.currentPath || '/home/user' })}`.trim(),
  };
}
