import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_FOCUS_EVENT, processCommand } from './commandProcessor';
import { makeCommandContext, makeTab, jsonResponse, routeFetch } from '../test/commandContext';
import { translateConsole } from '../i18n';
import { HISTORY_STORAGE_KEY } from './commandHistoryStorage';
import { buildTerminusSearchUrl, TERMINUS_SEARCH_URL } from './terminusSearch';
import { detectLanguage, summarizeText } from './reading';

const es = (key: Parameters<typeof translateConsole>[1], vars?: Record<string, string | number>) =>
  translateConsole('es', key, vars);

const runPython = async (
  command: string,
  result: { stdout: string; stderr: string; exitCode: number },
  ctx: ReturnType<typeof makeCommandContext>['ctx']
) => {
  const promise = processCommand(command, ctx);
  let iframe = document.querySelector('iframe') as HTMLIFrameElement | null;
  for (let attempt = 0; attempt < 20 && !iframe; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    iframe = document.querySelector('iframe') as HTMLIFrameElement | null;
  }
  if (!iframe) throw new Error('runPythonCode no creó el iframe');
  const postMessage = vi.spyOn(iframe.contentWindow as Window, 'postMessage');
  iframe.onload?.(new Event('load'));
  const request = postMessage.mock.calls.at(-1)?.[0] as { id: string };
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { type: 'terminus-python-result', id: request.id, result },
      source: iframe.contentWindow as unknown as MessageEventSource,
    })
  );
  return promise;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('processCommand: entrada y expansión de historial', () => {
  it('ignora una línea vacía y respeta las comillas', async () => {
    const { ctx } = makeCommandContext();

    const empty = await processCommand('   ', ctx);
    expect(empty).toMatchObject({ type: 'stdout', output: '' });

    const echoed = await processCommand(`echo "hola mundo"`, ctx);
    expect(echoed).toMatchObject({ type: 'stdout', output: 'hola mundo' });
  });

  it('expande !! y !N desde el historial persistente', async () => {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(['echo uno', 'echo dos']));
    const { ctx } = makeCommandContext();

    await expect(processCommand('!1', ctx)).resolves.toMatchObject({ output: 'uno' });
    await expect(processCommand('!!', ctx)).resolves.toMatchObject({ output: 'dos' });
  });

  it('explica los errores de expansión con historial vacío, índice fuera de rango o recursión', async () => {
    localStorage.setItem(HISTORY_STORAGE_KEY, '[]');
    const empty = makeCommandContext();
    await expect(processCommand('!!', empty.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.historyEmpty'),
    });

    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(['echo uno', '!!', '!2']));
    const { ctx } = makeCommandContext();
    const failed = await processCommand('!!', ctx);
    expect(failed.type).toBe('stderr');
    expect(failed.output).toBe(es('out.historyMissing', { entry: '!!', max: 3 }));

    const recursive = await processCommand('!2', ctx);
    expect(recursive.output).toBe(es('out.historyMissing', { entry: '!2', max: 3 }));

    const outOfRange = await processCommand('!9', ctx);
    expect(outOfRange.type).toBe('stderr');
    expect(outOfRange.output).toBe(es('out.historyMissing', { entry: '!9', max: 3 }));
  });
});

