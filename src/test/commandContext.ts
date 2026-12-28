import { vi } from 'vitest';
import type { BrowserTab } from '../types';
import type { CommandContext } from '../utils/commandProcessor/types';
import { translateConsole } from '../i18n';

export const makeTab = (overrides: Record<string, unknown> = {}): BrowserTab =>
  ({
    id: 'tab_1',
    kind: 'web',
    title: 'Inicio',
    url: 'about:blank',
    displayUrl: 'about:blank',
    history: ['about:blank'],
    historyIndex: 0,
    isLoading: false,
    content: '',
    readerText: '',
    links: [],
    images: [],
    ...overrides,
  }) as unknown as BrowserTab;

export interface CommandHarness {
  ctx: CommandContext;
  state: Record<string, any>;
  calls: Record<string, ReturnType<typeof vi.fn>>;
  tab: () => BrowserTab;
  activeTab: () => BrowserTab | undefined;
}

/**
 * Contexto de comandos con estado mutable real, para que `setTabs`, `setFileSystem`
 * y compañía se comporten como en la aplicación y no como no-ops.
 */
export function makeCommandContext(overrides: Record<string, unknown> = {}): CommandHarness {
  const initialTab = makeTab();
  const state: Record<string, any> = {
    locale: 'es',
    tabs: [initialTab],
    activeTabId: initialTab.id,
    currentThemeId: 'retro-futurista',
    crtEnabled: false,
    isMuted: false,
    bookmarks: [],
    scripts: [],
    extensions: [],
    keybindings: [],
    security: {
      mfaEnabled: false,
      mfaVerified: false,
      vaultLocked: true,
      integrityChecksum: '',
    },
    metrics: {},
    activityLogs: [],
    currentPath: '/home/user',
    fileSystem: {},
    ...overrides,
  };

  const calls: Record<string, ReturnType<typeof vi.fn>> = {
    openMonitor: vi.fn(),
    openSecurity: vi.fn(),
    openScripts: vi.fn(),
    openShortcuts: vi.fn(),
    openExtensions: vi.fn(),
    openHelp: vi.fn(),
    openFileExplorer: vi.fn(),
    clearTerminal: vi.fn(),
    exportLogs: vi.fn(),
    runAutomatedScript: vi.fn(),
    onNativeMountSaved: vi.fn(),
  };

  const setList =
    (key: string) =>
    (next: unknown) => {
      state[key] = typeof next === 'function' ? (next as (prev: any) => any)(state[key]) : next;
    };
  const setValue = (key: string) => (next: unknown) => {
    state[key] = next;
  };

  const setters: Record<string, (next: unknown) => void> = {
    setTabs: setList('tabs'),
    setBookmarks: setList('bookmarks'),
    setScripts: setList('scripts'),
    setExtensions: setList('extensions'),
    setKeybindings: setList('keybindings'),
    setSecurity: setList('security'),
    setMetrics: setList('metrics'),
    setActivityLogs: setList('activityLogs'),
    setFileSystem: setList('fileSystem'),
    setActiveTabId: setValue('activeTabId'),
    setCurrentThemeId: setValue('currentThemeId'),
    setCrtEnabled: setValue('crtEnabled'),
    setIsMuted: setValue('isMuted'),
    setCurrentPath: setValue('currentPath'),
  };

  const tc: CommandContext['tc'] = (key, vars) => translateConsole(state.locale, key, vars);

  const ctx = new Proxy({} as CommandContext, {
    get(_target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop === 'tc') return tc;
      if (prop in setters) return setters[prop];
      if (prop in calls) return calls[prop];
      if (prop in state) return state[prop];
      return () => {};
    },
  });

  return {
    ctx,
    state,
    calls,
    tab: () => state.tabs.find((t: BrowserTab) => t.id === state.activeTabId) ?? state.tabs[0],
    activeTab: () => state.tabs.find((t: BrowserTab) => t.id === state.activeTabId),
  };
}

export const jsonResponse = (
  body: unknown,
  init: { status?: number; statusText?: string } = {}
): Response => {
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: init.statusText ?? '',
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
};

type Handler = (url: string, init: RequestInit) => unknown | Promise<unknown>;

/** Enruta `/api/session` y las rutas pedidas; lo demás falla como red caída. */
export function routeFetch(routes: Record<string, Handler>, fallback?: Handler) {
  return vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url === '/api/session') {
      return jsonResponse({ token: 'test-token' });
    }
    for (const [prefix, handler] of Object.entries(routes)) {
      if (url === prefix || url.startsWith(`${prefix}?`) || url.startsWith(`${prefix}/`)) {
        return handler(url, init);
      }
    }
    if (fallback) return fallback(url, init);
    throw new Error(`fetch inesperado: ${url}`);
  });
}
