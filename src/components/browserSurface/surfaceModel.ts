/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * Terminus - Command-Line Web Browser & Dev Console
 */

import type { Bookmark, PageMode } from '../../types';
import type { MessageKey } from '../../i18n/messages';
import { isTerminusSearchUrl } from '../../utils/terminusSearch';

export const sameUrl = (a: string, b: string) =>
  a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

export const PAGE_MODES: { id: PageMode; labelKey: MessageKey; titleKey: MessageKey }[] = [
  { id: 'real', labelKey: 'browser.modeReal', titleKey: 'browser.modeRealTitle' },
  { id: 'native', labelKey: 'browser.modeNative', titleKey: 'browser.modeNativeTitle' },
  { id: 'dark', labelKey: 'browser.modeDark', titleKey: 'browser.modeDarkTitle' },
  { id: 'text', labelKey: 'browser.modeText', titleKey: 'browser.modeTextTitle' },
];

const MODE_STORAGE_KEY = 'termbrowser.page-mode';

export const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

export const loadModeMap = (): Record<string, PageMode> => {
  try {
    const raw = localStorage.getItem(MODE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

export const saveModeMap = (map: Record<string, PageMode>): void => {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Storage unavailable: the choice still applies to this page for the session
  }
};

export const rememberMode = (host: string, mode: PageMode): void => {
  if (!host) return;
  saveModeMap({ ...loadModeMap(), [host]: mode });
};

export const MODE_LABELS: Record<PageMode, MessageKey> = {
  real: 'browser.modeReal',
  native: 'browser.modeNative',
  dark: 'browser.modeDark',
  text: 'browser.modeText',
};

/**
 * Recent searches go first, then the fixed suggestions. A search that is already
 * a fixed suggestion is not repeated, so that chip stays visible even when the
 * CSS hides the older recent searches in a narrow window.
 */
export const mergeStartChips = (recent: string[], fixed: string[]) => {
  const fixedKeys = new Set(fixed.map((suggestion) => suggestion.toLowerCase()));
  const recentOnly = recent.filter((query) => !fixedKeys.has(query.toLowerCase()));

  return [
    ...recentOnly.map((query, index) => ({ query, narrowHidden: index > 0, recent: true })),
    ...fixed.map((query) => ({ query, narrowHidden: false, recent: false })),
  ];
};

export const START_LINKS = [
  { label: 'Wikipedia', url: 'https://es.wikipedia.org/wiki/Wikipedia:Portada' },
  { label: 'Hacker News', url: 'https://news.ycombinator.com' },
  { label: 'MDN', url: 'https://developer.mozilla.org/es/' },
  { label: 'Example', url: 'https://example.com' },
];

export interface WebCommandOption {
  command: string;
  labelKey: MessageKey;
  hint: string;
  needsValue?: boolean;
}

/** Mouse-friendly shortcuts for the commands a web session needs most often. */
export const WEB_COMMAND_OPTIONS: WebCommandOption[] = [
  { command: 'goto ', labelKey: 'cmd.goto', hint: 'goto https://…', needsValue: true },
  { command: 'search ', labelKey: 'cmd.search', hint: 'search <query>', needsValue: true },
  { command: 'home', labelKey: 'browser.home', hint: 'home' },
  { command: 'back', labelKey: 'browser.back', hint: 'back' },
  { command: 'forward', labelKey: 'browser.forward', hint: 'forward' },
  { command: 'reload', labelKey: 'browser.reloadLabel', hint: 'reload' },
  { command: 'tab new', labelKey: 'cmd.newTab', hint: 'tab new' },
  { command: 'reader', labelKey: 'browser.readerMode', hint: 'reader' },
  { command: 'help', labelKey: 'browser.manual', hint: 'help' },
  { command: 'top', labelKey: 'cmd.top', hint: 'top' },
];

export interface AddressSuggestion {
  kind: 'search' | 'bookmark' | 'history';
  label: string;
  detail: string;
  command: string;
}

export type ConnectionKind = 'secure' | 'insecure' | 'internal' | 'local' | 'none';

export const hostLabel = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
};

export const getConnectionState = (url: string): { kind: ConnectionKind; labelKey: MessageKey } => {
  if (!url) return { kind: 'none', labelKey: 'browser.connNone' };
  if (/^https:\/\//i.test(url)) return { kind: 'secure', labelKey: 'browser.connSecure' };
  if (/^http:\/\//i.test(url)) return { kind: 'insecure', labelKey: 'browser.connInsecure' };
  if (isTerminusSearchUrl(url)) return { kind: 'internal', labelKey: 'browser.connInternal' };
  return { kind: 'local', labelKey: 'browser.connLocal' };
};

/** Bookmarks and visited URLs turn the address bar into a browser-style suggestion list. */
export const buildAddressSuggestions = (
  raw: string,
  bookmarks: Bookmark[],
  history: string[],
  t: (key: MessageKey, vars?: Record<string, string>) => string,
  globalHistory: string[] = []
): AddressSuggestion[] => {
  const query = raw.trim();
  if (!query) return [];

  const lower = query.toLowerCase();
  const suggestions: AddressSuggestion[] = [];
  const seen = new Set<string>();
  const push = (suggestion: AddressSuggestion) => {
    const key = `${suggestion.kind}:${suggestion.command}`;
    if (seen.has(key)) return;
    seen.add(key);
    suggestions.push(suggestion);
  };

  const looksLikeCommand = /^(goto|browse|open|web|lynx|search|buscar|google|ddg|reader|home|help|tab|history|theme|sound)\b/i.test(query);
  const looksLikeUrl = /^(?:[a-z][a-z0-9+.-]*:\/\/|localhost(?::\d+)?(?:[/?#]|$)|(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:[/?#]|$)|[^\s/]+\.[a-z]{2,}(?:[/?#]|$))/i.test(query);

  if (!looksLikeCommand && !looksLikeUrl) {
    push({
      kind: 'search',
      label: t('browser.suggestSearch', { query }),
      detail: 'Terminus Search',
      command: `search ${query}`,
    });
  }

  for (const bookmark of bookmarks) {
    if (!/^https?:\/\//i.test(bookmark.url)) continue;
    if (lower && !`${bookmark.title} ${bookmark.url}`.toLowerCase().includes(lower)) continue;
    push({
      kind: 'bookmark',
      label: bookmark.title || bookmark.url,
      detail: t('browser.suggestBookmark', { host: hostLabel(bookmark.url) }),
      command: `goto ${bookmark.url}`,
    });
    if (suggestions.length >= 6) return suggestions;
  }

  for (const url of [...new Set([...history, ...globalHistory])].reverse()) {
    if (!/^https?:\/\//i.test(url)) continue;
    if (lower && !url.toLowerCase().includes(lower)) continue;
    push({
      kind: 'history',
      label: url.replace(/^https?:\/\//i, ''),
      detail: t('browser.suggestHistory', { host: hostLabel(url) }),
      command: `goto ${url}`,
    });
    if (suggestions.length >= 6) break;
  }

  return suggestions.slice(0, 6);
};
