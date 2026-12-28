import { afterEach, describe, expect, it, vi } from 'vitest';
import { processCommand } from './commandProcessor';
import { makeCommandContext, makeTab, jsonResponse, routeFetch } from '../test/commandContext';
import { translateConsole } from '../i18n';
import { computeSHA256 } from './crypto';

const es = (key: Parameters<typeof translateConsole>[1], vars?: Record<string, string | number>) =>
  translateConsole('es', key, vars);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('comandos de sistema: monitor, red simulada, extensiones y utilidades', () => {
  it('top/ps abren el monitor y registran la actividad', async () => {
    const { ctx, calls, state } = makeCommandContext();
    const log = await processCommand('top', ctx);
    expect(calls.openMonitor).toHaveBeenCalledTimes(1);
    expect(log.type).toBe('system');
    expect(state.activityLogs).toHaveLength(1);
    expect(state.activityLogs[0]).toMatchObject({ level: 'SYS', module: 'MONITOR' });

    await processCommand('tasklist', ctx);
    expect(calls.openMonitor).toHaveBeenCalledTimes(2);
  });

  it('ipconfig y ping muestran la configuración y el destino pedido', async () => {
    const { ctx } = makeCommandContext();
    const ip = await processCommand('ipconfig', ctx);
    expect(ip.type).toBe('stdout');
    expect(ip.output).toContain('192.168.1.105');

    const pingDefault = await processCommand('ping', ctx);
    expect(pingDefault.output).toContain('1.1.1.1');

    const pingCustom = await processCommand('ping example.com', ctx);
    expect(pingCustom.output).toContain('example.com');
    expect(pingCustom.output).toContain('perdidos = 0');
  });

  it('ext lista extensiones, las activa y valida el nombre al instalar', async () => {
    const extensions = [
      { id: 'scrape', name: 'Scrape', version: '1.0', author: 'Terminus', installed: false },
      { id: 'dns', name: 'DNS', version: '1.0', author: 'Terminus', installed: true },
    ];
    const { ctx, calls, state } = makeCommandContext({ extensions });

    const list = await processCommand('ext', ctx);
    expect(calls.openExtensions).toHaveBeenCalledTimes(1);
    expect(list.type).toBe('stdout');
    expect(list.output).toContain('Scrape');
    expect(list.output).toContain('DNS');

    await expect(processCommand('ext install', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.extInstallUsage'),
    });

    const installed = await processCommand('ext install scrape', ctx);
    expect(installed.type).toBe('system');
    expect(installed.output).toBe(es('out.extActivated', { name: 'scrape' }));
    expect(state.extensions[0].installed).toBe(true);

    await processCommand('ext install terminus', ctx);
    expect(state.extensions.every((e: any) => e.installed)).toBe(true);
  });

  it('json-pretty formatea, valida JSON y pide argumentos', async () => {
    const { ctx } = makeCommandContext();
    await expect(processCommand('json-pretty', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.jsonPrettyUsage'),
    });
    const pretty = await processCommand(`jq '{"a":1}'`, ctx);
    expect(pretty.type).toBe('stdout');
    expect(JSON.parse(pretty.output)).toEqual({ a: 1 });
    const broken = await processCommand('json-pretty {roto', ctx);
    expect(broken.type).toBe('stderr');
    expect(broken.output).toContain('Error de sintaxis JSON:');
  });

  it('base64 codifica, decodifica y explica los errores', async () => {
    const { ctx } = makeCommandContext();
    const encoded = await processCommand('base64 -e hola mundo', ctx);
    expect(encoded).toMatchObject({ type: 'stdout', output: btoa('hola mundo') });

    const decoded = await processCommand('base64 -d aG9sYQ==', ctx);
    expect(decoded).toMatchObject({ type: 'stdout', output: 'hola' });

    await expect(processCommand('base64 -d !!!', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.base64Invalid'),
    });
    await expect(processCommand('base64 -e', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.base64Usage'),
    });
    await expect(processCommand('base64 raro', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.base64Usage'),
    });
  });

  it('hash calcula el SHA-256 real del texto y pide texto', async () => {
    const { ctx } = makeCommandContext();
    await expect(processCommand('hash', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.hashUsage'),
    });
    const log = await processCommand('hash hola mundo', ctx);
    expect(log.type).toBe('stdout');
    expect(log.output).toContain(await computeSHA256('hola mundo'));
  });

  it('dns consulta el endpoint, muestra registros y usa el respaldo si falla', async () => {
    const routes = {
      '/api/dns': () =>
        jsonResponse({
          host: 'example.com',
          latencyMs: 12,
          timestamp: '2026-12-28T10:00:00.000Z',
          records: [{ address: '93.184.216.34', family: 4 }],
        }),
    };
    vi.stubGlobal('fetch', routeFetch(routes));
    const { ctx } = makeCommandContext();
    await expect(processCommand('dns', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.dnsUsage'),
    });
    const ok = await processCommand('dns example.com', ctx);
    expect(ok.type).toBe('stdout');
    expect(ok.output).toContain('93.184.216.34');
    expect(ok.output).toContain('IPv4');

    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/dns': () =>
          jsonResponse({ host: 'sinregistros.test', latencyMs: 5, timestamp: 't', records: [] }),
      })
    );
    const noRecords = await processCommand('dns sinregistros.test', ctx);
    expect(noRecords.output).toContain(es('out.dnsNoRecords'));

    vi.stubGlobal(
      'fetch',
      routeFetch({ '/api/dns': () => jsonResponse({}, { status: 500 }) })
    );
    const fallback = await processCommand('dns caido.test', ctx);
    expect(fallback.output).toBe(es('out.dnsFallback', { host: 'caido.test' }));

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sin red')));
    const offline = await processCommand('dns offline.test', ctx);
    expect(offline.output).toBe(es('out.dnsFallback', { host: 'offline.test' }));
  });

  it('speedtest registra la actividad y scrape usa la URL o la pestaña activa', async () => {
    const { ctx, state } = makeCommandContext();
    const speed = await processCommand('speedtest', ctx);
    expect(speed.type).toBe('stdout');
    expect(state.activityLogs.some((l: any) => l.module === 'NETWORK')).toBe(true);

    await expect(processCommand('scrape', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.scrapeUsage'),
    });

    const explicit = await processCommand('scrape https://example.com', ctx);
    expect(explicit.type).toBe('stdout');
    expect(explicit.output).toContain('https://example.com');

    const withTab = makeCommandContext({
      tabs: [makeTab({ id: 'tab_1', url: 'https://tab.example' })],
    });
    const fromTab = await processCommand('scrape', withTab.ctx);
    expect(fromTab.type).toBe('stdout');
    expect(fromTab.output).toContain('https://tab.example');
  });
});