describe('processCommand: enlaces numerados y seguimiento', () => {
  it('abre el enlace indicado con un número suelto y con follow/l', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sin red')));
    const { ctx, tab } = makeCommandContext({
      tabs: [
        makeTab({
          url: 'https://example.com',
          links: [
            { text: 'Uno', href: 'https://example.com/1' },
            { text: 'Dos', href: 'https://example.com/2' },
          ],
        }),
      ],
    });

    const numbered = await processCommand('2', ctx);
    expect(numbered.type).toBe('webpage');
    expect(tab().url).toBe('https://example.com/2');

    const followed = await processCommand('l1', ctx);
    expect(followed.type).toBe('webpage');
    expect(tab().url).toBe('https://example.com/1');
  });

  it('explica el uso y los números fuera de rango', async () => {
    const { ctx } = makeCommandContext();
    await expect(processCommand('l', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.linkUsage'),
    });
    await expect(processCommand('follow 1', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.noNumberedLinks'),
    });
    await expect(processCommand('goto 1', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.noNumberedLinks'),
    });

    const withLinks = makeCommandContext({
      tabs: [
        makeTab({
          url: 'https://example.com',
          links: [{ text: 'Uno', href: 'https://example.com/1' }],
        }),
      ],
    });
    await expect(processCommand('l 3', withLinks.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.linkMissing', { index: '3', count: 1 }),
    });
    await expect(processCommand('goto 2', withLinks.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.linkMissing', { index: '2', count: 1 }),
    });
  });
});

describe('processCommand: ayuda', () => {
  it('muestra el panel al pedir help sin argumentos, con panel, -i o manual', async () => {
    for (const command of ['help', 'help panel', 'help -i', 'manual']) {
      const { ctx, calls } = makeCommandContext();
      const log = await processCommand(command, ctx);
      expect(calls.openHelp).toHaveBeenCalledTimes(1);
      expect(log.type).toBe(command === 'help' ? 'ascii' : 'system');
      expect(log.output.length).toBeGreaterThan(0);
    }
  });

  it('acepta todas las categorías y sus alias', async () => {
    const aliases = [
      'red', 'net', 'network', 'redes',
      'sistema', 'sys', 'system', 'os', 'shell',
      'navegacion', 'navegación', 'nav', 'web', 'browser',
      'seguridad', 'sec', 'security', 'crypto',
      'automatizacion', 'automatización', 'auto', 'scripts', 'scripting',
    ];
    for (const alias of aliases) {
      const { ctx } = makeCommandContext();
      const log = await processCommand(`help ${alias}`, ctx);
      expect(log.type).toBe('stdout');
      expect(log.output).toContain(es('out.helpCategoryHint'));
    }
  });

  it('resuelve un comando concreto y avisa si no existe', async () => {
    const { ctx } = makeCommandContext();
    const specific = await processCommand('help goto', ctx);
    expect(specific.type).toBe('stdout');
    expect(specific.output).toContain('GOTO');

    const missing = await processCommand('help comando-que-no-existe', ctx);
    expect(missing).toMatchObject({
      type: 'stdout',
      output: es('out.helpNotFound', { cmd: 'comando-que-no-existe' }),
    });
  });
});

describe('processCommand: atajos de sistema', () => {
  it('whoami pinta el perfil en la pestaña activa', async () => {
    const { ctx, tab } = makeCommandContext();
    const log = await processCommand('whoami', ctx);
    expect(log.type).toBe('system');
    expect(tab().url).toBe('terminus://profile/whoami');
    expect(tab().content).toContain('root@terminus');
  });

  it('asistente, monitor y bóveda delegan en sus destinos', async () => {
    const { ctx, calls } = makeCommandContext();
    await expect(processCommand('asistente', ctx)).resolves.toMatchObject({
      type: 'system',
      output: es('out.dosy').trim(),
    });
    await processCommand('monitor', ctx);
    expect(calls.openMonitor).toHaveBeenCalledTimes(1);
    await processCommand('recursos', ctx);
    expect(calls.openMonitor).toHaveBeenCalledTimes(2);
    await processCommand('boveda', ctx);
    expect(calls.openSecurity).toHaveBeenCalledTimes(1);
    await expect(processCommand('bóveda', ctx)).resolves.toMatchObject({ type: 'system' });
    expect(calls.openSecurity).toHaveBeenCalledTimes(2);
  });

  it('home vuelve al inicio, conserva el historial y avisa para enfocar el campo', async () => {
    const page = makeTab({
      title: 'Ejemplo',
      url: 'https://example.com',
      history: ['about:blank', 'https://example.com'],
      historyIndex: 1,
      search: { query: 'x', status: 'ready', results: [], latencyMs: 0, provider: 'DuckDuckGo' },
    });
    const { ctx, tab, state } = makeCommandContext({ tabs: [page, makeTab({ id: 'tab_2' })] });
    const focus = vi.fn();
    window.addEventListener(HOME_FOCUS_EVENT, focus);

    const log = await processCommand('home', ctx);
    window.removeEventListener(HOME_FOCUS_EVENT, focus);

    expect(log.type).toBe('system');
    expect(focus).toHaveBeenCalledTimes(1);
    expect(tab().url).toBe('about:blank');
    expect(tab().search).toBeUndefined();
    expect(tab().history).toEqual(['about:blank', 'https://example.com', 'about:blank']);
    expect(tab().historyIndex).toBe(2);
    expect(state.tabs[1].url).toBe('about:blank');
  });
});

