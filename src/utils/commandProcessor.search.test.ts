import { afterEach, describe, expect, it, vi } from 'vitest';
import { processCommand } from './commandProcessor';
import { performIndexLocalSearch } from './commandProcessor/search';
import { makeCommandContext, makeTab, jsonResponse, routeFetch } from '../test/commandContext';
import { translateConsole } from '../i18n';
import { buildTerminusSearchUrl, TERMINUS_SEARCH_PROVIDER } from './terminusSearch';

const es = (key: Parameters<typeof translateConsole>[1], vars?: Record<string, string | number>) =>
  translateConsole('es', key, vars);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('indexar: estado, errores y vaciado', () => {
  it('sin datos del índice usa ceros y guion para los hosts', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({ '/api/index': () => jsonResponse({ ok: true }) })
    );
    const { ctx } = makeCommandContext();
    const log = await processCommand('indexar', ctx);
    expect(log.type).toBe('system');
    expect(log.output).toContain('0');
  });

  it('informa del error del servidor al consultar el estado y al vaciar', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/index': (_url, init) =>
          jsonResponse(
            { error: init.method === 'DELETE' ? 'no se pudo borrar' : 'índice ocupado' },
            { status: 500 }
          ),
      })
    );
    const { ctx } = makeCommandContext();

    const status = await processCommand('indexar', ctx);
    expect(status.type).toBe('stderr');
    expect(status.output).toBe(es('out.indexError', { message: 'índice ocupado' }));

    const clear = await processCommand('indexar vaciar', ctx);
    expect(clear.type).toBe('stderr');
    expect(clear.output).toBe(es('out.indexError', { message: 'no se pudo borrar' }));
  });

  it('muestra el código HTTP cuando el error no trae JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 503,
        json: async () => {
          throw new Error('sin JSON');
        },
      }))
    );
    const { ctx } = makeCommandContext();
    const status = await processCommand('indexar', ctx);
    expect(status.output).toBe(es('out.indexError', { message: 'HTTP 503' }));
    const clear = await processCommand('indexar vaciar', ctx);
    expect(clear.output).toBe(es('out.indexError', { message: 'HTTP 503' }));
    const crawl = await processCommand('indexar https://example.com', ctx);
    expect(crawl.output).toBe(es('out.indexError', { message: 'HTTP 503' }));
  });

  it('informa de red caída al indexar una URL', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sin red')));
    const { ctx } = makeCommandContext();
    const log = await processCommand('index https://example.com', ctx);
    expect(log.type).toBe('stderr');
    expect(log.output).toBe(es('out.indexError', { message: 'sin red' }));
  });
});

describe('buscar local: vacío, resultados irregulares y errores', () => {
  it('distingue resultados vacíos y datos que no son lista', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/index': () =>
          jsonResponse({ query: 'x', results: [], index: { documents: 3 } }),
      })
    );
    const { ctx } = makeCommandContext();
    const empty = await processCommand('buscar local x', ctx);
    expect(empty.type).toBe('system');
    expect(empty.output).toContain(es('out.indexSearchEmpty', { query: 'x', documents: 3 }));

    vi.stubGlobal(
      'fetch',
      routeFetch({ '/api/index': () => jsonResponse({ results: 'no-es-lista' }) })
    );
    const malformed = await processCommand('buscar local x', ctx);
    expect(malformed.output).toContain(es('out.indexSearchEmpty', { query: 'x', documents: 0 }));
  });

  it('tolera resultados sin título, URL o fragmento y normaliza la consulta', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/index': (url) => {
          urls.push(url);
          return jsonResponse({
            results: [
              { url: 'https://solo-url.example' },
              { title: 'Solo título' },
              { title: 'Completo', url: 'https://completo.example', snippet: 'Un fragmento' },
            ],
            index: { documents: 5 },
          });
        },
      })
    );
    const { ctx } = makeCommandContext();

    const log = await performIndexLocalSearch('  redes   neuronales  ', ctx);
    expect(urls[0]).toBe('/api/index?q=redes%20neuronales&limit=10');
    expect(log.type).toBe('system');
    expect(log.output).toContain('1. https://solo-url.example');
    expect(log.output).toContain('2. Solo título');
    expect(log.output).toContain('3. Completo');
    expect(log.output).toContain('Un fragmento');
  });

  it('informa de errores del servidor o red al buscar local', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({ '/api/index': () => jsonResponse({ message: 'consulta rota' }, { status: 400 }) })
    );
    const { ctx } = makeCommandContext();
    const serverError = await processCommand('buscar local roto', ctx);
    expect(serverError.output).toBe(es('out.indexError', { message: 'consulta rota' }));

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sin red')));
    const networkError = await processCommand('buscar local roto', ctx);
    expect(networkError.output).toBe(es('out.indexError', { message: 'sin red' }));
  });
});

