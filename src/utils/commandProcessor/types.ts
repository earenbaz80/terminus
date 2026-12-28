import type {
  ActivityLog,
  Bookmark,
  ExtensionManifest,
  InteractiveFileItem,
  KeyBinding,
  SecurityState,
  SystemMetrics,
  TabKind,
  BrowserTab,
  TerminalLogEntry,
  ThemeId,
  UserScript,
  WebpagePayload,
  TerminusSearchResult,
  TerminusSearchState,
} from '../../types';
import type { VirtualFile } from '../interpreter';
import type { Locale } from '../../i18n/locales';
import type { ConsoleKey } from '../../i18n/console';

export interface CommandContext {
  locale: Locale;
  tabs: BrowserTab[];
  activeTabId: string;
  setTabs: React.Dispatch<React.SetStateAction<BrowserTab[]>>;
  setActiveTabId: (id: string) => void;
  currentThemeId: ThemeId;
  setCurrentThemeId: (id: ThemeId) => void;
  crtEnabled: boolean;
  setCrtEnabled: (val: boolean) => void;
  isMuted: boolean;
  setIsMuted: (val: boolean) => void;
  bookmarks: Bookmark[];
  setBookmarks: React.Dispatch<React.SetStateAction<Bookmark[]>>;
  scripts: UserScript[];
  setScripts: React.Dispatch<React.SetStateAction<UserScript[]>>;
  extensions: ExtensionManifest[];
  setExtensions: React.Dispatch<React.SetStateAction<ExtensionManifest[]>>;
  keybindings: KeyBinding[];
  setKeybindings: React.Dispatch<React.SetStateAction<KeyBinding[]>>;
  security: SecurityState;
  setSecurity: React.Dispatch<React.SetStateAction<SecurityState>>;
  metrics: SystemMetrics;
  setMetrics: React.Dispatch<React.SetStateAction<SystemMetrics>>;
  activityLogs: ActivityLog[];
  setActivityLogs: React.Dispatch<React.SetStateAction<ActivityLog[]>>;
  currentPath: string;
  setCurrentPath: (path: string) => void;
  fileSystem: Record<string, VirtualFile[]>;
  setFileSystem: React.Dispatch<React.SetStateAction<Record<string, VirtualFile[]>>>;
  openMonitor: () => void;
  openSecurity: () => void;
  openScripts: () => void;
  openShortcuts: () => void;
  openExtensions: () => void;
  openHelp: () => void;
  openFileExplorer: () => void;
  clearTerminal: () => void;
  exportLogs: (format: 'json' | 'txt') => void;
  runAutomatedScript: (script: UserScript) => void;
  /** Notify the app after a native folder has been mounted and remembered. */
  onNativeMountSaved?: (name: string, mountPath: string) => void;
  /** Localized console output. Spanish is the source catalog. */
  tc: (key: ConsoleKey, vars?: Record<string, string | number>) => string;
}

export type LogActivity = (level: ActivityLog['level'], module: string, message: string) => void;

export interface CommandHandlerDeps {
  timestamp: string;
  logActivity: LogActivity;
}

export type CommandHandlerResult = TerminalLogEntry | null;

export type {
  BrowserTab,
  InteractiveFileItem,
  TerminalLogEntry,
  TabKind,
  WebpagePayload,
  TerminusSearchResult,
  TerminusSearchState,
  VirtualFile,
};