describe('processCommand: goto y navegación web', () => {
  it('pide URL si falta y se queja si no hay pestaña activa', async () => {
    const { ctx } = makeCommandContext();
    await expect(processCommand('goto', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.gotoUsage'),
    });

    const noTab = makeCommandContext({ tabs: [], activeTabId: 'tab_x' });
    await expect(processCommand('goto https://example.com', noTab.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.noActiveTab'),
    });
  });

  it('carga la página por el proxy con metadatos extraídos', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/proxy': () =>
          jsonResponse({
            body: '<html><body><p>Hola mundo</p></body></html>',
            status: 200,
            statusText: 'OK',
            sizeBytes: 2048,
            frameable: true,
            contentType: 'text/html',
            headers: { 'content-type': 'text/html' },
            extracted: {
              title: 'Ejemplo',
              images: ['https://example.com/a.png'],
              headings: ['Hola'],
              paragraphs: ['Hola mundo'],
              links: [{ text: 'Más', href: 'https://example.com/mas' }],
            },
          }),
      })
    );
    const { ctx, tab } = makeCommandContext();

    const log = await processCommand('goto example.com', ctx);

    expect(log.type).toBe('webpage');
    expect(log.webpage).toMatchObject({
      url: 'https://example.com',
      title: 'Ejemplo',
      statusCode: 200,
      frameable: true,
    });
    expect(log.webpage?.links).toHaveLength(1);
    expect(tab().url).toBe('https://example.com');
    expect(tab().title).toBe('Ejemplo');
    expect(tab().readerText).toContain('Hola mundo');
    expect(tab().frameable).toBe(true);
    expect(tab().headers).toEqual({ 'content-type': 'text/html' });
  });

  it('cae al texto plano del HTML cuando el proxy no extrae estructura', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/proxy': () =>
          jsonResponse({
            body: '<script>malo()</script><style>p{}</style><p>Texto <b>plano</b></p>',
            status: 200,
            sizeBytes: 1024,
          }),
      })
    );
    const { ctx, tab } = makeCommandContext();

    const log = await processCommand('web https://plano.example', ctx);

    expect(log.type).toBe('webpage');
    expect(log.webpage?.title).toBe('plano.example');
    expect(tab().title).toBe('plano.example');
    expect(tab().readerText).toBe('Texto plano');
    expect(log.webpage?.paragraphs?.[0]).toBe('Texto plano');
  });

  it('convierte un proxy no-ok en una página de respaldo con su estado', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({}, { status: 403, statusText: 'Forbidden' }))
    );
    const forbidden = makeCommandContext();
    const log = await processCommand('open https://example.com', forbidden.ctx);
    expect(log.type).toBe('webpage');
    expect(log.webpage?.statusCode).toBe(403);
    expect(forbidden.tab().statusCode).toBe(403);
    expect(forbidden.tab().content).toContain('https://example.com');

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, { status: 302 })));
    const redirect = makeCommandContext();
    const redirectLog = await processCommand('lynx https://example.com', redirect.ctx);
    expect(redirectLog.webpage?.statusCode).toBe(502);
    expect(redirect.tab().statusCode).toBe(502);
  });

  it('marca 502 y ofrece contenido sin conexión si el proxy no responde', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    const { ctx, tab } = makeCommandContext();

    const log = await processCommand('goto https://example.com', ctx);

    expect(log.type).toBe('webpage');
    expect(log.webpage?.statusCode).toBe(502);
    expect(tab().statusCode).toBe(502);
    expect(tab().content).toContain('https://example.com');
  });

  it('abre la URL de Terminus Search y vuelve al inicio si no trae consulta', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/search': () =>
          jsonResponse({
            results: [{ title: 'Gato', url: 'https://gatos.example' }],
            provider: 'DuckDuckGo',
          }),
      })
    );
    const { ctx, tab } = makeCommandContext();

    const log = await processCommand(`goto ${buildTerminusSearchUrl('gatos')}`, ctx);
    expect(log.type).toBe('webpage');
    expect(tab().search?.query).toBe('gatos');

    const home = await processCommand(`goto ${TERMINUS_SEARCH_URL}`, ctx);
    expect(home.type).toBe('system');
    expect(tab().url).toBe('about:blank');
  });

  it('trata los dominios conocidos, las URL sueltas y el texto libre como navegación o búsqueda', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sin red')));
    const { ctx, tab } = makeCommandContext();
    await processCommand('github', ctx);
    expect(tab().url).toBe('https://github.com');

    await processCommand('example.org', ctx);
    expect(tab().url).toBe('https://example.org');

    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/search': () =>
          jsonResponse({ results: [], provider: 'DuckDuckGo', images: [] }),
      })
    );
    const searchCtx = makeCommandContext();
    const log = await processCommand('recetas de cocina', searchCtx.ctx);
    expect(log.type).toBe('webpage');
    expect(searchCtx.tab().search?.query).toBe('recetas de cocina');
  });
});

