// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserTab, TerminalLogEntry } from '../types';
import { BOOT_ASCII } from './bootBanner';
import { loadSession, saveSession } from './tabStorage';

const tab = (viewMode: BrowserTab['viewMode']): BrowserTab => ({
  id: 'tab_1',
  kind: 'web',
  title: 'Example',
  url: 'https://example.com/',
  displayUrl: 'https://example.com/',
  isLoading: false,
  content: '',
  history: ['https://example.com/'],
  historyIndex: 0,
  viewMode,
});

const entry = (overrides: Record<string, unknown> = {}): TerminalLogEntry =>
  ({
    id: 'log_1',
    timestamp: '2026-12-28T10:00:00.000Z',
    type: 'stdout',
    output: 'hola',
    ...overrides,
  }) as unknown as TerminalLogEntry;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sesión guardada', () => {
  it('conserva el modo NATIVO al recargar', () => {
    saveSession([tab('native')], 'tab_1', {});

    expect(loadSession()?.tabs[0].viewMode).toBe('native');
  });

  it('conserva los modos de página existentes', () => {
    for (const mode of ['real', 'dark', 'text'] as const) {
      localStorage.clear();
      saveSession([tab(mode)], 'tab_1', {});

      expect(loadSession()?.tabs[0].viewMode).toBe(mode);
    }
  });

  it('descarta un modo desconocido', () => {
    localStorage.setItem(
      'termbrowser.tabs',
      JSON.stringify({
        tabs: [{ ...tab(undefined), viewMode: 'reader' }],
        activeTabId: 'tab_1',
        logs: {},
      })
    );

    expect(loadSession()?.tabs[0].viewMode).toBeUndefined();
  });

  it('devuelve null sin sesión, con JSON roto o sin pestañas válidas', () => {
    expect(loadSession()).toBeNull();

    localStorage.setItem('termbrowser.tabs', '{roto');
    expect(loadSession()).toBeNull();

    localStorage.setItem('termbrowser.tabs', JSON.stringify({ tabs: [] }));
    expect(loadSession()).toBeNull();

    localStorage.setItem(
      'termbrowser.tabs',
      JSON.stringify({ tabs: [null, { id: 1, url: 'https://x' }] })
    );
    expect(loadSession()).toBeNull();
  });

  it('sanea pestañas guardadas con campos sospechosos o fuera de rango', () => {
    localStorage.setItem(
      'termbrowser.tabs',
      JSON.stringify({
        tabs: [
          {
            id: 't1',
            url: '',
            kind: 'raro',
            title: '',
            displayUrl: 7,
            frameable: 'sí',
            statusCode: '200',
            history: [1, 'https://ok', null],
            historyIndex: 9.6,
            zoom: 9,
            search: { query: '   ' },
          },
          {
            id: 't2',
            url: 'https://dos.example',
            history: [],
            historyIndex: -3,
            zoom: 0.1,
            search: {
              query: 'q'.repeat(300),
              status: 'error',
              results: [
                null,
                { title: 'Válido', url: 'https://ok.example', snippet: 3, image: 'img.png' },
                { title: 'Malo', url: 'ftp://no.example' },
              ],
              latencyMs: -5.6,
              provider: '',
              error: 'e'.repeat(600),
            },
          },
        ],
        activeTabId: 'desconocida',
        logs: 'no-es-objeto',
      })
    );

    const session = loadSession()!;
    expect(session.activeTabId).toBe('t1');
    expect(session.logs).toEqual({});
    expect(session.tabs[0]).toMatchObject({
      id: 't1',
      kind: 'web',
      title: 'Nueva Pestaña',
      url: 'about:blank',
      displayUrl: 'about:blank',
      frameable: undefined,
      statusCode: undefined,
      history: ['https://ok'],
      historyIndex: 0,
      zoom: 2,
      viewMode: undefined,
    });
    expect(session.tabs[0].search).toBeUndefined();

    const second = session.tabs[1];
    expect(second.history).toEqual(['https://dos.example']);
    expect(second.historyIndex).toBe(0);
    expect(second.zoom).toBe(0.5);
    expect(second.search).toMatchObject({
      query: 'q'.repeat(240),
      status: 'error',
      results: [{ title: 'Válido', url: 'https://ok.example', snippet: '', image: 'img.png' }],
      latencyMs: 0,
      provider: 'DuckDuckGo',
      error: 'e'.repeat(500),
    });
  });

  it('normaliza búsquedas guardadas con resultados válidos y valores por defecto', () => {
    localStorage.setItem(
      'termbrowser.tabs',
      JSON.stringify({
        tabs: [
          {
            id: 't1',
            url: 'https://example.com',
            kind: 'terminal',
            title: 'Consola',
            frameable: true,
            statusCode: 200,
            history: ['https://a', 'https://b'],
            historyIndex: 1,
            search: {
              query: 'gatos',
              status: 'loading',
              results: [
                { title: 'Uno', url: 'https://uno.example', snippet: 'frag', image: 'foto.png' },
              ],
              latencyMs: 12.6,
              provider: 'Propio',
              error: 7,
            },
          },
          {
            id: 't2',
            url: 'https://b.example',
            search: { query: 'perros', results: 'no-lista' },
          },
        ],
        activeTabId: 't2',
        logs: {},
      })
    );

    const session = loadSession()!;
    expect(session.activeTabId).toBe('t2');
    expect(session.tabs[0]).toMatchObject({
      kind: 'terminal',
      title: 'Consola',
      frameable: true,
      statusCode: 200,
      viewMode: undefined,
    });
    expect(session.tabs[0].search).toEqual({
      query: 'gatos',
      status: 'ready',
      results: [{ title: 'Uno', url: 'https://uno.example', snippet: 'frag', image: 'foto.png' }],
      latencyMs: 13,
      provider: 'Propio',
      error: undefined,
    });
    expect(session.tabs[1].search).toMatchObject({
      query: 'perros',
      status: 'ready',
      results: [],
      latencyMs: 0,
      provider: 'DuckDuckGo',
    });
  });

  it('filtra y recorta las búsquedas y los registros de terminal al guardar', () => {
    const results = Array.from({ length: 14 }, (_, index) => ({
      title: `R${index}`,
      url: `https://r${index}.example`,
      snippet: '',
    }));
    const ready = {
      ...tab('dark'),
      search: {
        query: 'gatos',
        status: 'ready' as const,
        results,
        latencyMs: 5,
        provider: 'DuckDuckGo',
      },
    };
    const loading = {
      ...tab('text'),
      id: 'tab_2',
      search: {
        query: 'perros',
        status: 'loading' as const,
        results: [],
        latencyMs: 0,
        provider: 'DuckDuckGo',
      },
    };
    const logs = {
      tab_1: [entry({ output: 'x'.repeat(5000), interactiveFiles: Array.from({ length: 25 }, () => ({ name: 'a' })) })],
      tab_2: [entry({ id: 'log_2', type: 'webpage', output: 'pagina' })],
      tab_inexistente: [entry()],
    };

    saveSession([ready, loading], 'tab_1', logs);

    const stored = JSON.parse(localStorage.getItem('termbrowser.tabs') as string);
    expect(stored.tabs[0].search.results).toHaveLength(12);
    expect(stored.tabs[1].search).toBeUndefined();
    expect(stored.logs.tab_1[0].output).toHaveLength(4000);
    expect(stored.logs.tab_1[0].interactiveFiles).toHaveLength(20);
    expect(stored.logs.tab_2).toBeUndefined();
    expect(stored.logs.tab_inexistente).toBeUndefined();
  });

  it('lee registros de terminal descartando entradas inválidas y páginas web', () => {
    localStorage.setItem(
      'termbrowser.tabs',
      JSON.stringify({
        tabs: [{ id: 't1', url: 'https://example.com' }],
        activeTabId: 't1',
        logs: {
          t1: [
            null,
            { id: 'sin-output' },
            { id: 'pagina', output: '<html>', type: 'webpage' },
            {
              id: 'ascii',
              output: 'NAVEGADOR WEB BASADO EN LÍNEA DE COMANDOS (viejo)',
              type: 'ascii',
            },
            {
              id: 'raro',
              output: 'texto',
              type: 9,
              command: 'cmd',
              tabId: 't1',
              exitCode: 0,
              interactiveFiles: Array.from({ length: 25 }, () => ({ name: 'a' })),
              notification: { title: 'Aviso' },
            },
          ],
        },
      })
    );

    const logs = loadSession()!.logs.t1;
    expect(logs[0].output).toBe(BOOT_ASCII);
    expect(logs.some((item) => item.type === 'webpage')).toBe(false);
    expect(logs.find((item) => item.id === 'raro')).toMatchObject({
      type: 'stdout',
      timestamp: '',
      command: 'cmd',
      tabId: 't1',
      exitCode: 0,
      notification: { title: 'Aviso' },
    });
    expect(logs.find((item) => item.id === 'raro')?.interactiveFiles).toHaveLength(20);
    expect(logs).toHaveLength(2);
  });

  it('conserva solo los últimos 60 registros de terminal de cada pestaña', () => {
    const many = Array.from({ length: 70 }, (_, index) => ({ id: `l${index}`, output: `o${index}` }));
    localStorage.setItem(
      'termbrowser.tabs',
      JSON.stringify({
        tabs: [{ id: 't1', url: 'https://example.com' }],
        activeTabId: 't1',
        logs: { t1: many },
      })
    );

    const logs = loadSession()!.logs.t1;
    expect(logs).toHaveLength(60);
    expect(logs[0].id).toBe('l10');
    expect(logs.at(-1)?.id).toBe('l69');
  });

  it('tolera que el almacenamiento falle al guardar o al leer', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('cuota llena');
    });
    expect(() => saveSession([tab('dark')], 'tab_1', {})).not.toThrow();

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('sin acceso');
    });
    expect(loadSession()).toBeNull();
  });
});
