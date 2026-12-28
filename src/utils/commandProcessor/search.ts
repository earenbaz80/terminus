import type {
  BrowserTab,
  CommandContext,
  TerminalLogEntry,
  TerminusSearchResult,
  TerminusSearchState,
  WebpagePayload,
} from './types';
import {
  buildTerminusSearchUrl,
  TERMINUS_SEARCH_PROVIDER,
} from '../terminusSearch';

/**
 * ¿La pestaña sigue en la búsqueda que lanzó esta respuesta?
 *
 * Dos búsquedas seguidas se resuelven por orden de llegada: si la primera
 * responde después de la segunda, su payload pisaba el de la nueva y la página
 * mostraba una consulta que ya no era la de la barra de direcciones.
 */
function isCurrentSearch(tab: BrowserTab, searchUrl: string, cleanQuery: string): boolean {
  return tab.url === searchUrl && tab.search?.query === cleanQuery;
}

/** `indexar`: sin argumentos muestra el estado; con URL crawlea e indexa. */
export async function performIndexCommand(args: string[], ctx: CommandContext): Promise<TerminalLogEntry> {
  const timestamp = new Date().toLocaleTimeString();
  const target = (args[0] || '').trim();

  if (target === 'vaciar') {
    return performIndexClear(ctx);
  }

  if (!target) {
    try {
      const res = await fetch('/api/index');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
      const status = data.index || {};
      const hosts =
        Array.isArray(status.hosts) && status.hosts.length > 0
          ? status.hosts.join(', ')
          : '-';
      return {
        id: `index_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.indexStatus', {
          documents: status.documents ?? 0,
          hosts,
          terms: status.terms ?? 0,
          directory: status.directory || '-',
        }),
      };
    } catch (error: any) {
      return {
        id: `index_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.indexError', { message: error?.message || String(error) }),
      };
    }
  }

  try {
    const res = await fetch('/api/index', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: target }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    return {
      id: `index_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.indexDone', {
        seed: data.seedUrl || target,
        indexed: data.pagesIndexed ?? 0,
        visited: data.pagesVisited ?? 0,
        skipped: data.pagesSkipped ?? 0,
        ms: data.durationMs ?? 0,
        documents: data.index?.documents ?? 0,
      }),
    };
  } catch (error: any) {
    return {
      id: `index_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.indexError', { message: error?.message || String(error) }),
    };
  }
}