describe('processCommand: búsqueda, notificaciones y voz', () => {
  it('search sin consulta explica el uso', async () => {
    const { ctx } = makeCommandContext();
    await expect(processCommand('search', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.searchUsage'),
    });
  });

  it('notify muestra estado, permite pedir permiso y lanza avisos de prueba', async () => {
    const { ctx } = makeCommandContext();
    const status = await processCommand('notify', ctx);
    expect(status.output).toContain('SISTEMA DE NOTIFICACIONES TERMINUS');

    const enable = await processCommand('notify enable', ctx);
    expect(enable.type).toBe('system');
    expect(enable.output).toMatch(/DENIED|GRANTED|DEFAULT/);

    const script = await processCommand('notify test script', ctx);
    expect(script.type).toBe('notification');
    expect(script.notification).toMatchObject({
      category: 'script',
      severity: 'success',
      actionCommand: 'vault status',
    });

    const anomaly = await processCommand('notify test anomalia', ctx);
    expect(anomaly.type).toBe('notification');
    expect(anomaly.notification).toMatchObject({
      category: 'anomaly',
      severity: 'critical',
      actionCommand: 'top',
    });

    const alias = await processCommand('alertas status', ctx);
    expect(alias.output).toContain('SISTEMA DE NOTIFICACIONES TERMINUS');
  });

  it('voice describe la compatibilidad y los comandos disponibles', async () => {
    const { ctx } = makeCommandContext();
    const log = await processCommand('voz', ctx);
    expect(log.type).toBe('system');
    expect(log.output).toContain('WEB SPEECH API');
    expect(log.output).toContain('NO DISPONIBLE EN ESTE NAVEGADOR');
  });
});