describe('búsqueda web: filtrado, proveedor, errores y respuestas tardías', () => {
  it('filtra resultados inválidos, limita a 12 y normaliza campos', async () => {
    const results = [
      null,
      { title: 'Sin URL' },
      { title: 'URL insegura', url: 'javascript:alert(1)' },
      ...Array.from({ length: 14 }, (_, index) => ({
        title: `  Resultado ${index}  `,
        url: `https://example.com/${index}`,
        snippet: index === 0 ? 123 : `Fragmento ${index}`,
        image: index === 0 ? 42 : `https://example.com/${index}.png`,
      })),
    ];
    const images = [
      null,
      { src: 123 },
      ...Array.from({ length: 10 }, (_, index) => ({ src: `https://example.com/img-${index}.png` })),
    ];
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/search': () => jsonResponse({ results, images, provider: 'Proveedor Propio' }),
      })
    );
    const { ctx, tab } = makeCommandContext();

    const log = await processCommand('search gatos', ctx);

    expect(log.type).toBe('webpage');
    expect(log.webpage?.title).toBe('Terminus Search: "gatos"');
    expect(log.webpage?.headings).toHaveLength(8);
    expect(log.webpage?.paragraphs).toHaveLength(8);
    expect(log.webpage?.links).toHaveLength(12);
    expect(log.webpage?.images).toHaveLength(8);
    expect(log.output).toContain('Proveedor Propio');
    expect(log.output).toContain('12 resultados');

    const state = tab().search!;
    expect(state.status).toBe('ready');
    expect(state.results).toHaveLength(12);
    expect(state.results[0]).toEqual({
      title: 'Resultado 0',
      url: 'https://example.com/0',
      snippet: '',
      image: undefined,
    });
    expect(state.results[1].snippet).toBe('Fragmento 1');
    expect(state.provider).toBe('Proveedor Propio');
    expect(tab().images).toHaveLength(8);
    expect(tab().isLoading).toBe(false);
    expect(tab().statusCode).toBe(200);
  });

  it('usa el proveedor por defecto si la respuesta no lo trae y acepta listas vacías', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({ '/api/search': () => jsonResponse({ results: [] }) })
    );
    const { ctx, tab } = makeCommandContext();
    const log = await processCommand('search patos', ctx);

    expect(log.type).toBe('webpage');
    expect(tab().search?.provider).toBe(TERMINUS_SEARCH_PROVIDER);
    expect(tab().search?.results).toEqual([]);
    expect(tab().images).toEqual([]);
    expect(tab().readerText).toBe('');
  });

  it('no duplica la entrada de historial al repetir la misma búsqueda', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/search': () => jsonResponse({ results: [], provider: 'DuckDuckGo' }),
      })
    );
    const { ctx, tab } = makeCommandContext();

    await processCommand('search gatos', ctx);
    const firstHistory = [...tab().history];
    const firstIndex = tab().historyIndex;
    await processCommand('buscar gatos', ctx);

    expect(tab().history).toEqual(firstHistory);
    expect(tab().historyIndex).toBe(firstIndex);
  });

  it('marca la pestaña en error y devuelve stderr si el buscador responde mal', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/search': () =>
          jsonResponse({ message: 'buscador caído' }, { status: 502, statusText: 'Bad Gateway' }),
      })
    );
    const { ctx, tab } = makeCommandContext();

    const log = await processCommand('search tormenta', ctx);

    expect(log.type).toBe('stderr');
    expect(log.output).toBe(es('out.searchFailed', { query: 'tormenta', message: 'buscador caído' }));
    expect(tab().search).toMatchObject({
      query: 'tormenta',
      status: 'error',
      error: 'buscador caído',
      results: [],
      provider: TERMINUS_SEARCH_PROVIDER,
    });
    expect(tab().isLoading).toBe(false);
    expect(tab().statusCode).toBeUndefined();
  });

  it('usa el mensaje de proveedor caído si el fallo no trae texto', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw undefined;
      })
    );
    const { ctx, tab } = makeCommandContext();

    const log = await processCommand('search niebla', ctx);

    expect(log.type).toBe('stderr');
    expect(log.output).toBe(
      es('out.searchFailed', { query: 'niebla', message: es('out.searchProviderDown') })
    );
    expect(tab().search?.error).toBe(es('out.searchProviderDown'));
  });

  it('descarta una respuesta tardía si la pestaña ya cambió de búsqueda o de página', async () => {
    let resolveFetch: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          })
      )
    );
    const { ctx, state, tab } = makeCommandContext();

    const pending = processCommand('search lenta', ctx);
    expect(tab().search?.query).toBe('lenta');
    expect(tab().search?.status).toBe('loading');

    const newerUrl = buildTerminusSearchUrl('nueva');
    ctx.setTabs((prev) =>
      prev.map((t) => ({
        ...t,
        url: newerUrl,
        search: {
          query: 'nueva',
          status: 'loading' as const,
          results: [],
          latencyMs: 0,
          provider: TERMINUS_SEARCH_PROVIDER,
        },
      }))
    );

    resolveFetch?.(
      jsonResponse({
        results: [{ title: 'Vieja', url: 'https://vieja.example', snippet: 'x' }],
        provider: 'DuckDuckGo',
      })
    );
    const log = await pending;

    expect(log.type).toBe('webpage');
    expect(tab().search?.query).toBe('nueva');
    expect(tab().search?.status).toBe('loading');
    expect(tab().search?.results).toEqual([]);
    expect(state.tabs[0].url).toBe(newerUrl);
  });

  it('descarta también un error tardío de una búsqueda que ya no está activa', async () => {
    let rejectFetch: ((reason?: unknown) => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((_resolve, reject) => {
            rejectFetch = reject;
          })
      )
    );
    const { ctx, tab } = makeCommandContext();

    const pending = processCommand('search lenta', ctx);
    ctx.setTabs((prev) =>
      prev.map((t) => ({
        ...t,
        url: 'https://otra.example',
        isLoading: false,
        search: undefined,
      }))
    );

    rejectFetch?.(new Error('fallo tardío'));
    const log = await pending;

    expect(log.type).toBe('stderr');
    expect(tab().url).toBe('https://otra.example');
    expect(tab().search).toBeUndefined();
    expect(tab().isLoading).toBe(false);
  });

  it('marca error aunque errorData no sea JSON usando el código HTTP', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 500,
        statusText: 'Error interno',
        json: async () => {
          throw new Error('HTML en vez de JSON');
        },
      }))
    );
    const { ctx } = makeCommandContext();
    const log = await processCommand('search caida', ctx);
    expect(log.type).toBe('stderr');
    expect(log.output).toBe(
      es('out.searchFailed', { query: 'caida', message: 'HTTP 500' })
    );
  });
});
