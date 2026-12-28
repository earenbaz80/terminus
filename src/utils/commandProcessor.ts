import {
  ActivityLog,
  Bookmark,
  TabKind,
  BrowserTab,
  ExtensionManifest,
  InteractiveFileItem,
  KeyBinding,
  SecurityState,
  SystemMetrics,
  TerminalLogEntry,
  ThemeId,
  UserScript,
  WebpagePayload,
  TerminusSearchResult,
  TerminusSearchState,
} from '../types';
import { THEMES } from './themes';


import { formatAsciiBox } from './asciiBox';
import { runPythonCode, VirtualFile } from './interpreter';
import { computeSHA256 } from './crypto';
import { COMMAND_DOCS } from '../components/HelpModal';
import { localizeCommandDocs } from '../i18n/commandDocs';
import { themeName } from '../i18n/themes';
import type { Locale } from '../i18n/locales';
import { APP_VERSION } from './version';
import {
  fetchWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
  mountNativeLocalDirectory,
  readNativeDirectory,
  toVirtualFiles,
} from './localFileSystem';
import { notificationManager } from './notificationManager';
import { isSpeechRecognitionSupported } from './speechRecognition';
import {
  getPersistedCommandHistory,
  clearPersistedCommandHistory,
} from './commandHistoryStorage';
import {
  buildTerminusSearchUrl,
  getTerminusSearchQuery,
  isTerminusSearchUrl,
  TERMINUS_SEARCH_PROVIDER,
  TERMINUS_SEARCH_URL,
} from './terminusSearch';
import type { ConsoleKey } from '../i18n/console';
import { detectLanguage, extractMainContent, summarizeText } from './reading';
import { chunkText, MAX_TRANSLATE_CHUNKS } from './translation';
import type { CommandHandlerDeps } from './commandProcessor/types';
import { getCategoryHelp, getSpecificHelp } from './commandProcessor/help';
import { performIndexCommand, performIndexLocalSearch, performWebSearch } from './commandProcessor/search';
import { runFsCommand } from './commandProcessor/fsCommands';
import { runNetworkTextCommand } from './commandProcessor/networkText';
import { runSystemCommand } from './commandProcessor/systemCommands';

import type { CommandContext } from './commandProcessor/types';
export type { CommandContext } from './commandProcessor/types';

/** Virtual mount point that mirrors the real local workspace served by /api/local-fs */
// El inicio escucha este aviso para enfocar su campo, incluso al repetir `home`.
export const HOME_FOCUS_EVENT = 'termbrowser:home-focus';

const WORKSPACE_ROOT_PATH = '/workspace';