describe('processCommand: reader y source', () => {
  it('reader exige una página abierta', async () => {
    const { ctx } = makeCommandContext();
    await expect(processCommand('reader', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.noPageForReader'),
    });
  });

  it('reader extrae el texto principal y lo guarda en la pestaña', async () => {
    const text = 'La lectura clara de una página web mejora la concentración. '.repeat(12);
    const tab = makeTab({
      url: 'https://example.com/lectura',
      title: 'Lectura',
      content: `<html><body><nav>Menú</nav><article><p>${text}</p></article></body></html>`,
    });
    const { ctx, state } = makeCommandContext({ tabs: [tab] });

    const log = await processCommand('reader', ctx);

    expect(log.type).toBe('system');
    const guess = detectLanguage(state.tabs[0].readerText);
    expect(log.output).toContain(
      es('out.readerLanguage', {
        language: guess.name,
        code: guess.code.toUpperCase(),
        confidence: Math.round(guess.confidence * 100),
      })
    );
    expect(state.tabs[0].readerText).toContain('concentración');
    expect(log.output).toContain(
      es('out.readerSummary', { summary: summarizeText(state.tabs[0].readerText, 3) })
    );
  });

  it('reader conserva el texto legible multilínea del backend y usa el aviso si no hay texto', async () => {
    const readerText = 'Línea uno de la página\nLínea dos\nLínea tres\nLínea cuatro';
    const withReader = makeCommandContext({
      tabs: [
        makeTab({
          url: 'https://example.com',
          content: '<p>corto</p>',
          readerText,
        }),
      ],
    });
    const log = await processCommand('reader', withReader.ctx);
    expect(log.type).toBe('system');
    expect(withReader.state.tabs[0].readerText).toBe(readerText);

    const empty = makeCommandContext({
      tabs: [makeTab({ url: 'https://example.com', content: '', readerText: '' })],
    });
    const emptyLog = await processCommand('reader', empty.ctx);
    expect(emptyLog.type).toBe('system');
    expect(emptyLog.output).toContain(es('out.noCleanText'));
  });

  it('source exige página abierta y muestra el HTML de la actual', async () => {
    const { ctx } = makeCommandContext();
    await expect(processCommand('source', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.noPageForDom'),
    });

    const loaded = makeCommandContext({
      tabs: [makeTab({ url: 'https://example.com', content: '<html><body>Hola</body></html>' })],
    });
    const log = await processCommand('source', loaded.ctx);
    expect(log.type).toBe('stdout');
    expect(log.output).toContain('<html><body>Hola</body></html>');
  });
});