/** `indexar vaciar`: borra todo el índice local. */
async function performIndexClear(ctx: CommandContext): Promise<TerminalLogEntry> {
  const timestamp = new Date().toLocaleTimeString();
  try {
    const res = await fetch('/api/index', { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    return {
      id: `index_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.indexCleared', {
        documents: data.removed.documents,
        terms: data.removed.terms,
      }),
    };
  } catch (error: any) {
    return {
      id: `index_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.indexError', { message: error?.message || String(error) }),
    };
  }
}

/** `buscar local`: consulta el índice en vez de la web. */
export async function performIndexLocalSearch(
  rawQuery: string,
  ctx: CommandContext
): Promise<TerminalLogEntry> {
  const timestamp = new Date().toLocaleTimeString();
  const query = rawQuery.trim().replace(/\s+/g, ' ');

  if (!query) {
    return {
      id: `index_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.indexSearchUsage'),
    };
  }

  try {
    const res = await fetch(`/api/index?q=${encodeURIComponent(query)}&limit=10`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    const results: any[] = Array.isArray(data.results) ? data.results : [];
    const documents = data.index?.documents ?? 0;

    if (results.length === 0) {
      return {
        id: `index_${Date.now()}`,
        timestamp,
        type: 'system',
        output: ctx.tc('out.indexSearchEmpty', { query, documents }),
      };
    }

    const lines = results
      .map((result, index) => {
        const title = typeof result.title === 'string' ? result.title : result.url;
        const url = typeof result.url === 'string' ? result.url : '';
        const snippet = typeof result.snippet === 'string' ? result.snippet : '';
        return `${index + 1}. ${title}\n   ${url}${snippet ? `\n   ${snippet}` : ''}`;
      })
      .join('\n\n');

    return {
      id: `index_${Date.now()}`,
      timestamp,
      type: 'system',
      output: `${ctx.tc('out.indexSearchHeader', {
        query,
        count: results.length,
        documents,
      })}\n\n${lines}`,
    };
  } catch (error: any) {
    return {
      id: `index_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.indexError', { message: error?.message || String(error) }),
    };
  }
}

export async function performWebSearch(
  query: string,
  ctx: CommandContext,
  historyOverride?: { historyIndex: number }
): Promise<TerminalLogEntry> {
  const timestamp = new Date().toLocaleTimeString();
  const cleanQuery = query.trim().replace(/\s+/g, ' ');
  const startTime = Date.now();

  if (!cleanQuery) {
    return {
      id: `search_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.searchUsage'),
    };
  }

  const searchUrl = buildTerminusSearchUrl(cleanQuery);
  const currentTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
  if (!currentTab) {
    return {
      id: `search_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.searchNoTab'),
    };
  }

  // La búsqueda pertenece a la pestaña que la lanzó, no a la que esté activa
  // cuando responda: si el usuario cambia de pestaña mientras carga, la respuesta
  // tiene que caer en la suya y no dejar la otra pintada ni esta en `loading`.
  const searchTabId = currentTab.id;

  // Paint the internal page immediately so the address bar and loading state agree.
  ctx.setTabs((prev) =>
    prev.map((t) => {
      if (t.id !== searchTabId) return t;
      const appendToHistory = !historyOverride && t.url !== searchUrl;
      const nextHistory = historyOverride
        ? t.history
        : appendToHistory
        ? [...t.history.slice(0, t.historyIndex + 1), searchUrl]
        : t.history;
      const nextHistoryIndex = historyOverride
        ? historyOverride.historyIndex
        : appendToHistory
        ? nextHistory.length - 1
        : t.historyIndex;

      return {
        ...t,
        title: 'Terminus Search',
        url: searchUrl,
        displayUrl: searchUrl,
        isLoading: true,
        statusCode: undefined,
        content: '',
        readerText: '',
        links: [],
        images: [],
        latencyMs: undefined,
        sizeBytes: undefined,
        history: nextHistory,
        historyIndex: nextHistoryIndex,
        search: {
          query: cleanQuery,
          status: 'loading',
          results: [],
          latencyMs: 0,
          provider: TERMINUS_SEARCH_PROVIDER,
        },
      };
    })
  );

  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(cleanQuery)}`);
    const latencyMs = Date.now() - startTime;
    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new Error(errorData.message || errorData.error || `HTTP ${res.status}`);
    }

    const data = await res.json();
    const results: TerminusSearchResult[] = (Array.isArray(data.results) ? data.results : [])
      .filter(
        (result: any) =>
          result &&
          typeof result.title === 'string' &&
          typeof result.url === 'string' &&
          /^https?:\/\//i.test(result.url)
      )
      .slice(0, 12)
      .map((result: any) => ({
        title: result.title.trim(),
        url: result.url,
        snippet: typeof result.snippet === 'string' ? result.snippet : '',
        image: typeof result.image === 'string' ? result.image : undefined,
      }));
    const images = Array.isArray(data.images)
      ? data.images.filter((image: any) => image && typeof image.src === 'string').slice(0, 8)
      : [];
    const provider =
      typeof data.provider === 'string' && data.provider ? data.provider : TERMINUS_SEARCH_PROVIDER;
    const headings = results.map((result, index) => `[${index + 1}] ${result.title}`);
    const paragraphs = results.map((result) => `${result.title}: ${result.snippet}`);
    const links = results.map((result) => ({ text: result.title, href: result.url }));
    const searchState: TerminusSearchState = {
      query: cleanQuery,
      status: 'ready',
      results,
      latencyMs,
      provider,
    };

    ctx.setTabs((prev) =>
      prev.map((t) =>
        t.id === searchTabId && isCurrentSearch(t, searchUrl, cleanQuery)
          ? {
              ...t,
              isLoading: false,
              title: 'Terminus Search',
              statusCode: 200,
              content: '',
              readerText: paragraphs.join('\n\n'),
              links,
              images,
              latencyMs,
              search: searchState,
            }
          : t
      )
    );

    const webpagePayload: WebpagePayload = {
      url: searchUrl,
      title: `Terminus Search: "${cleanQuery}"`,
      statusCode: 200,
      latencyMs,
      images,
      headings: headings.slice(0, 8),
      paragraphs: results.slice(0, 8).map((result) => `${result.title}: ${result.snippet}`),
      links,
      summary: ctx.tc('out.searchResults', {
      n: results.length,
      provider,
      query: cleanQuery,
      ms: latencyMs,
    }),
    };

    return {
      id: `search_${Date.now()}`,
      timestamp,
      type: 'webpage',
      webpage: webpagePayload,
      output: `[TERMINUS SEARCH] "${cleanQuery}" · ${results.length} resultados en ${latencyMs}ms · ${provider}.`,
    };
  } catch (err: any) {
    const message = err?.message || ctx.tc('out.searchProviderDown');
    const latencyMs = Date.now() - startTime;

    ctx.setTabs((prev) =>
      prev.map((t) =>
        t.id === searchTabId && isCurrentSearch(t, searchUrl, cleanQuery)
          ? {
              ...t,
              isLoading: false,
              title: 'Terminus Search',
              statusCode: undefined,
              latencyMs,
              search: {
                query: cleanQuery,
                status: 'error',
                results: [],
                latencyMs,
                provider: TERMINUS_SEARCH_PROVIDER,
                error: message,
              },
            }
          : t
      )
    );

    return {
      id: `search_${Date.now()}`,
      timestamp,
      type: 'stderr',
      output: ctx.tc('out.searchFailed', { query: cleanQuery, message }),
    };
  }
}
