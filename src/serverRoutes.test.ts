import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closePinnedAgents } from './utils/serverSecurity';

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

type HttpResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  buffer: Buffer;
};

const ENV_KEYS = [
  'NODE_ENV',
  'TERMINUS_SERVER_NO_AUTOSTART',
  'TERMINUS_ALLOW_PRIVATE',
  'TERMINUS_BLOCK_PRIVATE',
  'TERMINUS_NETWORK_POLICY',
  'TERMINUS_SEARCH_INDEX_DIR',
  'TERMINUS_WORKSPACE_ROOT',
  'TERMINUS_DIST_DIR',
  'TERMINUS_TRANSLATE_URL',
  'TERMINUS_TRANSLATE_API_KEY',
  'HOST',
  'PORT',
];

const request = (
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<HttpResponse> =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: init.method ?? 'GET',
        headers: init.headers ?? {},
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: buffer.toString('utf8'),
            buffer,
          });
        });
      }
    );
    req.setTimeout(15000, () => req.destroy(new Error(`Timeout al consultar ${url}`)));
    req.once('error', reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });

const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('El fixture no expuso un puerto TCP.'));
        return;
      }
      resolve(address.port);
    });
  });

const closeServer = (server: http.Server | undefined): Promise<void> =>
  new Promise((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });

describe('servidor Express en proceso', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let fixture: http.Server | undefined;
  let fixtureOrigin = '';
  let handle: Awaited<ReturnType<typeof import('../server').startServer>> | undefined;
  let baseUrl = '';
  let sessionCookie = '';
  let apiToken = '';
  let workspaceDir = '';
  let indexDir = '';
  let distDir = '';
  let serverModule: typeof import('../server');
  let startServer: typeof import('../server').startServer;

  const authed = (extra: Record<string, string> = {}) => ({
    Cookie: sessionCookie,
    ...extra,
  });

  const jsonOf = (response: HttpResponse) => JSON.parse(response.body);

  beforeAll(async () => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];

    workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'terminus-server-ws-'));
    indexDir = await mkdtemp(path.join(os.tmpdir(), 'terminus-server-index-'));
    distDir = await mkdtemp(path.join(os.tmpdir(), 'terminus-server-dist-'));
    await writeFile(path.join(distDir, 'index.html'), '<!doctype html><title>SPA</title><div id="root"></div>');
    await mkdir(path.join(workspaceDir, 'sub'));
    await writeFile(path.join(workspaceDir, 'hola.txt'), 'contenido de prueba');

    fixture = http.createServer((req, res) => {
      const url = req.url ?? '/';
      if (url === '/img.png') {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(PNG_BYTES.length) });
        res.end(PNG_BYTES);
        return;
      }
      if (url === '/plain') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end('  {"hola":"mundo"}  ');
        return;
      }
      if (url === '/page') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><html><head><title>Página de Prueba</title>' +
            '<script>window.__malo = 1;</script>' +
            '<meta property="og:image" content="/og.png">' +
            '</head><body>' +
            '<h1>Cabecera principal</h1>' +
            '<p>Este es un párrafo suficientemente largo para aparecer en el resumen extraído de la página.</p>' +
            '<img src="/img.png" alt="Foto real">' +
            '<img src="/img.png" alt="Repetida">' +
            '<img src="data:image/png;base64,AAAA" alt="Inline">' +
            '<a href="/otro">Enlace relativo</a>' +
            '<a href="https://example.org/abs">Enlace absoluto</a>' +
            '<a href="#frag">Ancla</a>' +
            '<a href="javascript:void(0)">Malo</a>' +
            '<a href="/otro">Duplicado</a>' +
            '<iframe src="https://malo.test"></iframe>' +
            '<ul><li>Uno</li><li>Dos</li></ul>' +
            '</body></html>'
        );
        return;
      }
      if (url === '/site' || url === '/site/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><html><head><title>Semilla</title></head><body>' +
            '<p>Contenido extenso sobre redes neuronales y aprendizaje profundo para indexar en local sin salir del equipo.</p>' +
            '<a href="/site/child">Detalle</a></body></html>'
        );
        return;
      }
      if (url === '/site/child') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><html><head><title>Detalle</title></head><body>' +
            '<p>Detalle sobre redes convolucionales y vision artificial para indexar correctamente la pagina del sitio.</p>' +
            '</body></html>'
        );
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('no existe');
    });
    fixtureOrigin = `http://127.0.0.1:${await listen(fixture)}`;

    process.env.NODE_ENV = 'production';
    process.env.TERMINUS_SERVER_NO_AUTOSTART = '1';
    process.env.TERMINUS_ALLOW_PRIVATE = '1';
    process.env.TERMINUS_BLOCK_PRIVATE = '0';
    process.env.TERMINUS_NETWORK_POLICY = 'local';
    process.env.TERMINUS_WORKSPACE_ROOT = workspaceDir;
    process.env.TERMINUS_SEARCH_INDEX_DIR = indexDir;
    process.env.TERMINUS_DIST_DIR = distDir;
    delete process.env.TERMINUS_TRANSLATE_URL;
    delete process.env.TERMINUS_TRANSLATE_API_KEY;

    serverModule = await import('../server');
    startServer = serverModule.startServer;
    handle = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
    baseUrl = `http://127.0.0.1:${handle.port}`;

    const session = await request(`${baseUrl}/api/session`);
    expect(session.status).toBe(200);
    apiToken = jsonOf(session).token;
    const setCookie = session.headers['set-cookie'];
    const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    sessionCookie = (cookieHeader ?? '').split(';')[0];
    expect(sessionCookie).toContain('terminus_local_session=');
  }, 30000);

  beforeEach(() => {
    // El setup global stubea `fetch` con stats; aquí estorba a las rutas que
    // hablan con el fixture por red real o con un fetch propio.
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await handle?.close();
    await closeServer(fixture);
    await closePinnedAgents();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await rm(workspaceDir, { recursive: true, force: true });
    await rm(indexDir, { recursive: true, force: true });
    await rm(distDir, { recursive: true, force: true });
  });

  it('sirve la SPA estática y el runner de Python con su CSP', async () => {
    const index = await request(`${baseUrl}/`);
    expect(index.status).toBe(200);
    expect(index.body).toContain('<div id="root"></div>');
    expect(index.headers['x-content-type-options']).toBe('nosniff');
    expect(index.headers['referrer-policy']).toBe('no-referrer');

    const runner = await request(`${baseUrl}/python-runner.html`);
    expect(runner.status).toBe(200);
    expect(runner.headers['content-type']).toContain('text/html');
    expect(String(runner.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(runner.headers['cache-control']).toBe('no-store');
  });

  it('exige cookie de sesión, mismo origen y token para las APIs locales', async () => {
    const badOrigin = await request(`${baseUrl}/api/session`, { headers: { Origin: 'https://malo.test' } });
    expect(badOrigin.status).toBe(403);

    const noCookie = await request(`${baseUrl}/api/system-stats`);
    expect(noCookie.status).toBe(401);
    expect(jsonOf(noCookie).error).toContain('Sesión local');

    const crossSite = await request(`${baseUrl}/api/system-stats`, {
      headers: authed({ 'Sec-Fetch-Site': 'cross-site' }),
    });
    expect(crossSite.status).toBe(403);

    const noToken = await request(`${baseUrl}/api/local-fs/list`, { headers: authed() });
    expect(noToken.status).toBe(403);
    expect(jsonOf(noToken).error).toContain('Token de sesión local');

    const badToken = await request(`${baseUrl}/api/local-fs/list`, {
      headers: authed({ 'X-Terminus-Token': 'incorrecto' }),
    });
    expect(badToken.status).toBe(403);

    const stats = await request(`${baseUrl}/api/system-stats`, { headers: authed() });
    expect(stats.status).toBe(200);
    expect(jsonOf(stats).memory.total).toBeGreaterThan(0);
    expect(jsonOf(stats).platform).toBe(process.platform);
  });

  it('lista, lee, escribe y crea directorios en el workspace sin salir de él', async () => {
    const token = { 'X-Terminus-Token': apiToken };
    const list = await request(`${baseUrl}/api/local-fs/list`, { headers: authed(token) });
    expect(list.status).toBe(200);
    expect(jsonOf(list).items.map((item: { name: string }) => item.name)).toEqual(['sub', 'hola.txt']);

    const sub = await request(`${baseUrl}/api/local-fs/list?dir=sub`, { headers: authed(token) });
    expect(sub.status).toBe(200);
    expect(jsonOf(sub).currentDir).toBe('sub');

    const escaped = await request(`${baseUrl}/api/local-fs/list?dir=../../`, { headers: authed(token) });
    expect(escaped.status).toBe(200);
    expect(jsonOf(escaped).currentDir).toBe('.');

    const read = await request(`${baseUrl}/api/local-fs/read?file=hola.txt`, { headers: authed(token) });
    expect(read.status).toBe(200);
    expect(jsonOf(read).content).toBe('contenido de prueba');

    expect((await request(`${baseUrl}/api/local-fs/read`, { headers: authed(token) })).status).toBe(400);
    expect((await request(`${baseUrl}/api/local-fs/read?file=sub`, { headers: authed(token) })).status).toBe(400);
    expect((await request(`${baseUrl}/api/local-fs/read?file=no-existe.txt`, { headers: authed(token) })).status).toBe(500);

    const write = await request(`${baseUrl}/api/local-fs/write`, {
      method: 'POST',
      headers: authed({ ...token, 'Content-Type': 'application/json' }),
      body: JSON.stringify({ file: 'nuevo.txt', content: 'escrito' }),
    });
    expect(write.status).toBe(200);
    expect(await readFile(path.join(workspaceDir, 'nuevo.txt'), 'utf8')).toBe('escrito');

    const writeNoFile = await request(`${baseUrl}/api/local-fs/write`, {
      method: 'POST',
      headers: authed({ ...token, 'Content-Type': 'application/json' }),
      body: JSON.stringify({ content: 'x' }),
    });
    expect(writeNoFile.status).toBe(400);

    const mkdir = await request(`${baseUrl}/api/local-fs/mkdir`, {
      method: 'POST',
      headers: authed({ ...token, 'Content-Type': 'application/json' }),
      body: JSON.stringify({ dir: 'carpeta/nueva' }),
    });
    expect(mkdir.status).toBe(200);
    const mkdirNoDir = await request(`${baseUrl}/api/local-fs/mkdir`, {
      method: 'POST',
      headers: authed({ ...token, 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    expect(mkdirNoDir.status).toBe(400);
  });

  it('guarda, restaura y valida la bóveda cifrada en memoria', async () => {
    const token = { 'X-Terminus-Token': apiToken };
    const headers = authed({ ...token, 'Content-Type': 'application/json' });
    const empty = await request(`${baseUrl}/api/vault/restore`, { headers: authed(token) });
    expect(empty.status).toBe(404);

    const bad = await request(`${baseUrl}/api/vault/backup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(bad.status).toBe(400);

    const backup = await request(`${baseUrl}/api/vault/backup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ encryptedPayload: 'cifrado', hash: 'abc', mfaVerified: true }),
    });
    expect(backup.status).toBe(200);
    expect(jsonOf(backup).success).toBe(true);

    const restored = await request(`${baseUrl}/api/vault/restore`, { headers: authed(token) });
    expect(restored.status).toBe(200);
    expect(jsonOf(restored)).toMatchObject({ data: 'cifrado', hash: 'abc', mfaEnabled: true });

    const crossSite = await request(`${baseUrl}/api/vault/restore`, {
      headers: authed({ ...token, 'Sec-Fetch-Site': 'cross-site' }),
    });
    expect(crossSite.status).toBe(403);
  });

  it('proxy: valida la URL y devuelve texto, enlaces, imágenes y metadatos del HTML', async () => {
    expect((await request(`${baseUrl}/api/proxy`, { headers: authed() })).status).toBe(400);
    expect((await request(`${baseUrl}/api/proxy?url=ftp%3A%2F%2Fx.test`, { headers: authed() })).status).toBe(400);
    expect(
      (await request(`${baseUrl}/api/proxy?url=${encodeURIComponent('http://169.254.169.254/latest')}`, { headers: authed() })).status
    ).toBe(403);

    const page = await request(`${baseUrl}/api/proxy?url=${encodeURIComponent(`${fixtureOrigin}/page`)}`, {
      headers: authed(),
    });
    expect(page.status).toBe(200);
    const body = jsonOf(page);
    expect(body.ok).toBe(true);
    expect(body.extracted.title).toBe('Página de Prueba');
    expect(body.extracted.headings).toContain('Cabecera principal');
    expect(body.extracted.paragraphs.length).toBeGreaterThan(0);
    expect(body.extracted.links.map((link: { href: string }) => link.href)).toContain(`${fixtureOrigin}/otro`);
    expect(body.extracted.images.map((image: { src: string }) => image.src)).toEqual(
      expect.arrayContaining([`${fixtureOrigin}/img.png`, `${fixtureOrigin}/og.png`])
    );
    expect(body.text).toContain('Enlace relativo');
    expect(body.body).not.toContain('Malos');
    expect(body.structuredHtml).toContain('Cabecera principal');
    expect(body.frameable).toBe(true);

    const plain = await request(`${baseUrl}/api/proxy?url=${encodeURIComponent(`${fixtureOrigin}/plain`)}`, {
      headers: authed(),
    });
    expect(plain.status).toBe(200);
    expect(jsonOf(plain).text).toBe('{"hola":"mundo"}');
    expect(jsonOf(plain).frameable).toBe(false);
    expect(jsonOf(plain).structuredHtml).toBe('');

    const missing = await request(`${baseUrl}/api/proxy?url=${encodeURIComponent(`${fixtureOrigin}/missing`)}`, {
      headers: authed(),
    });
    expect(missing.status).toBe(200);
    expect(jsonOf(missing).ok).toBe(false);
    expect(jsonOf(missing).status).toBe(404);
  });

  it('proxy: responde 502 si el destino no se alcanza', async () => {
    const fail = await request(`${baseUrl}/api/proxy?url=${encodeURIComponent('http://127.0.0.1:1/x')}`, {
      headers: authed(),
    });
    expect(fail.status).toBe(502);
    expect(jsonOf(fail).error).toBe('Proxy Fetch Failed');
  });

  it('imagen: exige sesión, valida destino y devuelve el binario con su tipo', async () => {
    const noCookie = await request(`${baseUrl}/api/image?url=${encodeURIComponent(`${fixtureOrigin}/img.png`)}`);
    expect(noCookie.status).toBe(401);
    const missing = await request(`${baseUrl}/api/image`, { headers: authed() });
    expect(missing.status).toBe(400);
    const invalid = await request(`${baseUrl}/api/image?url=no-es-url`, { headers: authed() });
    expect(invalid.status).toBe(400);
    const protocol = await request(`${baseUrl}/api/image?url=${encodeURIComponent('ftp://x.test/a.png')}`, {
      headers: authed(),
    });
    expect(protocol.status).toBe(400);
    const metadata = await request(
      `${baseUrl}/api/image?url=${encodeURIComponent('http://169.254.169.254/a.png')}`,
      { headers: authed() }
    );
    expect(metadata.status).toBe(403);

    const ok = await request(`${baseUrl}/api/image?url=${encodeURIComponent(`${fixtureOrigin}/img.png`)}`, {
      headers: authed(),
    });
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(ok.buffer.equals(PNG_BYTES)).toBe(true);

    const notImage = await request(`${baseUrl}/api/image?url=${encodeURIComponent(`${fixtureOrigin}/page`)}`, {
      headers: authed(),
    });
    expect(notImage.status).toBe(415);

    const unreachable = await request(
      `${baseUrl}/api/image?url=${encodeURIComponent('http://127.0.0.1:1/a.png')}`,
      { headers: authed() }
    );
    expect(unreachable.status).toBe(502);
  });

  it('descarga: valida la URL, respeta el error del origen y sanea el nombre', async () => {
    expect((await request(`${baseUrl}/api/download`, { headers: authed() })).status).toBe(400);
    expect((await request(`${baseUrl}/api/download?url=ftp%3A%2F%2Fx.test`, { headers: authed() })).status).toBe(400);

    const ok = await request(
      `${baseUrl}/api/download?url=${encodeURIComponent(`${fixtureOrigin}/plain`)}&name=${encodeURIComponent('../malo<>.txt')}`,
      { headers: authed() }
    );
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('application/octet-stream');
    expect(ok.headers['cache-control']).toBe('no-store');
    const disposition = String(ok.headers['content-disposition']);
    expect(disposition).toContain('attachment; filename="');
    expect(disposition).not.toContain('/');
    expect(disposition).not.toContain('<');
    expect(ok.body).toContain('hola');

    const notFound = await request(
      `${baseUrl}/api/download?url=${encodeURIComponent(`${fixtureOrigin}/missing`)}`,
      { headers: authed() }
    );
    expect(notFound.status).toBe(404);

    const unreachable = await request(
      `${baseUrl}/api/download?url=${encodeURIComponent('http://127.0.0.1:1/x')}`,
      { headers: authed() }
    );
    expect(unreachable.status).toBe(502);
  });

  it('vista: sirve HTML saneado en REAL y OSCURO, TEXTO aparte, y redirige lo que no es HTML', async () => {
    const invalid = await request(`${baseUrl}/api/view?url=no-es-url`, { headers: authed() });
    expect(invalid.status).toBe(400);
    expect(String(invalid.headers['content-type'])).toContain('text/html');

    const ftp = await request(`${baseUrl}/api/view?url=ftp%3A%2F%2Fx.test%2Fa`, { headers: authed() });
    expect(ftp.status).toBe(400);

    const metadata = await request(`${baseUrl}/api/view?url=${encodeURIComponent('http://169.254.169.254/')}`, {
      headers: authed(),
    });
    expect(metadata.status).toBe(403);

    const real = await request(`${baseUrl}/api/view?url=${encodeURIComponent(`${fixtureOrigin}/page`)}`, {
      headers: authed(),
    });
    expect(real.status).toBe(200);
    expect(real.headers['content-type']).toContain('text/html');
    expect(real.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(String(real.headers['content-security-policy'])).toContain('nonce-');
    expect(real.body).not.toContain('__malo');
    expect(real.body).not.toContain('<iframe');
    expect(real.body).toContain('/api/image?');

    const dark = await request(`${baseUrl}/api/view?url=${encodeURIComponent(`${fixtureOrigin}/page`)}&mode=dark`, {
      headers: authed(),
    });
    expect(dark.status).toBe(200);

    const text = await request(`${baseUrl}/api/view?url=${encodeURIComponent(`${fixtureOrigin}/page`)}&mode=text`, {
      headers: authed(),
    });
    expect(text.status).toBe(200);
    expect(text.body).toContain('Cabecera principal');

    const redirect = await request(`${baseUrl}/api/view?url=${encodeURIComponent(`${fixtureOrigin}/plain`)}`, {
      headers: authed(),
    });
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toBe(`${fixtureOrigin}/plain`);

    const unreachable = await request(`${baseUrl}/api/view?url=${encodeURIComponent('http://127.0.0.1:1/x')}`, {
      headers: authed(),
    });
    expect(unreachable.status).toBe(502);
  });

  it('la imagen reescrita de la vista carga con su token sin cookie y rechaza un token falso', async () => {
    const real = await request(`${baseUrl}/api/view?url=${encodeURIComponent(`${fixtureOrigin}/page`)}`, {
      headers: authed(),
    });
    expect(real.status).toBe(200);
    const match = real.body.match(/\/api\/image\?[^"'\s<]+/);
    expect(match).toBeTruthy();
    const imagePath = (match?.[0] ?? '').replace(/&amp;/g, '&');
    const viaToken = await request(`${baseUrl}${imagePath}`);
    expect(viaToken.status).toBe(200);
    expect(viaToken.headers['content-type']).toBe('image/png');

    const tampered = `${baseUrl}${imagePath.replace(/token=[^&]+/, 'token=falso.xxxx')}`;
    const rejected = await request(tampered);
    expect(rejected.status).toBe(401);
  });

  it('DNS: valida el host, bloquea metadata y resuelve un host permitido', async () => {
    expect((await request(`${baseUrl}/api/dns`, { headers: authed() })).status).toBe(400);

    const blocked = await request(`${baseUrl}/api/dns?host=169.254.169.254`, { headers: authed() });
    expect(blocked.status).toBe(403);
    expect(jsonOf(blocked).error).toContain('network policy');

    const local = await request(`${baseUrl}/api/dns?host=localhost`, { headers: authed() });
    expect(local.status).toBe(200);
    expect(jsonOf(local).host).toBe('localhost');
    expect(Array.isArray(jsonOf(local).records)).toBe(true);
  });

  it('traducción: valida la entrada y responde 503 sin proveedor configurado', async () => {
    const headers = authed({ 'Content-Type': 'application/json' });
    const missing = await request(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ target: 'en' }),
    });
    expect(missing.status).toBe(400);

    const tooLong = await request(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'x'.repeat(5001), target: 'en' }),
    });
    expect(tooLong.status).toBe(413);

    const badTarget = await request(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'hola', target: 'ingles' }),
    });
    expect(badTarget.status).toBe(400);

    const unconfigured = await request(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'hola', target: 'en' }),
    });
    expect(unconfigured.status).toBe(503);
    expect(jsonOf(unconfigured).error).toBe('not_configured');
  });

  it('traducción: con proveedor configurado reenvía el texto y propaga fallos', async () => {
    process.env.TERMINUS_TRANSLATE_URL = 'http://translate.test';
    process.env.TERMINUS_TRANSLATE_API_KEY = 'secreta';
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({ translatedText: 'hello' }), { status: 200 }))
      );
      const ok = await request(`${baseUrl}/api/translate`, {
        method: 'POST',
        headers: authed({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ text: 'hola', target: 'en', source: 'es' }),
      });
      expect(ok.status).toBe(200);
      expect(jsonOf(ok)).toEqual({ ok: true, text: 'hello', target: 'en' });

      vi.stubGlobal('fetch', vi.fn(async () => new Response('fallo', { status: 500 })));
      const failed = await request(`${baseUrl}/api/translate`, {
        method: 'POST',
        headers: authed({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ text: 'hola', target: 'en' }),
      });
      expect(failed.status).toBe(502);
      expect(jsonOf(failed).error).toBe('request_failed');
    } finally {
      delete process.env.TERMINUS_TRANSLATE_URL;
      delete process.env.TERMINUS_TRANSLATE_API_KEY;
    }
  });

  it('búsqueda: rechaza consulta vacía y aplica operadores sobre los resultados web', async () => {
    expect((await request(`${baseUrl}/api/search`, { headers: authed() })).status).toBe(400);

    const ddgHtml =
      '<a class="result__a" href="https://example.com/redes">Redes neuronales</a>' +
      '<a class="result__snippet">Buen contenido sobre redes</a>' +
      '<a class="result__a" href="https://otro.test/viejo">Redes viejas</a>' +
      '<a class="result__snippet">viejo resultado</a>' +
      '<a class="result__a" href="https://example.com/otra">Otra cosa</a>' +
      '<a class="result__snippet">nada que ver</a>';

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(ddgHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }))
    );
    const filtered = await request(
      `${baseUrl}/api/search?q=${encodeURIComponent('redes site:example.com intitle:redes inurl:redes -viejo')}`,
      { headers: authed() }
    );
    expect(filtered.status).toBe(200);
    const body = jsonOf(filtered);
    expect(body.provider).toBe('DuckDuckGo');
    expect(body.count).toBe(1);
    expect(body.results[0].url).toBe('https://example.com/redes');
  });

  it('búsqueda: complementa con Wikipedia y, sin red, deja los tres buscadores', async () => {
    const wikiData = ['redes', ['Redes neuronales'], ['Artículo de Wikipedia'], ['https://es.wikipedia.org/wiki/Red_neuronal']];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('wikipedia.org')) {
          return new Response(JSON.stringify(wikiData), { status: 200 });
        }
        return new Response('', { status: 500 });
      })
    );
    const withWiki = await request(`${baseUrl}/api/search?q=${encodeURIComponent('redes neuronales')}`, {
      headers: authed(),
    });
    expect(withWiki.status).toBe(200);
    expect(jsonOf(withWiki).provider).toBe('Wikipedia');
    expect(jsonOf(withWiki).results.some((r: { url: string }) => r.url.includes('wikipedia.org'))).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('sin red'))));
    const offline = await request(`${baseUrl}/api/search?q=${encodeURIComponent('redes')}`, { headers: authed() });
    expect(offline.status).toBe(200);
    expect(jsonOf(offline).count).toBe(3);
    expect(jsonOf(offline).results.map((r: { url: string }) => r.url)).toEqual([
      'https://duckduckgo.com/?q=redes',
      'https://es.wikipedia.org/wiki/Special:Search?search=redes',
      'https://www.google.com/search?q=redes',
    ]);
  });

  it('índice local: estado, indexado del sitio, búsqueda y vaciado', async () => {
    const headers = authed({ 'Content-Type': 'application/json' });
    const state = await request(`${baseUrl}/api/index`, { headers: authed() });
    expect(state.status).toBe(200);
    expect(jsonOf(state).index.documents).toBe(0);

    const badUrl = await request(`${baseUrl}/api/index`, { method: 'POST', headers, body: JSON.stringify({ url: 'ftp://x.test' }) });
    expect(badUrl.status).toBe(400);
    const metadata = await request(`${baseUrl}/api/index`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/' }),
    });
    expect(metadata.status).toBe(403);

    const indexed = await request(`${baseUrl}/api/index`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ url: `${fixtureOrigin}/site` }),
    });
    expect(indexed.status).toBe(200);
    expect(jsonOf(indexed).pagesIndexed).toBe(2);

    const found = await request(`${baseUrl}/api/index?q=redes&limit=2`, { headers: authed() });
    expect(found.status).toBe(200);
    expect(jsonOf(found).query).toBe('redes');
    expect(jsonOf(found).results.length).toBeGreaterThan(0);

    const cleared = await request(`${baseUrl}/api/index`, { method: 'DELETE', headers: authed() });
    expect(cleared.status).toBe(200);
    expect(jsonOf(cleared).removed.documents).toBe(2);
  });

  it('helpers: htmlToReadableText y readTextWithLimit cubren sus ramas', async () => {
    const html = serverModule.htmlToReadableText(
      '<html><head><style>.x{}</style></head><body>' +
        '<h2>Título</h2><p>Texto con <b>negrita</b> y &amp; entidad.</p>' +
        '<img src="spacer.gif" alt="tracker">' +
        '<img src="/foto.png" width="40" alt="Pequeña">' +
        '<img src="/foto.png" alt="Grande">' +
        '<img src="/otra.png" width="100" height="100" alt=\'Otra &amp; foto\'>' +
        '<img src="data:image/png;base64,AAAA">' +
        '<a href="/uno">Uno</a><a href="/dos">Dos</a><a href="/uno">Repetido</a>' +
        '<a href="mailto:x@y.test">Correo</a><br><hr>' +
        '</body></html>',
      'https://sitio.test/inicio'
    );
    expect(html.text).toContain('Título');
    expect(html.text).not.toContain('spacer');
    expect(html.images.map((image) => image.src)).toEqual([
      'https://sitio.test/foto.png',
      'https://sitio.test/otra.png',
    ]);
    expect(html.images[1].alt).toBe('Otra & foto');
    expect(html.links.map((link) => link.href)).toEqual([
      'https://sitio.test/uno',
      'https://sitio.test/dos',
      'mailto:x@y.test',
    ]);

    const manyLinks = Array.from({ length: 20 }, (_, index) => `<a href="/l${index}">L${index}</a>`).join('');
    expect(serverModule.htmlToReadableText(manyLinks, 'https://sitio.test/').links).toHaveLength(15);

    const small = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abcdef'));
        controller.enqueue(new TextEncoder().encode('ghij'));
        controller.close();
      },
    });
    const truncated = await serverModule.readTextWithLimit(
      { body: small, text: async () => 'abcdefghij' },
      5
    );
    expect(truncated).toEqual({ text: 'abcde', truncated: true });

    const fits = await serverModule.readTextWithLimit(
      {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('abc'));
            controller.close();
          },
        }),
        text: async () => 'abc',
      },
      10
    );
    expect(fits).toEqual({ text: 'abc', truncated: false });

    const noBody = await serverModule.readTextWithLimit(
      { body: null, text: async () => 'abcdefghij' },
      4
    );
    expect(noBody).toEqual({ text: 'abcd', truncated: true });
  });
});