describe('processCommand: pestañas, historial y recarga', () => {
  it('crea pestañas web y de terminal y activa la nueva', async () => {
    const { ctx, state } = makeCommandContext();

    const term = await processCommand('tab new terminal', ctx);
    expect(term.type).toBe('system');
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs[1].kind).toBe('terminal');
    expect(state.tabs[1].title).toBe('Terminal');
    expect(state.activeTabId).toBe(state.tabs[1].id);

    const web = await processCommand('tab new web about:blank', ctx);
    expect(web.type).toBe('system');
    expect(state.tabs[2]).toMatchObject({ kind: 'web', url: 'about:blank', title: 'Nueva Pestaña' });
    expect(state.activeTabId).toBe(state.tabs[2].id);
  });

  it('lista, cambia y cierra pestañas', async () => {
    const first = makeTab({ id: 'tab_1', title: 'Uno', url: 'https://uno.example', statusCode: 200 });
    const second = makeTab({ id: 'tab_2', kind: 'terminal', title: 'Dos', url: 'about:blank' });
    const { ctx, state } = makeCommandContext({ tabs: [first, second], activeTabId: 'tab_1' });

    const list = await processCommand('tab', ctx);
    expect(list.type).toBe('stdout');
    expect(list.output).toContain('Uno');
    expect(list.output).toContain('TERM');
    expect(list.output).toContain('HTTP 200');

    await expect(processCommand('tab switch', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.tabIndexInvalid', { max: 2 }),
    });
    await expect(processCommand('tab switch 9', ctx)).resolves.toMatchObject({ type: 'stderr' });

    const switched = await processCommand('tab switch 2', ctx);
    expect(switched.type).toBe('system');
    expect(state.activeTabId).toBe('tab_2');

    const closed = await processCommand('tab close tab_2', ctx);
    expect(closed.type).toBe('system');
    expect(state.tabs.map((t: any) => t.id)).toEqual(['tab_1']);
    expect(state.activeTabId).toBe('tab_1');
  });

  it('impide cerrar la última pestaña', async () => {
    const { ctx } = makeCommandContext();
    await expect(processCommand('tab close', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.cannotCloseLastTab'),
    });
  });

  it('back y forward recorren el historial de la pestaña', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sin red')));
    const none = makeCommandContext();
    await expect(processCommand('back', none.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.noPreviousPage'),
    });
    await expect(processCommand('forward', none.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.noNextPage'),
    });

    const toStart = makeCommandContext({
      tabs: [
        makeTab({
          url: 'https://b.example',
          history: ['about:blank', 'https://b.example'],
          historyIndex: 1,
        }),
      ],
    });
    const startLog = await processCommand('back', toStart.ctx);
    expect(startLog.output).toBe(es('out.backTo', { url: 'about:blank' }));
    expect(toStart.tab().url).toBe('about:blank');
    expect(toStart.tab().historyIndex).toBe(0);

    const toPage = makeCommandContext({
      tabs: [
        makeTab({
          url: 'https://b.example',
          history: ['https://a.example', 'https://b.example'],
          historyIndex: 1,
        }),
      ],
    });
    const backLog = await processCommand('back', toPage.ctx);
    expect(backLog.output).toContain(es('out.backTo', { url: 'https://a.example' }));
    expect(toPage.tab().url).toBe('https://a.example');
    expect(toPage.tab().historyIndex).toBe(0);

    const forwardStart = makeCommandContext({
      tabs: [
        makeTab({
          url: 'https://a.example',
          history: ['https://a.example', 'about:blank'],
          historyIndex: 0,
        }),
      ],
    });
    const forwardLog = await processCommand('forward', forwardStart.ctx);
    expect(forwardLog.output).toBe(es('out.forwardTo', { url: 'about:blank' }));
    expect(forwardStart.tab().url).toBe('about:blank');
    expect(forwardStart.tab().historyIndex).toBe(1);

    const forwardPage = makeCommandContext({
      tabs: [
        makeTab({
          url: 'https://a.example',
          history: ['https://a.example', 'https://b.example'],
          historyIndex: 0,
        }),
      ],
    });
    const pageLog = await processCommand('forward', forwardPage.ctx);
    expect(pageLog.output).toContain(es('out.forwardTo', { url: 'https://b.example' }));
    expect(forwardPage.tab().url).toBe('https://b.example');
  });

  it('reload recarga la URL normal y repite la búsqueda interna', async () => {
    const blank = makeCommandContext();
    await expect(processCommand('reload', blank.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.nothingToReload'),
    });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sin red')));
    const page = makeCommandContext({
      tabs: [makeTab({ url: 'https://example.com', history: ['https://example.com'], historyIndex: 0 })],
    });
    const pageLog = await processCommand('reload', page.ctx);
    expect(pageLog.type).toBe('webpage');
    expect(page.tab().url).toBe('https://example.com');

    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/search': () =>
          jsonResponse({ results: [], provider: 'DuckDuckGo', images: [] }),
      })
    );
    const searchUrl = buildTerminusSearchUrl('patos');
    const search = makeCommandContext({
      tabs: [
        makeTab({
          url: searchUrl,
          history: ['about:blank', searchUrl],
          historyIndex: 1,
        }),
      ],
    });
    const searchLog = await processCommand('reload', search.ctx);
    expect(searchLog.type).toBe('webpage');
    expect(search.tab().search?.query).toBe('patos');
    expect(search.tab().historyIndex).toBe(1);

    const emptySearch = makeCommandContext({
      tabs: [makeTab({ url: TERMINUS_SEARCH_URL, history: [TERMINUS_SEARCH_URL], historyIndex: 0 })],
    });
    const home = await processCommand('reload', emptySearch.ctx);
    expect(home.type).toBe('system');
    expect(emptySearch.tab().url).toBe('about:blank');
  });
});