describe('comandos de red y texto: curl, resumir, idioma y traducir', () => {
  it('curl muestra el uso si falta el destino y acepta -X mayúsculas', async () => {
    const { ctx } = makeCommandContext();
    const bodies: any[] = [];
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/proxy': (_url, init) => {
          bodies.push(init);
          return jsonResponse({
            status: 201,
            statusText: 'Created',
            headers: { 'content-type': 'application/json', 'x-extra': '1' },
            sizeBytes: 20,
            latencyMs: 30,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({ ok: true }),
          });
        },
      })
    );

    await expect(processCommand('curl', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.curlUsage'),
    });

    const log = await processCommand('curl -X post api.example.com/datos', ctx);
    expect(log.type).toBe('stdout');
    expect(log.output).toContain('POST');
    expect(log.output).toContain('api.example.com');
    expect(log.output).toContain('201');
    expect(log.output).toContain('"ok": true');
    expect(log.output).toContain('< content-type: application/json');
    expect(bodies.length).toBe(1);
  });

  it('curl trunca cuerpos largos, conserva el cuerpo no JSON y cae a statusText', async () => {
    const longBody = 'x'.repeat(3500);
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/proxy': () =>
          jsonResponse({
            status: 200,
            statusText: 'OK',
            headers: {},
            sizeBytes: longBody.length,
            latencyMs: 5,
            contentType: 'text/plain',
            body: longBody,
          }),
      })
    );
    const { ctx, state } = makeCommandContext();
    const log = await processCommand('fetch https://largo.example/texto', ctx);
    expect(log.output).toContain(es('out.curlTruncated'));
    expect(log.output.length).toBeLessThan(longBody.length + 2000);

    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/proxy': () =>
          jsonResponse(
            { message: 'recurso prohibido' },
            { status: 403, statusText: 'Forbidden' }
          ),
      })
    );
    const denied = await processCommand('curl https://example.com/privado', ctx);
    expect(denied.type).toBe('stderr');
    expect(denied.output).toBe(
      es('out.curlRequestError', { target: 'https://example.com/privado', message: 'recurso prohibido' })
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 500,
        statusText: 'Fallo interno',
        json: async () => {
          throw new Error('sin JSON');
        },
      }))
    );
    const noJson = await processCommand('curl https://example.com/error-json', ctx);
    expect(noJson.output).toContain('Fallo interno');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sin conexión')));
    const offline = await processCommand('curl https://example.com/caido', ctx);
    expect(offline.type).toBe('stderr');
    expect(offline.output).toContain('sin conexión');
    expect(state.activityLogs.some((l: any) => l.module === 'CURL')).toBe(true);
  });

  it('resumir exige texto y resume el contenido de la pestaña activa', async () => {
    const { ctx, state } = makeCommandContext();
    await expect(processCommand('resumir', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.noTextForSummary'),
    });

    const readerText =
      'Las redes neuronales aprenden patrones complejos a partir de datos. ' +
      'Los modelos profundos mejoran con más ejemplos y mejor entrenamiento. ' +
      'La evaluación debe medir la calidad en datos que no se usaron antes. ' +
      'Un buen diseño experimental evita conclusiones engañosas y costosas.';
    const withTab = makeCommandContext({
      tabs: [makeTab({ id: 'tab_1', readerText })],
    });
    const log = await processCommand('summary', withTab.ctx);
    expect(log.type).toBe('system');
    expect(log.output).toBeTruthy();
    expect(withTab.state.tabs[0].readerText).toBe(readerText);

    const withHtml = makeCommandContext({
      tabs: [makeTab({ id: 'tab_1', url: 'https://example.com', content: '<p>hola</p>', readerText: '' })],
    });
    const htmlLog = await processCommand('resumen', withHtml.ctx);
    expect(htmlLog.type).toBe('stderr');
    expect(state.activityLogs).toEqual([]);
  });

  it('idioma detecta el idioma del texto de la pestaña', async () => {
    const { ctx } = makeCommandContext({
      tabs: [
        makeTab({
          id: 'tab_1',
          readerText:
            'El navegador de terminal permite leer la web con calma y sin distracciones, ' +
            'mientras conserva la consola y el historial de la sesión.',
        }),
      ],
    });
    const log = await processCommand('idioma', ctx);
    expect(log.type).toBe('system');
    expect(log.output.length).toBeGreaterThan(0);
  });

  it('traducir pide texto, respeta el 503, informa errores y usa el destino correcto', async () => {
    const spanishText =
      'El navegador de terminal permite leer la web con calma mientras conserva la consola y el historial de la sesión.';
    const requests: any[] = [];
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/translate': (_url, init) => {
          requests.push(JSON.parse(String(init.body)));
          return jsonResponse({ text: 'The terminal browser lets you read the web calmly.' });
        },
      })
    );

    const empty = makeCommandContext();
    await expect(processCommand('traducir', empty.ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.translateNoText'),
    });

    const { ctx } = makeCommandContext({
      tabs: [makeTab({ id: 'tab_1', readerText: spanishText })],
    });
    const log = await processCommand('traducir', ctx);
    expect(log.type).toBe('system');
    expect(log.notice).toBe(true);
    expect(log.output).toContain('The terminal browser');
    expect(requests[0]).toMatchObject({ target: 'en' });

    const custom = await processCommand('translate fr', ctx);
    expect(custom.type).toBe('system');
    expect(requests[1]).toMatchObject({ target: 'fr' });

    vi.stubGlobal(
      'fetch',
      routeFetch({ '/api/translate': () => jsonResponse({ message: 'sin proveedor' }, { status: 503 }) })
    );
    await expect(processCommand('traducir', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.translateNotConfigured'),
    });

    vi.stubGlobal(
      'fetch',
      routeFetch({ '/api/translate': () => jsonResponse({ message: 'idioma no soportado' }, { status: 400 }) })
    );
    await expect(processCommand('traducir', ctx)).resolves.toMatchObject({
      type: 'stderr',
      output: es('out.translateError', { message: 'idioma no soportado' }),
    });

    vi.stubGlobal(
      'fetch',
      routeFetch({ '/api/translate': () => jsonResponse({ text: 42 }) })
    );
    const badShape = await processCommand('traducir', ctx);
    expect(badShape.type).toBe('stderr');
    expect(badShape.output).toContain('HTTP 200');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('red caída')));
    const offline = await processCommand('traducir', ctx);
    expect(offline.type).toBe('stderr');
    expect(offline.output).toBe(es('out.translateError', { message: 'red caída' }));
  });

  it('traducir en inglés usa español por defecto y trunca respuestas muy largas', async () => {
    const englishText =
      'The terminal browser lets you read the web calmly while keeping the console and the session history.';
    const longTranslation = 'palabra '.repeat(300);
    vi.stubGlobal(
      'fetch',
      routeFetch({
        '/api/translate': () => jsonResponse({ text: longTranslation }),
      })
    );
    const { ctx } = makeCommandContext({
      tabs: [makeTab({ id: 'tab_1', readerText: englishText })],
    });

    const log = await processCommand('traducir', ctx);
    expect(log.type).toBe('system');
    expect(log.output).toContain(es('out.translateTruncated'));
  });

  it('traducir rechaza respuestas sin texto y error desconocido en forma no-Error', async () => {
    const spanishText =
      'El navegador de terminal permite leer la web con calma mientras conserva la consola y el historial de la sesión.';
    vi.stubGlobal(
      'fetch',
      routeFetch({ '/api/translate': () => jsonResponse({}) })
    );
    const { ctx } = makeCommandContext({
      tabs: [makeTab({ id: 'tab_1', readerText: spanishText })],
    });
    const missingText = await processCommand('traducir', ctx);
    expect(missingText.type).toBe('stderr');
    expect(missingText.output).toContain('HTTP 200');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue('texto suelto'));
    const thrownString = await processCommand('traducir', ctx);
    expect(thrownString.type).toBe('stderr');
    expect(thrownString.output).toBe(es('out.translateError', { message: 'texto suelto' }));
  });
});