/** Collapse "." and ".." segments so every path becomes absolute (/workspace/src/.. -> /workspace) */
function normalizeVirtualPath(input: string): string {
  const parts: string[] = [];
  for (const segment of input.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return `/${parts.join('/')}`;
}

/** Ask the server for one real directory and store it in the terminal file system */
async function loadWorkspaceDirectory(ctx: CommandContext, absPath: string): Promise<VirtualFile[]> {
  const relDir = absPath.replace(/^\/workspace\/?/, '');
  const data = await fetchWorkspaceFiles(relDir);
  const files = toVirtualFiles(data.items);
  ctx.setFileSystem((prev) => ({ ...prev, [absPath]: files }));
  ctx.setCurrentPath(absPath);
  return files;
}

/** Real disk entries stay clickable/tappable rows in the terminal */
function workspaceInteractiveFile(file: VirtualFile): InteractiveFileItem {
  return {
    name: file.name,
    type: file.type,
    isLocal: true,
    action: file.type === 'dir' ? `cd ${file.name}` : file.name.endsWith('.py') ? `python ${file.name}` : `cat ${file.name}`,
  };
}

/**
 * Lynx-style numbered links: resolves "3" to the 3rd link of the active page.
 * Returns null when the token is not a number or the index is out of range.
 */
function resolveNumberedLink(
  ctx: CommandContext,
  raw: string
): { href: string; text: string; total: number } | null {
  if (!/^\d+$/.test(raw)) return null;
  const links = ctx.tabs.find((t) => t.id === ctx.activeTabId)?.links || [];
  const index = Number(raw);
  if (!links.length || index < 1 || index > links.length) return null;
  return { href: links[index - 1].href, text: links[index - 1].text, total: links.length };
}

export async function processCommand(
  rawCommand: string,
  ctx: CommandContext,
  /** Used by back/forward: move the history cursor instead of appending a new entry */
  historyOverride?: { historyIndex: number }
): Promise<TerminalLogEntry> {
  const trimmed = rawCommand.trim();
  const timestamp = new Date().toLocaleTimeString();

  // Helper log activity
  const logActivity = (level: ActivityLog['level'], module: string, message: string) => {
    const newLog: ActivityLog = {
      id: `act_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
      level,
      module,
      message,
    };
    ctx.setActivityLogs((prev) => [...prev, newLog]);
  };
  const handlerDeps: CommandHandlerDeps = { timestamp, logActivity };


  if (!trimmed) {
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      output: '',
      type: 'stdout',
    };
  }

  // Bash-style persistent history expansion: !! (last command) or !N (command #N from localStorage)
  if (trimmed === '!!' || /^!\d+$/.test(trimmed)) {
    const persisted = getPersistedCommandHistory();
    if (persisted.length === 0) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.historyEmpty'),
      };
    }
    const targetCmd =
      trimmed === '!!'
        ? persisted[persisted.length - 1]
        : persisted[parseInt(trimmed.slice(1), 10) - 1];

    if (!targetCmd || targetCmd === '!!' || /^!\d+$/.test(targetCmd)) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.historyMissing', { entry: trimmed, max: persisted.length }),
      };
    }
    return processCommand(targetCmd, ctx);
  }

  // Parse command arguments respecting quotes
  const parts: string[] = [];
  const regex = /[^\s"']+|"([^"]*)"|'([^']*)'/g;
  let match;
  while ((match = regex.exec(trimmed)) !== null) {
    parts.push(match[1] || match[2] || match[0]);
  }

  const primaryCmd = parts[0].toLowerCase();
  const args = parts.slice(1);

  // LYNX-STYLE NUMBERED LINKS: a bare number opens that link of the active page
  const bareNumberLink = resolveNumberedLink(ctx, primaryCmd);
  if (bareNumberLink) {
    return processCommand(`goto ${bareNumberLink.href}`, ctx);
  }

  // LYNX-STYLE "FOLLOW LINK": l <n> / l10 / follow <n> / enlace <n>
  const followMatch = /^(?:l|link|follow|enlace|seguir)\s*(\d+)$/i.exec(trimmed);
  if (followMatch) {
    const numbered = resolveNumberedLink(ctx, followMatch[1]);
    if (numbered) {
      return processCommand(`goto ${numbered.href}`, ctx);
    }
    const linkCount = ctx.tabs.find((t) => t.id === ctx.activeTabId)?.links?.length || 0;
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: linkCount
        ? ctx.tc('out.linkMissing', { index: followMatch[1], count: linkCount })
        : ctx.tc('out.noNumberedLinks'),
    };
  }

  if (/^(?:l|link|follow|enlace|seguir)$/i.test(trimmed)) {
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.linkUsage'),
    };
  }

  // 1. HELP / MANUAL
  if (primaryCmd === 'help' || primaryCmd === 'man' || primaryCmd === 'manual') {
    logActivity('INFO', 'CLI', ctx.tc('out.helpQuery', { topic: args.join(' ') || 'general' }));

    if (args[0] === '-i' || args[0] === '--interactive' || primaryCmd === 'manual' || args[0] === 'panel') {
      ctx.openHelp();
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.helpPanel'),
      };
    }

    if (args[0]) {
      const catRes = getCategoryHelp(args[0], ctx);
      if (catRes) {
        return catRes;
      }
      return getSpecificHelp(args[0], ctx);
    }

    // Default: also open interactive help panel so user can click examples directly
    ctx.openHelp();

    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'ascii',
      output: `${formatAsciiBox(ctx.tc('out.manualTitle'))}
${ctx.tc('out.manualBody')}`.trim(),
    };
  }

  // SPANISH NATURAL COMMANDS: HOME, INICIO, IR A, PESTAÑA, EXIT, SALIR, ASISTENTE
  if (primaryCmd === 'whoami') {
    const avatarUrl = '/src/assets/images/retro_terminal_avatar_1794071382863.jpg';
    const profileHtml = `
      <div style="font-family: monospace, sans-serif; padding: 24px; max-width: 700px; margin: 0 auto; color: #10b981; background: #0b0f19; border: 1px solid #10b981; border-radius: 4px;">
        <div style="display: flex; align-items: center; gap: 20px; border-bottom: 1px solid #1e293b; padding-bottom: 16px; margin-bottom: 16px;">
          <img src="${avatarUrl}" alt="Retro Terminal User Avatar" style="width: 96px; height: 96px; border: 2px solid #10b981; border-radius: 50%; object-fit: cover; box-shadow: 0 0 12px rgba(16, 185, 129, 0.4);" />
          <div>
            <div style="font-size: 10px; opacity: 0.7; letter-spacing: 1px;">[TERMINUS SECURE USER PROFILE]</div>
            <h2 style="font-size: 18px; color: #f8fafc; margin: 4px 0;">root@terminus</h2>
            <div style="font-size: 11px; color: #38bdf8;">${ctx.tc('out.profileRole')}</div>
          </div>
        </div>
        <div style="font-size: 12px; line-height: 1.6; color: #cbd5e1;">
          <div>${ctx.tc('out.profileVisual')}</div>
          <div>${ctx.tc('out.profileSession')}</div>
          <div>${ctx.tc('out.profilePermissions')}</div>
          <div>${ctx.tc('out.profileCore')}</div>
        </div>
      </div>
    `;

    ctx.setTabs((prev) =>
      prev.map((t) =>
        t.id === ctx.activeTabId
          ? {
              ...t,
              title: ctx.tc('out.profileTitle'),
              url: 'terminus://profile/whoami',
              displayUrl: 'terminus://profile/whoami',
              content: profileHtml,
              readerText: ctx.tc('out.profileReader'),
            }
          : t
      )
    );

    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.profileDone'),
    };
  }

  if (primaryCmd === 'home' || primaryCmd === 'inicio') {
    // The home page is the start screen of a new tab, not the Terminus Search portal.
    const startUrl = 'about:blank';
    ctx.setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== ctx.activeTabId) return t;
        // Keep back/forward coherent: the start screen becomes the newest entry.
        const history = [...t.history.slice(0, t.historyIndex + 1), startUrl];
        return {
          ...t,
          title: ctx.tc('out.newTabTitle'),
          url: startUrl,
          displayUrl: startUrl,
          isLoading: false,
          statusCode: undefined,
          content: '',
          readerText: '',
          links: [],
          images: [],
          search: undefined,
          latencyMs: undefined,
          sizeBytes: undefined,
          frameable: false,
          history,
          historyIndex: history.length - 1,
        };
      })
    );
    window.dispatchEvent(new Event(HOME_FOCUS_EVENT));
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.homeOpened'),
    };
  }

  if (primaryCmd === 'ir') {
    const urlTarget = args[0] === 'a' ? args.slice(1).join(' ') : args.join(' ');
    if (!urlTarget) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.irUsage'),
      };
    }
    return processCommand(`goto ${urlTarget}`, ctx);
  }

  if (primaryCmd === 'pestana' || primaryCmd === 'pestaña') {
    const sub = (args[0] || 'list').toLowerCase();
    if (/^\d+$/.test(sub)) {
      return processCommand(`tab switch ${sub}`, ctx);
    }
    if (sub === 'nueva' || sub === 'new' || sub === 'crear') {
      return processCommand(`tab new ${args.slice(1).join(' ')}`, ctx);
    }
    if (sub === 'cerrar' || sub === 'close' || sub === 'del') {
      return processCommand(`tab close ${args[1] || ''}`, ctx);
    }
    return processCommand('tab list', ctx);
  }

  if (primaryCmd === 'exit' || primaryCmd === 'salir' || primaryCmd === 'cerrar') {
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.exitSession'),
    };
  }

  if (primaryCmd === 'recargar') {
    return processCommand('reload', ctx);
  }

  if (primaryCmd === 'atras' || primaryCmd === 'atrás') {
    return processCommand('back', ctx);
  }

  if (primaryCmd === 'adelante') {
    return processCommand('forward', ctx);
  }

  // `buscar local …` no es una búsqueda web: lo resuelve el índice más abajo.
  if (primaryCmd === 'buscar' && (args[0] || '').toLowerCase() !== 'local') {
    return processCommand(`search ${args.join(' ')}`, ctx);
  }

  if (primaryCmd === 'limpiar' || primaryCmd === 'cls') {
    ctx.clearTerminal();
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.clearScreen'),
    };
  }

  if (primaryCmd === 'archivos' || primaryCmd === 'explorador') {
    return processCommand('mc', ctx);
  }

  if (primaryCmd === 'monitor' || primaryCmd === 'recursos') {
    return processCommand('top', ctx);
  }

  if (primaryCmd === 'boveda' || primaryCmd === 'bóveda') {
    return processCommand('vault status', ctx);
  }

  if (primaryCmd === 'asistente' || primaryCmd === 'dosy' || primaryCmd === 'ojos') {
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.dosy').trim(),
    };
  }

  // 2. GOTO / BROWSE / OPEN / WEB / LYNX
  if (
    primaryCmd === 'goto' ||
    primaryCmd === 'browse' ||
    primaryCmd === 'open' ||
    primaryCmd === 'web' ||
    primaryCmd === 'lynx' ||
    primaryCmd === 'arachne'
  ) {
    if (!args[0]) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.gotoUsage'),
      };
    }

    // `goto 3` follows the 3rd numbered link of the current page
    if (/^\d+$/.test(args[0])) {
      const numbered = resolveNumberedLink(ctx, args[0]);
      if (numbered) {
        return processCommand(`goto ${numbered.href}`, ctx);
      }
      const linkCount = ctx.tabs.find((t) => t.id === ctx.activeTabId)?.links?.length || 0;
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: linkCount
          ? ctx.tc('out.linkMissing', { index: args[0], count: linkCount })
          : ctx.tc('out.noNumberedLinks'),
      };
    }

    if (isTerminusSearchUrl(args[0])) {
      const searchQuery = getTerminusSearchQuery(args[0]);
      return searchQuery
        ? performWebSearch(searchQuery, ctx, historyOverride)
        : processCommand('home', ctx);
    }

    let targetUrl = args[0];
    if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
      targetUrl = `https://${targetUrl}`;
    }

    logActivity('HTTP', 'BROWSER', `Navegando a: ${targetUrl}`);

    // Update active tab state
    const currentTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
    if (!currentTab) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.noActiveTab') };
    }

    // Set tab loading. With historyOverride (back/forward) the existing history is kept
    // and only the cursor moves, so the target URL is not appended twice.
    ctx.setTabs((prev) =>
      prev.map((t) => {
        if (t.id === ctx.activeTabId) {
          if (historyOverride) {
            return {
              ...t,
              url: targetUrl,
              displayUrl: targetUrl,
              isLoading: true,
              frameable: false,
              historyIndex: historyOverride.historyIndex,
            };
          }
          const newHist = [...t.history.slice(0, t.historyIndex + 1), targetUrl];
          return {
            ...t,
            url: targetUrl,
            displayUrl: targetUrl,
            isLoading: true,
            frameable: false,
            history: newHist,
            historyIndex: newHist.length - 1,
          };
        }
        return t;
      })
    );

    // Fetch via backend proxy for headers, real images, and reader content
    try {
      const startTime = Date.now();
      const proxyRes = await fetch(`/api/proxy?url=${encodeURIComponent(targetUrl)}`);
      const latencyMs = Date.now() - startTime;

      if (proxyRes.ok) {
        const data = await proxyRes.json();
        // Extract plain text for reader mode
        const strippedText = data.body
          ? data.body
              .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
              .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
          : '';

        // Prefer the backend's readable-text extraction: it also covers pages without <p>/<h*> markup
        const readableText = (typeof data.text === 'string' && data.text.trim()) || strippedText;

        const webpageTitle = data.extracted?.title || new URL(targetUrl).hostname;
        const pageImages = data.extracted?.images || [];
        const pageHeadings = data.extracted?.headings || [];
        const pageParagraphs = data.extracted?.paragraphs || (strippedText ? [strippedText.slice(0, 1000)] : []);
        const pageLinks = data.extracted?.links || [];

        ctx.setTabs((prev) =>
          prev.map((t) =>
            t.id === ctx.activeTabId
              ? {
                  ...t,
                  isLoading: false,
                  title: webpageTitle,
                  statusCode: data.status,
                  frameable: data.frameable === true,
                  contentType: data.contentType,
                  content: data.body,
                  readerText: readableText.slice(0, 20000),
                  links: pageLinks,
                  images: pageImages,
                  headers: data.headers,
                  latencyMs,
                  sizeBytes: data.sizeBytes,
                }
              : t
          )
        );

        const webpagePayload: WebpagePayload = {
          url: targetUrl,
          title: webpageTitle,
          text: readableText.slice(0, 12000),
          structuredHtml: data.structuredHtml || '',
          frameable: data.frameable === true,
          statusCode: data.status,
          latencyMs,
          images: pageImages,
          headings: pageHeadings,
          paragraphs: pageParagraphs,
          links: pageLinks,
          summary: ctx.tc('out.pageSummary', {
            status: data.status,
            statusText: data.statusText || 'OK',
            kb: (data.sizeBytes / 1024).toFixed(1),
          }),
        };

        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'webpage',
          webpage: webpagePayload,
          output: ctx.tc('out.pageLoaded', {
            status: data.status,
            statusText: data.statusText || 'OK',
            url: targetUrl,
            kb: (data.sizeBytes / 1024).toFixed(1),
            ms: latencyMs,
            images: pageImages.length,
          }),
        };
      } else {
        // Fallback: direct load in iframe
        ctx.setTabs((prev) =>
          prev.map((t) =>
            t.id === ctx.activeTabId
              ? {
                  ...t,
                  isLoading: false,
                  title: new URL(targetUrl).hostname,
                  statusCode: proxyRes.status >= 400 ? proxyRes.status : 502,
                  content: ctx.tc('out.proxyContent', { url: targetUrl }),
                  latencyMs,
                }
              : t
          )
        );

        const fallbackPayload: WebpagePayload = {
          url: targetUrl,
          title: new URL(targetUrl).hostname,
          statusCode: proxyRes.status >= 400 ? proxyRes.status : 502,
          latencyMs,
          images: [],
          headings: [ctx.tc('out.proxyHeading')],
          paragraphs: [
            ctx.tc('out.proxyExplain', { url: targetUrl, status: proxyRes.status }),
            ctx.tc('out.proxyExplainHint'),
          ],
          links: [{ text: targetUrl, href: targetUrl }],
          summary: ctx.tc('out.proxySummary', { status: proxyRes.status, url: targetUrl }),
        };

        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'webpage',
          webpage: fallbackPayload,
          output: ctx.tc('out.proxyFailed', { status: proxyRes.status, url: targetUrl }),
        };
      }
    } catch {
      // Offline / direct fallback
      ctx.setTabs((prev) =>
        prev.map((t) =>
          t.id === ctx.activeTabId
            ? {
                ...t,
                isLoading: false,
                title: new URL(targetUrl).hostname,
                statusCode: 502,
                content: ctx.tc('out.proxyContentOffline', { url: targetUrl }),
              }
            : t
        )
      );

              const offlinePayload: WebpagePayload = {
          url: targetUrl,
          title: new URL(targetUrl).hostname,
          statusCode: 502,
          latencyMs: 10,
          images: [],
          headings: [ctx.tc('out.proxyHeading')],
          paragraphs: [ctx.tc('out.proxyOfflineParagraph', { url: targetUrl })],
          links: [{ text: targetUrl, href: targetUrl }],
          summary: ctx.tc('out.proxySummary', { status: 502, url: targetUrl }),
      };

      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'webpage',
        webpage: offlinePayload,
        output: ctx.tc('out.proxyFailed', { status: 502, url: targetUrl }),
      };
    }
  }

  // Echo: documented in help and used by the built-in scripts
  if (primaryCmd === 'echo' || primaryCmd === 'print') {
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: args.join(' '),
    };
  }

  // 3a. ÍNDICE LOCAL: indexar <url> y buscar local <consulta>
  if (primaryCmd === 'indexar' || primaryCmd === 'index') {
    return performIndexCommand(args, ctx);
  }
  if (primaryCmd === 'buscar' && (args[0] || '').toLowerCase() === 'local') {
    return performIndexLocalSearch(args.slice(1).join(' '), ctx);
  }

  // 3. SEARCH / BUSCAR (REAL SEARCH ENGINE INTEGRATION)
  if (primaryCmd === 'search' || primaryCmd === 'buscar' || primaryCmd === 'google' || primaryCmd === 'ddg') {
    const query = args.join(' ');
    if (!query) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
              output: ctx.tc('out.searchUsage'),
      };
    }
    return performWebSearch(query, ctx);
  }

  // NOTIFY (INTEGRATED BROWSER & TERMINAL NOTIFICATIONS)
  if (primaryCmd === 'notify' || primaryCmd === 'notificaciones' || primaryCmd === 'alertas') {
    const sub = (args[0] || 'status').toLowerCase();

    if (sub === 'enable' || sub === 'on' || sub === 'activar' || sub === 'permiso') {
      try {
        // El permiso se consulta de inmediato: la petición nativa puede quedarse pendiente
        // cuando el navegador ya lo bloqueó, y el flujo de la terminal no debe esperar.
        const perm = notificationManager.getPermission();
        if (perm === 'default') {
          notificationManager.requestPermission().catch(() => undefined);
        }
        const detail =
          perm === 'granted'
            ? ctx.tc('out.notifyEnabled')
            : perm === 'denied'
              ? ctx.tc('out.notifyDenied')
              : ctx.tc('out.notifyPending');
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'system',
          output: ctx.tc('out.notifyStatus', { permission: perm.toUpperCase(), detail }),
        };
      } catch (err: any) {
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'stderr',
          output: ctx.tc('out.notifyError', { message: err.message }),
        };
      }
    }

    if (sub === 'test' || sub === 'prueba') {
      const testType = (args[1] || 'script').toLowerCase();
      if (testType === 'anomaly' || testType === 'anomalia') {
        const notif = notificationManager.dispatch({
          title: ctx.tc('out.anomalyTitle'),
          body: ctx.tc('out.anomalyBody'),
          category: 'anomaly',
          severity: 'critical',
          actionText: ctx.tc('out.anomalyAction'),
          actionCommand: 'top',
        });
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'notification',
          notification: notif,
          output: ctx.tc('out.anomalyOutput'),
        };
      } else {
        const notif = notificationManager.dispatch({
          title: ctx.tc('out.scriptTitle'),
          body: ctx.tc('out.scriptBody'),
          category: 'script',
          severity: 'success',
          actionText: ctx.tc('out.scriptAction'),
          actionCommand: 'vault status',
        });
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'notification',
          notification: notif,
          output: ctx.tc('out.scriptOutput'),
        };
      }
    }

    const currentPerm = notificationManager.getPermission();
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: `
[SISTEMA DE NOTIFICACIONES TERMINUS]
Estado de permisos del navegador: ${currentPerm.toUpperCase()}
Integración: Terminal CLI + W3C Web Notifications API + Sintetizador 8-bits

Comandos:
  • notify on           : Solicitar permiso al navegador para alertas emergentes
  • notify test script  : Probar notificación de script finalizado
  • notify test anomaly : Probar alerta de anomalía de sistema (sonido de alarma)
      `.trim(),
    };
  }

  // VOICE / ENTRADA DE VOZ (WEB SPEECH API)
  if (primaryCmd === 'voice' || primaryCmd === 'voz' || primaryCmd === 'dictar' || primaryCmd === 'mic' || primaryCmd === 'hablar') {
    const supported = isSpeechRecognitionSupported();
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: `
[SISTEMA DE ENTRADA DE VOZ · WEB SPEECH API]
Compatibilidad: ${supported ? 'COMPATIBLE [DISPONIBLE]' : 'NO DISPONIBLE EN ESTE NAVEGADOR'}
Atajo de teclado: [Ctrl + M] o pulse el icono de micrófono en la barra inferior.

Comandos de voz recomendados:
  • "inicio" / "home"          → Navega a la pantalla de inicio
  • "ir a <url>"               → Visita una página web (ej. "ir a wikipedia punto org")
  • "buscar <consulta>"        → Búsqueda web automática
  • "listar archivos" / "ls"   → Muestra archivos y carpetas clicables
  • "workspace"                → Abre el código fuente local
  • "norton commander" / "mc"  → Abre el gestor de archivos
  • "monitor" / "top"          → Abre el monitor de recursos
  • "pestaña 1" / "pestaña 2"  → Alterna entre pestañas
  • "ejecutar python"          → Ejecuta cálculo matemático en tiempo real
  • "bóveda"                   → Muestra estado de cifrado AES-256
  • "limpiar"                  → Limpia la pantalla de la terminal
  • O hable cualquier texto    → Se buscará automáticamente en la web
      `.trim(),
    };
  }

  // 4. CURL / FETCH, resumir, idioma y traducir (en commandProcessor/networkText)
  const networkTextResult = await runNetworkTextCommand(primaryCmd, args, ctx, handlerDeps);
  if (networkTextResult) return networkTextResult;

  // 5. READER MODE
  if (primaryCmd === 'reader') {
    const currentTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
    if (!currentTab || !currentTab.url || currentTab.url === 'about:blank') {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.noPageForReader'),
      };
    }

    let rawHtml = currentTab.content || currentTab.readerText || '';
    let cleanText = rawHtml
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
      .replace(/<nav\b[^<]*(?:(?!<\/nav>)<[^<]*)*<\/nav>/gi, '')
      .replace(/<footer\b[^<]*(?:(?!<\/footer>)<[^<]*)*<\/footer>/gi, '')
      .replace(/<header\b[^<]*(?:(?!<\/header>)<[^<]*)*<\/header>/gi, '')
      .replace(/<aside\b[^<]*(?:(?!<\/aside>)<[^<]*)*<\/aside>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();

    // Keep the backend's multi-line readable extraction when it is richer than the collapsed HTML text
    const extractedLines = (currentTab.readerText || '').split('\n').filter((line) => line.trim()).length;
    if (extractedLines > 3) {
      cleanText = currentTab.readerText || cleanText;
    }

    // El extractor principal descarta menús, cabeceras y pies; se prefiere
    // cuando aporta al menos la mitad del texto que ya teníamos.
    if (/<[a-z][\s\S]*>/i.test(rawHtml)) {
      const mainContent = extractMainContent(rawHtml);
      if (mainContent.length > cleanText.length * 0.5) cleanText = mainContent;
    }

    if (!cleanText) {
      cleanText = currentTab.readerText || ctx.tc('out.noCleanText');
    }

    ctx.setTabs((prev) =>
      prev.map((t) =>
        t.id === ctx.activeTabId
          ? { ...t, readerText: cleanText }
          : t
      )
    );

    const guess = detectLanguage(cleanText);
    const summary = cleanText.length > 240 ? summarizeText(cleanText, 3) : '';

    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output:
        ctx.tc('out.readerActivated', {
          title: currentTab.title || currentTab.url,
          text: cleanText.slice(0, 800),
          truncated: cleanText.length > 800 ? ctx.tc('out.readerTruncated') : '',
        }) +
        ctx.tc('out.readerLanguage', {
          language: guess.name,
          code: guess.code.toUpperCase(),
          confidence: Math.round(guess.confidence * 100),
        }) +
        (summary ? ctx.tc('out.readerSummary', { summary }) : ''),
    };
  }

  // 6. SOURCE (DOM INSPECT)
  if (primaryCmd === 'source' || primaryCmd === 'inspect') {
    const currentTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
    if (!currentTab || !currentTab.url || currentTab.url === 'about:blank') {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.noPageForDom'),
      };
    }

    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: ctx.tc('out.sourceHeader', {
        url: currentTab.url,
        source: (currentTab.content || '').slice(0, 1500),
      }),
    };
  }

  // 7. TAB MANAGEMENT (NEW, CLOSE, SWITCH, LIST)
  if (primaryCmd === 'tab') {
    const subCmd = (args[0] || 'list').toLowerCase();

    if (subCmd === 'new') {
      const kindArg = (args[1] || '').toLowerCase();
      const isKindArg = ['web', 'terminal', 'term', 'tty'].includes(kindArg);
      const kind: TabKind = ['terminal', 'term', 'tty'].includes(kindArg) ? 'terminal' : 'web';
      const initialUrl = (isKindArg ? args[2] : args[1]) || 'about:blank';
      const newId = `tab_${Date.now()}`;
      const newTab: BrowserTab = {
        id: newId,
        kind,
        title: kind === 'terminal' ? 'Terminal' : initialUrl === 'about:blank' ? 'Nueva Pestaña' : initialUrl,
        url: initialUrl,
        displayUrl: initialUrl,
        isLoading: false,
        content: '',
        history: [initialUrl],
        historyIndex: 0,
      };

      const nextTabs = [...ctx.tabs, newTab];
      ctx.setTabs(nextTabs);
      ctx.setActiveTabId(newId);
      logActivity('INFO', 'TABS', ctx.tc('out.newTabCreated', { kind, id: newId }));

      if (kind === 'web' && initialUrl !== 'about:blank') {
        // `setTabs` y `setActiveTabId` son asíncronos: sin pasarle la lista y la
        // pestaña activa nuevas, `goto` navega la pestaña que estaba delante.
        return processCommand(`goto ${initialUrl}`, {
          ...ctx,
          tabs: nextTabs,
          activeTabId: newId,
        });
      }

      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.newTabOpened', {
          kind: kind === 'terminal' ? ctx.tc('out.kindTerminal') : 'web',
          n: ctx.tabs.length + 1,
          id: newId,
        }),
      };
    }

    if (subCmd === 'close') {
      if (ctx.tabs.length <= 1) {
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'stderr',
          output: ctx.tc('out.cannotCloseLastTab'),
        };
      }

      const tabToClose = args[1] ? args[1] : ctx.activeTabId;
      const filtered = ctx.tabs.filter((t) => t.id !== tabToClose);
      ctx.setTabs(filtered);
      ctx.setActiveTabId(filtered[filtered.length - 1].id);
      logActivity('INFO', 'TABS', ctx.tc('out.tabClosedLog', { id: tabToClose }));

      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.tabClosed', { id: tabToClose }),
      };
    }

    if (subCmd === 'switch') {
      const index = parseInt(args[1], 10);
      if (isNaN(index) || index < 1 || index > ctx.tabs.length) {
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'stderr',
          output: ctx.tc('out.tabIndexInvalid', { max: ctx.tabs.length }),
        };
      }
      const targetTab = ctx.tabs[index - 1];
      ctx.setActiveTabId(targetTab.id);

      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.tabSwitched', { index, title: targetTab.title || targetTab.url }),
      };
    }

    // Default: tab list
    const tabList = ctx.tabs
      .map(
        (t, idx) =>
          `  [${idx + 1}] ${t.id === ctx.activeTabId ? '▶ ' : '  '}[${t.kind === 'terminal' ? 'TERM' : 'WEB'}] "${
            t.title || ctx.tc('out.blankTab')
          }" — ${t.url} ${t.statusCode ? `(HTTP ${t.statusCode})` : ''}`
      )
      .join('\n');

    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: ctx.tc('out.tabList', { count: ctx.tabs.length, list: tabList }),
    };
  }

  // 8. BACK, FORWARD, RELOAD
  if (primaryCmd === 'back') {
    const curTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
    if (!curTab || curTab.historyIndex <= 0) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.noPreviousPage') };
    }
    const prevUrl = curTab.history[curTab.historyIndex - 1];

    if (prevUrl === 'about:blank') {
      ctx.setTabs((prev) =>
        prev.map((t) =>
          t.id === ctx.activeTabId
            ? {
                ...t,
                url: 'about:blank',
                displayUrl: 'about:blank',
                isLoading: false,
                title: ctx.tc('out.newTab'),
                content: '',
                readerText: '',
                statusCode: undefined,
                latencyMs: undefined,
                sizeBytes: undefined,
                historyIndex: curTab.historyIndex - 1,
              }
            : t
        )
      );
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.backTo', { url: 'about:blank' }),
      };
    }

    // Reload the previous entry so the pane shows that page, not the one we left
    const pageLog = await processCommand(`goto ${prevUrl}`, ctx, {
      historyIndex: curTab.historyIndex - 1,
    });
    return {
      ...pageLog,
      id: `cmd_${Date.now()}`,
      output: `${ctx.tc('out.backTo', { url: prevUrl })}\n${pageLog.output || ''}`.trim(),
    };
  }

  if (primaryCmd === 'forward') {
    const curTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
    if (!curTab || curTab.historyIndex >= curTab.history.length - 1) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.noNextPage') };
    }
    const nextUrl = curTab.history[curTab.historyIndex + 1];

    if (nextUrl === 'about:blank') {
      ctx.setTabs((prev) =>
        prev.map((t) =>
          t.id === ctx.activeTabId
            ? {
                ...t,
                url: 'about:blank',
                displayUrl: 'about:blank',
                isLoading: false,
                title: ctx.tc('out.newTab'),
                content: '',
                readerText: '',
                statusCode: undefined,
                latencyMs: undefined,
                sizeBytes: undefined,
                historyIndex: curTab.historyIndex + 1,
              }
            : t
        )
      );
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.forwardTo', { url: 'about:blank' }),
      };
    }

    // Reload the next entry so the pane shows that page, not the one we left
    const pageLog = await processCommand(`goto ${nextUrl}`, ctx, {
      historyIndex: curTab.historyIndex + 1,
    });
    return {
      ...pageLog,
      id: `cmd_${Date.now()}`,
      output: `${ctx.tc('out.forwardTo', { url: nextUrl })}\n${pageLog.output || ''}`.trim(),
    };
  }

  if (primaryCmd === 'reload') {
    const curTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
    if (!curTab || !curTab.url || curTab.url === 'about:blank') {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.nothingToReload') };
    }
    if (isTerminusSearchUrl(curTab.url)) {
      const searchQuery = getTerminusSearchQuery(curTab.url);
      return searchQuery
        ? performWebSearch(searchQuery, ctx, { historyIndex: curTab.historyIndex })
        : processCommand('home', ctx);
    }
    return processCommand(`goto ${curTab.url}`, ctx);
  }

  // 9. BOOKMARKS
  if (primaryCmd === 'bookmark' || primaryCmd === 'bookmarks') {
    const sub = (args[0] || 'list').toLowerCase();
    if (sub === 'add') {
      const title = args[1] || ctx.tc('out.bookmarkUntitled');
      const url = args[2] || ctx.tabs.find((t) => t.id === ctx.activeTabId)?.url || 'https://example.com';
      const newBm: Bookmark = {
        id: `bm_${Date.now()}`,
        title,
        url,
        tags: ['web', 'cifrado'],
        createdAt: new Date().toISOString().split('T')[0],
      };
      ctx.setBookmarks((prev) => [...prev, newBm]);
      logActivity('SEC', 'VAULT', ctx.tc('out.bookmarkAddedLog', { title }));
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.bookmarkSaved', { title, url }),
      };
    }

    if (sub === 'del' || sub === 'remove') {
      const id = args[1];
      ctx.setBookmarks((prev) => prev.filter((b) => b.id !== id && b.title !== id));
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.bookmarkRemoved'),
      };
    }

    // List
    const bms = ctx.bookmarks
      .map((b) => `  • [${b.id}] "${b.title}" -> ${b.url} (${b.createdAt})`)
      .join('\n');
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: ctx.tc('out.bookmarkList', {
        count: ctx.bookmarks.length,
        list: bms || ctx.tc('out.bookmarkEmpty'),
      }),
    };
  }

  // 10. HISTORY (PERSISTENT COMMAND HISTORY VIA LOCALSTORAGE)
  if (primaryCmd === 'history' || primaryCmd === 'historial') {
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'clear' || sub === '--clear' || sub === '-c' || sub === 'purge' || sub === 'limpiar') {
      clearPersistedCommandHistory();
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.historyCleared'),
      };
    }

    const histList = getPersistedCommandHistory();

    if (histList.length === 0) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        output: ctx.tc('out.historyEmptyStorage'),
      };
    }

    // Optional filter: history search <term> or history <term>
    const filterQuery =
      sub === 'search' || sub === 'buscar'
        ? args.slice(1).join(' ').toLowerCase()
        : sub && !/^\d+$/.test(sub)
        ? args.join(' ').toLowerCase()
        : '';

    const indexed = histList
      .map((cmd, idx) => ({ index: idx + 1, cmd }))
      .filter((entry) => !filterQuery || entry.cmd.toLowerCase().includes(filterQuery));

    if (indexed.length === 0) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        output: ctx.tc('out.historyNoMatch', { filter: filterQuery }),
      };
    }

    const recentSlice = indexed.slice(-30);
    const lines = recentSlice
      .map((entry) => `  ${entry.index.toString().padStart(3, ' ')}  ${entry.cmd}`)
      .join('\n');

    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: ctx.tc('out.historyList', { count: histList.length, lines }),
    };
  }

  // 10. PYTHON EXECUTION IN REAL TIME
  if (primaryCmd === 'python' || primaryCmd === 'python3' || primaryCmd === 'py') {
    let pyCode = '';
    let scriptFileName = '';

    if (args[0] === '-c' && args[1]) {
      pyCode = args.slice(1).join(' ');
    } else if (args[0] && (args[0].endsWith('.py') || !args[0].includes('('))) {
      // Check if it's a file in currentPath
      scriptFileName = args[0];
      const curPath = ctx.currentPath || '/home/user';
      const curFiles = ctx.fileSystem[curPath] || [];
      const matched = curFiles.find((f) => f.name.toLowerCase() === scriptFileName.toLowerCase());

      if (matched && matched.content) {
        pyCode = matched.content;
      } else if (curPath.startsWith('/workspace')) {
        // Try reading directly from workspace backend
        try {
          const relPath = curPath === '/workspace' ? scriptFileName : `${curPath.replace('/workspace/', '')}/${scriptFileName}`;
          const wsFile = await readWorkspaceFile(relPath);
          pyCode = wsFile.content;
        } catch {}
      }
    }

    if (!pyCode) {
      pyCode = args.join(' ');
    }

    if (!pyCode) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        output: ctx.tc('out.pythonBanner'),
      };
    }

    logActivity('SYS', 'PYTHON', `Ejecutando ${scriptFileName ? `archivo ${scriptFileName}` : 'snippet Python'}`);
    const execRes = await runPythonCode(pyCode);
    if (execRes.exitCode === 0) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        output: execRes.stdout,
      };
    } else {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: execRes.stderr,
      };
    }
  }

  // 11. BASH EXECUTION
  if (primaryCmd === 'bash') {
    const script = args[0] === '-c' ? args.slice(1).join(' ') : args.join(' ');
    if (!script) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stdout', output: 'GNU bash, version 5.2.21-release (x86_64-pc-terminus)\nUso: bash -c "<comandos>"' };
    }
    // Run subcommands sequentially
    const subCommands = script.split(/&&|;/).map((s) => s.trim()).filter(Boolean);
    let cumulative = '';
    for (const sub of subCommands) {
      const res = await processCommand(sub, ctx);
      cumulative += `${res.output}\n`;
    }
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: cumulative.trim(),
    };
  }

  // 12. MS-DOS / BASH FILE SYSTEM COMMANDS: LS, DIR, CAT, TYPE, PWD, CD, MKDIR, TOUCH, RM, MC
  if (primaryCmd === 'ls' || primaryCmd === 'dir') {
    const curPath = ctx.currentPath || '/home/user';
    const isDos = primaryCmd === 'dir';

    // Under /workspace the listing is refreshed from the real local disk on every ls
    let files = ctx.fileSystem[curPath] || [];
    if (curPath === WORKSPACE_ROOT_PATH || curPath.startsWith(`${WORKSPACE_ROOT_PATH}/`)) {
      try {
        files = await loadWorkspaceDirectory(ctx, curPath);
      } catch (err: any) {
        return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: `ls: ${err.message}` };
      }
    }

    const interactiveFiles = files.map((f) => ({
      name: f.name,
      type: f.type,
      action:
        f.type === 'dir'
          ? `cd ${f.name}`
          : f.name.endsWith('.py')
          ? `python ${f.name}`
          : f.name.endsWith('.sh')
          ? `bash -c "cat ${f.name}"`
          : `cat ${f.name}`,
    }));

    if (isDos) {
      const dirLines = files
        .map((f) => {
          const typeStr = f.type === 'dir' ? '<DIR>         ' : `${(f.size || f.content?.length || 0).toString().padStart(8, ' ')} bytes`;
          return `${(f.updatedAt || '07-11-2026').padEnd(16, ' ')} ${typeStr}  ${f.name.toUpperCase()}`;
        })
        .join('\n');

      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        interactiveFiles,
        output: [
          ctx.tc('out.dosVolume'),
          ctx.tc('out.dosDir', { path: curPath.replace(/\//g, '\\').toUpperCase() }),
          '',
          '.                <DIR>          07-11-2026  00:00',
          '..               <DIR>          07-11-2026  00:00',
          dirLines || `               ${ctx.tc('out.emptyDir')}`,
          `               ${ctx.tc('out.dosFiles', { n: files.filter((f) => f.type === 'file').length })}`,
          `               ${ctx.tc('out.dosFolders', { n: files.filter((f) => f.type === 'dir').length })}`,
        ]
          .join('\n')
          .trim(),
      };
    } else {
      const lsOutput = files
        .map((f) => (f.type === 'dir' ? `[DIR] ${f.name}/` : f.name))
        .join('    ');
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        interactiveFiles,
        output: `${curPath}:\n${lsOutput || ctx.tc('out.emptyDir')}`,
      };
    }
  }

  // CD (CHANGE DIRECTORY)
  if (primaryCmd === 'cd') {
    const target = args[0] || '/home/user';
    const curPath = ctx.currentPath || '/home/user';

    // Collapse "..", "." and absolute/relative targets into one absolute virtual path
    const absTarget = normalizeVirtualPath(target.startsWith('/') ? target : `${curPath}/${target}`);

    // The real local disk lives under /workspace, so subdirectories load straight from the server
    if (absTarget === WORKSPACE_ROOT_PATH || absTarget.startsWith(`${WORKSPACE_ROOT_PATH}/`)) {
      try {
        const files = await loadWorkspaceDirectory(ctx, absTarget);
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'system',
          interactiveFiles: files.map(workspaceInteractiveFile),
          output: ctx.tc('out.cwdLocalDisk', { path: absTarget, n: files.length }),
        };
      } catch (err: any) {
        return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.cdError', { message: err.message }) };
      }
    }

    if (absTarget === '/' || absTarget === '/home' || absTarget === '/home/user') {
      ctx.setCurrentPath(absTarget);
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.cwd', { path: absTarget }),
      };
    }

    if (ctx.fileSystem[absTarget] !== undefined) {
      ctx.setCurrentPath(absTarget);
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.changedDir', { path: absTarget }),
      };
    }

    // Check if item exists in current directory as a dir
    const curFiles = ctx.fileSystem[curPath] || [];
    const matchedDir = curFiles.find((f) => f.type === 'dir' && f.name.toLowerCase() === target.toLowerCase());
    if (matchedDir) {
      const nextP = curPath === '/' ? `/${matchedDir.name}` : `${curPath}/${matchedDir.name}`;

      // Native mounted folders only contain a handle for their subdirectories.
      // Read the target handle on demand so nested local files are actually listed.
      if (matchedDir.handle?.kind === 'directory') {
        try {
          const nativeFiles = toVirtualFiles(await readNativeDirectory(matchedDir.handle));
          ctx.setFileSystem((prev) => ({ ...prev, [nextP]: nativeFiles }));
          ctx.setCurrentPath(nextP);
          return {
            id: `cmd_${Date.now()}`,
            timestamp,
            type: 'system',
            interactiveFiles: nativeFiles.map(workspaceInteractiveFile),
            output: ctx.tc('out.cwdLocalFolder', { path: nextP, n: nativeFiles.length }),
          };
        } catch (err: any) {
          return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.cdError', { message: err.message }) };
        }
      }

      ctx.setCurrentPath(nextP);
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.changedDir', { path: nextP }),
      };
    }

    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.cdMissing', { target, path: curPath }),
    };
  }

  // PWD
  if (primaryCmd === 'pwd') {
    return { id: `cmd_${Date.now()}`, timestamp, type: 'stdout', output: ctx.currentPath || '/home/user' };
  }

  // MKDIR
  if (primaryCmd === 'mkdir') {
    const dirName = args[0];
    if (!dirName) return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: 'Uso: mkdir <nombre_directorio>' };
    const curPath = ctx.currentPath || '/home/user';
    const newDirPath = curPath === '/' ? `/${dirName}` : `${curPath}/${dirName}`;

    ctx.setFileSystem((prev) => {
      const curList = prev[curPath] || [];
      const updatedCur = [...curList, { name: dirName, type: 'dir' as const, updatedAt: '07-11-2026' }];
      return {
        ...prev,
        [curPath]: updatedCur,
        [newDirPath]: prev[newDirPath] || [],
      };
    });

    return { id: `cmd_${Date.now()}`, timestamp, type: 'system', output: `${ctx.tc('out.mkdirOk', { name: dirName })}` };
  }

  // TOUCH
  if (primaryCmd === 'touch') {
    const fileName = args[0];
    if (!fileName) return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: 'Uso: touch <nombre_archivo>' };
    const curPath = ctx.currentPath || '/home/user';

    ctx.setFileSystem((prev) => {
      const curList = prev[curPath] || [];
      if (curList.some((f) => f.name === fileName)) return prev;
      return {
        ...prev,
        [curPath]: [...curList, { name: fileName, type: 'file' as const, content: '', size: 0, updatedAt: '07-11-2026' }],
      };
    });

    return { id: `cmd_${Date.now()}`, timestamp, type: 'system', output: `[✓] Archivo "${fileName}" creado.` };
  }

  // RM (REMOVE)
  if (primaryCmd === 'rm' || primaryCmd === 'del') {
    const targetName = args[0];
    if (!targetName) return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: 'Uso: rm <nombre_archivo_o_directorio>' };
    const curPath = ctx.currentPath || '/home/user';

    ctx.setFileSystem((prev) => {
      const curList = prev[curPath] || [];
      return {
        ...prev,
        [curPath]: curList.filter((f) => f.name !== targetName),
      };
    });

    return { id: `cmd_${Date.now()}`, timestamp, type: 'system', output: `${ctx.tc('out.rmOk', { name: targetName })}` };
  }

  // MC / FILES / EXPLORER (INTERACTIVE FILE COMMANDER)
  if (primaryCmd === 'mc' || primaryCmd === 'files' || primaryCmd === 'explorer' || primaryCmd === 'fman') {
    ctx.openFileExplorer();
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.fileExplorer'),
    };
  }

  // CAT / TYPE
  if (primaryCmd === 'cat' || primaryCmd === 'type') {
    const filename = args[0];
    if (!filename) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.catUsage') };
    }
    const curPath = ctx.currentPath || '/home/user';
    const files = ctx.fileSystem[curPath] || [];
    const file = files.find((f) => f.name.toLowerCase() === filename.toLowerCase());

    if (file && file.content !== undefined) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        interactiveFiles: [
          {
            name: file.name,
            type: file.type,
            action: file.name.endsWith('.py') ? `python ${file.name}` : `cat ${file.name}`,
            description: 'Volver a ver o ejecutar',
          },
        ],
        output: file.content || ctx.tc('out.emptyFile'),
      };
    }

    // If in /workspace or relative workspace file, fetch from server local filesystem
    if (curPath.startsWith('/workspace') || filename.startsWith('/workspace') || filename.startsWith('./')) {
      try {
        const cleanPath = filename.replace(/^\/workspace\/?/, '');
        const wsFile = await readWorkspaceFile(cleanPath);
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'stdout',
          interactiveFiles: [
            {
              name: wsFile.path,
              type: 'file',
              action: wsFile.path.endsWith('.py') ? `python ${wsFile.path}` : `cat ${wsFile.path}`,
            },
          ],
          output: `=== ARCHIVO LOCAL [${wsFile.path}] (${wsFile.size} bytes) ===\n${wsFile.content}`,
        };
      } catch (err: any) {
        return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: `cat: ${filename}: ${err.message}` };
      }
    }

    if (!file) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: `${ctx.tc('out.catMissing', { file: filename, path: curPath })}` };
    }
    return { id: `cmd_${Date.now()}`, timestamp, type: 'stdout', output: file.content || ctx.tc('out.emptyFile') };
  }

  // FS / LOCALFS (en commandProcessor/fsCommands)
  const fsResult = await runFsCommand(primaryCmd, args, ctx, handlerDeps);
  if (fsResult) return fsResult;

  // 13-15. Monitor, red simulada, extensiones y utilidades (en commandProcessor/systemCommands)
  const systemResult = await runSystemCommand(primaryCmd, args, ctx, handlerDeps);
  if (systemResult) return systemResult;

  // 16. SCRIPTS AUTOMATION
  if (primaryCmd === 'script') {
    const sub = (args[0] || 'list').toLowerCase();
    if (sub === 'list') {
      ctx.openScripts();
      const list = ctx.scripts.map((s) => ctx.tc('out.scriptSteps', { name: s.name, n: s.steps.length })).join('\n');
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        output: ctx.tc('out.scriptList', { list }),
      };
    }
    if (sub === 'run') {
      const name = args.slice(1).join(' ');
      const found = ctx.scripts.find((s) => s.name.toLowerCase() === name.toLowerCase() || s.id === name);
      if (!found) {
        return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.scriptNotFound', { name }) };
      }
      ctx.runAutomatedScript(found);
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.scriptStarting', { name: found.name }),
      };
    }
  }

  // 17. KEYBINDINGS
  if (primaryCmd === 'binds' || primaryCmd === 'shortcuts') {
    ctx.openShortcuts();
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.shortcutsDeploy'),
    };
  }

  // 18. SECURITY, VAULT & MFA
  if (primaryCmd === 'vault' || primaryCmd === 'security' || primaryCmd === 'mfa') {
    ctx.openSecurity();
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.securityCenter'),
    };
  }

  // 19. ACTIVITY LOGS & EXPORT
  if (primaryCmd === 'log') {
    if (args[0] === 'export') {
      const format = args[1] === '--txt' ? 'txt' : 'json';
      ctx.exportLogs(format);
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.logExporting', { format: format.toUpperCase() }),
      };
    }
    const recent = ctx.activityLogs.slice(-10).map((l) => `  [${l.timestamp.split('T')[1].slice(0, 8)}] [${l.level}] ${l.module}: ${l.message}`).join('\n');
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: ctx.tc('out.activityLogs', { recent: recent || ctx.tc('out.logEmpty') }),
    };
  }

  // 20. THEME, SOUND, VIEW TOGGLES
  if (primaryCmd === 'bw' || (primaryCmd === 'blanco' && args[0]?.toLowerCase() === 'y' && args[1]?.toLowerCase() === 'negro')) {
    ctx.setCurrentThemeId('black-and-white');
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.themeBw'),
    };
  }

  if (primaryCmd === 'theme' || primaryCmd === 'tema') {
    const tName = args.join('-').toLowerCase();
    const map: Record<string, ThemeId> = {
      green: 'monochrome-green',
      verde: 'monochrome-green',
      amber: 'amber-crt',
      ambar: 'amber-crt',
      cyberpunk: 'cyberpunk-obsidian',
      retro: 'retro-futurista',
      retrofuturista: 'retro-futurista',
      'retro-futurista': 'retro-futurista',
      orbit: 'retro-futurista',
      orbita: 'retro-futurista',
      'órbita': 'retro-futurista',
      solar: 'retro-futurista',
      '2086': 'retro-futurista',
      dos: 'ms-dos',
      matrix: 'matrix-dark',
      bw: 'black-and-white',
      mono: 'black-and-white',
      monocromo: 'black-and-white',
      'blanco-y-negro': 'black-and-white',
      'black-and-white': 'black-and-white',
    };
    if (tName && map[tName]) {
      ctx.setCurrentThemeId(map[tName]);
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.themeChanged', {
          name: themeName(ctx.locale, map[tName]),
          id: map[tName],
        }),
      };
    }
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.themeUsage'),
    };
  }

  if (primaryCmd === 'sound') {
    const state = args[0]?.toLowerCase();
    if (state === 'on') {
      ctx.setIsMuted(false);
      return { id: `cmd_${Date.now()}`, timestamp, type: 'system', output: ctx.tc('out.soundOn') };
    }
    if (state === 'off') {
      ctx.setIsMuted(true);
      return { id: `cmd_${Date.now()}`, timestamp, type: 'system', output: ctx.tc('out.soundOff') };
    }
    return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: 'Uso: sound <on|off>' };
  }

  // Internal Terminus pages can also be pasted into the address bar.
  if (isTerminusSearchUrl(trimmed)) {
    const searchQuery = getTerminusSearchQuery(trimmed);
    return searchQuery ? performWebSearch(searchQuery, ctx) : processCommand('home', ctx);
  }

  // If command not recognized:
  // 1. Check popular domain shortcuts (e.g. "google" -> "https://www.google.com")
  const popularDomains: Record<string, string> = {
    google: 'https://www.google.com',
    github: 'https://github.com',
    wikipedia: 'https://es.wikipedia.org',
    youtube: 'https://www.youtube.com',
    reddit: 'https://www.reddit.com',
    stackoverflow: 'https://stackoverflow.com',
    yahoo: 'https://www.yahoo.com',
    bing: 'https://www.bing.com',
    duckduckgo: 'https://duckduckgo.com',
    hacker: 'https://news.ycombinator.com',
  };

  if (popularDomains[primaryCmd]) {
    return processCommand(`goto ${popularDomains[primaryCmd]}`, ctx);
  }

  // 2. If it's a domain/URL (e.g. example.com, google.com, https://...)
  if ((primaryCmd.includes('.') && !primaryCmd.includes(' ')) || primaryCmd.startsWith('http')) {
    return processCommand(`goto ${primaryCmd}`, ctx);
  }

  // 3. Otherwise, behave like a normal web browser: search the web!
  return performWebSearch(rawCommand, ctx);
}