describe('processCommand: marcadores, historial de comandos, scripts, log y tema', () => {
  it('añade, lista y elimina marcadores', async () => {
    const { ctx, state } = makeCommandContext();
    const emptyList = await processCommand('bookmark', ctx);
    expect(emptyList.output).toContain(es('out.bookmarkEmpty'));

    await processCommand('bookmark add Ejemplo https://example.com', ctx);
    expect(state.bookmarks).toHaveLength(1);
    expect(state.bookmarks[0]).toMatchObject({ title: 'Ejemplo', url: 'https://example.com' });

    await new Promise((resolve) => setTimeout(resolve, 5));
    await processCommand('bookmarks add', ctx);
    expect(state.bookmarks[1]).toMatchObject({ url: 'about:blank' });

    const list = await processCommand('bookmarks list', ctx);
    expect(list.output).toContain('Ejemplo');

    await processCommand(`bookmark del ${state.bookmarks[0].id}`, ctx);
    expect(state.bookmarks).toHaveLength(1);

    await processCommand(`bookmark remove "${state.bookmarks[0].title}"`, ctx);
    expect(state.bookmarks).toHaveLength(0);
  });

  it('muestra, filtra y limpia el historial persistente de comandos', async () => {
    localStorage.setItem(HISTORY_STORAGE_KEY, '[]');
    const { ctx } = makeCommandContext();
    await expect(processCommand('history', ctx)).resolves.toMatchObject({
      type: 'stdout',
      output: es('out.historyEmptyStorage'),
    });

    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(['echo uno', 'goto dos', 'echo tres']));
    const list = await processCommand('history', ctx);
    expect(list.output).toContain('echo uno');
    const numeric = await processCommand('history 2', ctx);
    expect(numeric.output).toContain('echo tres');

    const filtered = await processCommand('history search tres', ctx);
    expect(filtered.output).toContain('echo tres');
    expect(filtered.output).not.toContain('goto dos');

    const direct = await processCommand('history tres', ctx);
    expect(direct.output).toContain('echo tres');

    await expect(processCommand('history buscar zzz', ctx)).resolves.toMatchObject({
      type: 'stdout',
      output: es('out.historyNoMatch', { filter: 'zzz' }),
    });

    const cleared = await processCommand('history clear', ctx);
    expect(cleared.output).toBe(es('out.historyCleared'));
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe('[]');
  });

  it('lista y ejecuta scripts, y abre teclado y seguridad', async () => {
    const script = { id: 's1', name: 'Limpieza', steps: ['home', 'echo'] };
    const { ctx, calls } = makeCommandContext({ scripts: [script] });

    const list = await processCommand('script', ctx);
    expect(calls.openScripts).toHaveBeenCalledTimes(1);
    expect(list.output).toContain('Limpieza');

    await expect(processCommand('script run inexistente', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.scriptNotFound', { name: 'inexistente' }),
    });

    const run = await processCommand('script run limpieza', ctx);
    expect(calls.runAutomatedScript).toHaveBeenCalledWith(script);
    expect(run.output).toBe(es('out.scriptStarting', { name: 'Limpieza' }));

    await processCommand('binds', ctx);
    expect(calls.openShortcuts).toHaveBeenCalledTimes(1);
    await processCommand('shortcuts', ctx);
    expect(calls.openShortcuts).toHaveBeenCalledTimes(2);

    await processCommand('vault status', ctx);
    await processCommand('security', ctx);
    await processCommand('mfa', ctx);
    expect(calls.openSecurity).toHaveBeenCalledTimes(3);
  });

  it('exporta y resume los registros de actividad', async () => {
    const { ctx, calls } = makeCommandContext({
      activityLogs: [
        {
          id: 'a1',
          timestamp: '2026-12-28T10:20:30.000Z',
          level: 'INFO',
          module: 'CLI',
          message: 'Listo',
        },
      ],
    });
    const exportedJson = await processCommand('log export', ctx);
    expect(calls.exportLogs).toHaveBeenLastCalledWith('json');
    expect(exportedJson.output).toBe(es('out.logExporting', { format: 'JSON' }));

    await processCommand('log export --txt', ctx);
    expect(calls.exportLogs).toHaveBeenLastCalledWith('txt');

    const listed = await processCommand('log', ctx);
    expect(listed.output).toContain('CLI: Listo');

    const empty = makeCommandContext();
    const emptyLog = await processCommand('log', empty.ctx);
    expect(emptyLog.output).toContain(es('out.logEmpty'));
  });

  it('cambia tema, B&N y sonido', async () => {
    const { ctx, state } = makeCommandContext();

    await processCommand('bw', ctx);
    expect(state.currentThemeId).toBe('black-and-white');
    await processCommand('blanco y negro', ctx);
    expect(state.currentThemeId).toBe('black-and-white');
    await processCommand('theme matrix', ctx);
    expect(state.currentThemeId).toBe('matrix-dark');
    await processCommand('tema verde', ctx);
    expect(state.currentThemeId).toBe('monochrome-green');
    await expect(processCommand('theme raro', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.themeUsage'),
    });
    await expect(processCommand('theme', ctx)).resolves.toMatchObject({ type: 'stderr' });

    await processCommand('sound on', ctx);
    expect(state.isMuted).toBe(false);
    await processCommand('sound off', ctx);
    expect(state.isMuted).toBe(true);
    await expect(processCommand('sound raro', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: 'Uso: sound <on|off>',
    });
  });
});

