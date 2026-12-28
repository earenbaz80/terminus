import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from './i18n';
import App from './App';

vi.mock('./components/WebBrowserSurface', () => ({
  FOCUS_ADDRESS_EVENT: 'termbrowser:focus-address',
  WebBrowserSurface: (props: {
    tab?: {
      id: string;
      title: string;
      url: string;
      history: string[];
      viewMode?: string;
      zoom?: number;
      statusCode?: number;
    };
    active?: boolean;
    bookmarks: { id: string; url: string }[];
    commandNotice?: { output: string } | null;
    onCommand: (cmd: string) => void;
    onAddBookmark: (title: string, url: string) => void;
    onRemoveBookmark: (id: string) => void;
    onSetViewMode: (mode: 'real' | 'dark' | 'text' | 'native') => void;
    onSetZoom: (zoom: number) => void;
    onPageStatus: (status: number) => void;
    onNativeNavigation: (url: string, title: string) => void;
    onClearHistory: () => void;
    onDismissCommandNotice: () => void;
  }) => (
    <div
      data-testid="surface"
      data-tab-id={props.tab?.id ?? 'none'}
      data-title={props.tab?.title ?? ''}
      data-url={props.tab?.url ?? ''}
      data-history={(props.tab?.history ?? []).join('|')}
      data-view={props.tab?.viewMode ?? ''}
      data-zoom={String(props.tab?.zoom ?? '')}
      data-status={String(props.tab?.statusCode ?? '')}
      data-active={String(props.active)}
      data-bookmarks={props.bookmarks.map((b) => b.url).join('|')}
      data-notice={props.commandNotice?.output ?? ''}
    >
      <button onClick={() => props.onAddBookmark('  ', 'https://new.test/')}>add-bookmark</button>
      <button onClick={() => props.onAddBookmark('Dup', 'https://a.test')}>add-duplicate</button>
      <button onClick={() => props.onAddBookmark('Blank', 'about:blank')}>add-blank</button>
      <button onClick={() => props.onRemoveBookmark('bm_a')}>remove-bookmark</button>
      <button onClick={() => props.onSetViewMode('dark')}>set-view</button>
      <button onClick={() => props.onSetZoom(3)}>zoom-max</button>
      <button onClick={() => props.onSetZoom(0.1)}>zoom-min</button>
      <button onClick={() => props.onPageStatus(404)}>status</button>
      <button onClick={() => props.onNativeNavigation('https://b.test/', 'B')}>navigate</button>
      <button onClick={() => props.onNativeNavigation('https://b.test/', 'B2')}>retitle</button>
      <button onClick={() => props.onNativeNavigation('https://c.test/', '')}>navigate-untitled</button>
      <button onClick={() => props.onClearHistory()}>clear-history</button>
      <button onClick={() => props.onDismissCommandNotice()}>dismiss-notice</button>
      <button onClick={() => props.onCommand('theme matrix')}>cmd-theme</button>
      <button onClick={() => props.onCommand('translate hola')}>cmd-translate</button>
    </div>
  ),
}));

const mountApp = () =>
  render(
    <I18nProvider>
      <App />
    </I18nProvider>
  );

const surface = () => screen.getByTestId('surface');

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window.Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  });
  localStorage.setItem(
    'termbrowser.tabs',
    JSON.stringify({
      tabs: [
        {
          id: 'tab_a',
          kind: 'web',
          title: 'A',
          url: 'https://a.test/',
          displayUrl: 'https://a.test/',
          isLoading: false,
          history: ['https://a.test/'],
          historyIndex: 0,
        },
      ],
      activeTabId: 'tab_a',
      logs: {},
    })
  );
  localStorage.setItem(
    'termbrowser.bookmarks',
    JSON.stringify([
      { id: 'bm_a', title: 'A', url: 'https://a.test/', tags: [], createdAt: '2026-12-28' },
    ])
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ text: 'texto traducido' }), { status: 200 }))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('callbacks de la superficie web en App', () => {
  it('gestiona marcadores, modo de vista, zoom, estado, navegación e historial', async () => {
    mountApp();

    expect(surface().dataset.tabId).toBe('tab_a');
    expect(surface().dataset.active).toBe('true');

    fireEvent.click(screen.getByText('add-bookmark'));
    await waitFor(() =>
      expect(surface().dataset.bookmarks).toContain('https://new.test/')
    );
    fireEvent.click(screen.getByText('add-duplicate'));
    fireEvent.click(screen.getByText('add-blank'));
    await waitFor(() => {
      const urls = surface().dataset.bookmarks?.split('|') ?? [];
      expect(urls).toHaveLength(2);
      expect(urls).toContain('https://new.test/');
    });

    fireEvent.click(screen.getByText('remove-bookmark'));
    await waitFor(() => {
      const urls = surface().dataset.bookmarks?.split('|') ?? [];
      expect(urls).not.toContain('https://a.test/');
      expect(urls).toContain('https://new.test/');
    });

    fireEvent.click(screen.getByText('set-view'));
    await waitFor(() => expect(surface().dataset.view).toBe('dark'));

    fireEvent.click(screen.getByText('zoom-max'));
    await waitFor(() => expect(surface().dataset.zoom).toBe('2'));
    fireEvent.click(screen.getByText('zoom-min'));
    await waitFor(() => expect(surface().dataset.zoom).toBe('0.5'));

    fireEvent.click(screen.getByText('status'));
    await waitFor(() => expect(surface().dataset.status).toBe('404'));

    fireEvent.click(screen.getByText('navigate'));
    await waitFor(() => {
      expect(surface().dataset.url).toBe('https://b.test/');
      expect(surface().dataset.title).toBe('B');
      expect(surface().dataset.history).toBe('https://a.test/|https://b.test/');
    });

    fireEvent.click(screen.getByText('retitle'));
    await waitFor(() => expect(surface().dataset.title).toBe('B2'));
    expect(surface().dataset.history).toBe('https://a.test/|https://b.test/');

    fireEvent.click(screen.getByText('navigate-untitled'));
    await waitFor(() => {
      expect(surface().dataset.url).toBe('https://c.test/');
      expect(surface().dataset.title).toBe('https://c.test/');
    });

    fireEvent.click(screen.getByText('clear-history'));
    await waitFor(() =>
      expect(localStorage.getItem('termbrowser.browser-history.v1')).toBe('[]')
    );
  });

  it('ejecuta comandos desde la superficie, muestra el aviso y lo descarta', async () => {
    mountApp();

    fireEvent.click(screen.getByText('cmd-theme'));
    await waitFor(() =>
      expect(localStorage.getItem('termbrowser_theme_v1')).toBe('matrix-dark')
    );

    fireEvent.click(screen.getByText('cmd-translate'));
    await waitFor(() => expect(surface().dataset.notice).not.toBe(''));

    fireEvent.click(screen.getByText('dismiss-notice'));
    await waitFor(() => expect(surface().dataset.notice).toBe(''));
  });
});