describe('processCommand: python y bash', () => {
  it('python sin código muestra la ayuda', async () => {
    const { ctx } = makeCommandContext();
    await expect(processCommand('python', ctx)).resolves.toMatchObject({
      type: 'stdout',
      output: es('out.pythonBanner'),
    });
  });

  it('python ejecuta código en línea y devuelve stdout o stderr', async () => {
    const okCtx = makeCommandContext();
    const ok = await runPython('python -c print(2+2)', { stdout: '4', stderr: '', exitCode: 0 }, okCtx.ctx);
    expect(ok).toMatchObject({ type: 'stdout', output: '4' });

    const errCtx = makeCommandContext();
    const err = await runPython(
      'python -c print(1)',
      { stdout: '', stderr: 'NameError', exitCode: 1 },
      errCtx.ctx
    );
    expect(err).toMatchObject({ type: 'stderr', output: 'NameError' });
  });

  it('python lee un script del sistema virtual o del workspace', async () => {
    const local = makeCommandContext({
      fileSystem: {
        '/home/user': [{ name: 'script.py', type: 'file', content: 'print(7)' }],
      },
    });
    const localLog = await runPython(
      'python script.py',
      { stdout: '7', stderr: '', exitCode: 0 },
      local.ctx
    );
    expect(localLog.output).toBe('7');

    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/local-fs/read': () =>
          jsonResponse({ path: 'app.py', content: 'print(11)', size: 16, updatedAt: '' }),
      })
    );
    const workspace = makeCommandContext({ currentPath: '/workspace', fileSystem: {} });
    const wsLog = await runPython(
      'python app.py',
      { stdout: '11', stderr: '', exitCode: 0 },
      workspace.ctx
    );
    expect(wsLog.output).toBe('11');
  });

  it('python pasa el texto libre como código si no parece un archivo', async () => {
    const { ctx } = makeCommandContext();
    const log = await runPython(
      'python print(5)',
      { stdout: '5', stderr: '', exitCode: 0 },
      ctx
    );
    expect(log.output).toBe('5');
  });

  it('bash sin script muestra la versión y con script encadena comandos', async () => {
    const { ctx } = makeCommandContext();
    const version = await processCommand('bash', ctx);
    expect(version.output).toContain('GNU bash');

    const chained = await processCommand('bash -c "echo uno && echo dos; echo tres"', ctx);
    expect(chained.type).toBe('stdout');
    expect(chained.output).toBe('uno\ndos\ntres');
  });
});
