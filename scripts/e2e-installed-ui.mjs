#!/usr/bin/env node
/**
 * E2E Windows: la interfaz nueva en la app Electron instalada.
 *
 * Cubre lo que el hito 3 dejaba pendiente en la app empaquetada, sin mocks:
 *   - cabecera única (un `<header>` con marca, pestañas y controles de ventana),
 *   - menú de configuración abierto, cambio de tema y persistencia tras recargar,
 *   - búsqueda del inicio en un solo paso (escribir y Enter) con un único botón
 *     de envío en el formulario,
 *   - esa misma búsqueda reaparece como chip reciente del inicio, con su ancla,
 *   - pestañas: una segunda pestaña navega por su cuenta, la primera conserva URL
 *     e historial, y las dos se restauran al recargar el renderer.
 *   - descargas: un enlace con `Content-Disposition` en un fixture local llega al
 *     `will-download` del proceso principal, se escribe en la carpeta forzada y
 *     aparece en el panel con su estado.
 *
 * Arranca el ejecutable instalado con un perfil temporal y habla con él por CDP.
 * No usa `electron .` ni `example.com`.
 *
 * Requisitos:
 *   - Windows con una sesión de escritorio interactiva.
 *   - La app instalada a partir del build actual.
 *   - `npm run test:e2e:installed:ui`.
 *
 * Si el ejecutable está en otra ruta:
 *   TERMINUS_INSTALLED_EXE="C:\ruta\Terminus.exe" npm run test:e2e:installed:ui
 *
 * Para comprobar que la prueba no depende del idioma, con la interfaz en otro idioma:
 *   TERMINUS_E2E_LOCALE=de npm run test:e2e:installed:ui
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { resolvedExe } from './lib/e2e-executable.mjs';
import { suiteSteps } from './e2e-suites.mjs';
import { inputProbeExpression } from './lib/e2e-input-probe.mjs';
import {
  CLEAR_TEST_KEYS,
  READ_STRAY_KEYS,
  SENT_BY_TEST,
  STRAY_LIST,
  markTestKeys,
  strayKeysLine,
} from './lib/e2e-stray-keys.mjs';
import {
  assertInstalledMatchesBuild,
  captureFailureScreenshot,
  launchInstalledApp,
  sleep,
  waitForExpression,
} from './lib/installed-app.mjs';

const LOG = '[e2e-installed-ui]';
// Los pasos se cuentan: el guion cierra con «STEPS: ejecutados/esperados» y el paso
// del E2E en CI compara ese número con el total, para que un paso perdido no pase.
// El total vive en `e2e-suites.mjs`, la misma lista que lee el CI.
const TOTAL_STEPS = suiteSteps('ui');
let stepsRun = 0;
let stepStartedAt = Date.now();
const THEME_KEY = 'termbrowser_theme_v1';
const HISTORY_KEY = 'termbrowser_cmd_history_v1';
const UI_MARKER = 'terminus-theme-select';
// La barra de direcciones se identifica por su relación con la lista de sugerencias
// (atributos del DOM, no el aria-label del idioma activo), así la prueba sirve en cualquier idioma.
// Cada pestaña web monta su propia superficie, así que la barra que se usa es la
// del panel activo: sin este prefijo `querySelector` devolvería la de una pestaña
// de fondo, que además está invisible y no acepta foco.
import { typeInAddressBar } from './lib/e2e-address-bar.mjs';

const ACTIVE_PANE = '[data-e2e="browser-pane"][data-active="true"]';
const ADDRESS_SELECTOR = `${ACTIVE_PANE} input[aria-controls="terminus-address-suggestions"]`;
const SEARCH_QUERY = 'terminus e2e ui';
const LOCALE_KEY = 'terminus_locale_v1';
// La sesión que la app guarda y restaura: es la fuente de verdad de las pestañas.
const SESSION_KEY = 'termbrowser.tabs';
const SECOND_QUERY = 'terminus e2e segunda pestana';
// Opcional: cambia el idioma de la app desde el menú antes de comprobarla.
const e2eLocale = (process.env.TERMINUS_E2E_LOCALE ?? '').trim();
const START_FORM = 'form[role="search"]';
// Ancla propia del campo de búsqueda del inicio: no depende de su posición ni del idioma.
// Cada pestaña web monta su propio inicio, así que se escribe en el del panel
// activo; el segundo término cubre un inicio que no cuelgue de ninguna pestaña (no
// hay negación de ancestro en CSS, por eso la unión en vez de `:not()` anidado).
const START_INPUT =
  `${ACTIVE_PANE} input[data-e2e="start-search-input"], ` +
  'input[data-e2e="start-search-input"]:not([data-e2e="browser-pane"] input)';
// El `<header>` lleva su propio formulario de búsqueda, así que en el DOM conviven dos
// `form[role="search"]`: el de la cabecera y el de la pantalla (inicio o resultados).
// `PAGE_SEARCH_FORMS` deja solo los de la pantalla y `START_FORM_SCOPED` ancla el del
// inicio por su campo, sin depender de cuál aparezca primero en el documento.
const PAGE_SEARCH_FORMS = `[...document.querySelectorAll(${JSON.stringify(START_FORM)})].filter((form) =>
  !form.closest('header') &&
  (!form.closest('[data-e2e="browser-pane"]') || form.closest(${JSON.stringify(ACTIVE_PANE)})))`;
// `:has()` no admite la lista de `START_INPUT` (dos alternativas): dentro de `:has`
// va el selector simple del campo.
const START_FORM_SCOPED = `${START_FORM}:has(input[data-e2e="start-search-input"])`;
// Cajas donde se escribe durante la corrida; `where` de una tecla ajena dice en cuál cayó.
const STRAY_FIELDS = [
  ['inicio', START_INPUT],
  ['barra', ADDRESS_SELECTOR],
  ['resultados', `${START_FORM}:not(header ${START_FORM}) input[type="search"]`],
];
// Ancla de las chips recientes: distingue una búsqueda recordada de una sugerencia fija.
const RECENT_CHIP = '[data-e2e="recent-search"]';
// El grupo de chips y su etiqueta: el paso 7 comprueba el recorte en ventana estrecha.
const START_CHIPS = '[data-e2e="start-chips"]';
const START_CHIPS_LABEL = '[data-e2e="start-chips-label"]';
const START_SIGN = 'pre.ascii-sign-start';
// Por debajo del corte `sm` (640 px) y cerca de un móvil real.
const NARROW_WIDTH = 432;
const NARROW_QUERY = 'terminus e2e estrecho';
const THEMES = {
  msdos: { id: 'ms-dos', bg: '#000080', rgb: 'rgb(0, 0, 128)' },
  matrix: { id: 'matrix-dark', bg: '#020402', rgb: 'rgb(2, 4, 2)' },
};
// Descargas: la carpeta se fuerza por entorno para que el paso no dependa de pulsar
// un diálogo nativo, y el archivo se comprueba en disco además de en el panel.
const DOWNLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'terminus-e2e-downloads-'));
const DOWNLOADS_EXPRESSION = `(() => {
  const panel = document.querySelector('[data-e2e="downloads"]');
  const rows = [...document.querySelectorAll('[data-e2e="download-row"]')].map((row) => ({
    name: row.getAttribute('data-download-name'),
    state: row.getAttribute('data-download-state'),
    text: (row.textContent ?? '').trim(),
  }));
  return { open: Boolean(panel), rows };
})()`;

/**
 * URL del invitado del panel activo. Con una superficie por pestaña, el `<webview>`
 * que interesa es el del panel visible, no el primero del documento.
 */
const ACTIVE_GUEST_EXPRESSION = `(() => {
  const pane = document.querySelector('[data-e2e="browser-pane"][data-active="true"]');
  const view = pane ? pane.querySelector('webview') : document.querySelector('webview');
  return { has: Boolean(view), url: view?.getURL?.() ?? null };
})()`;

/** Contador y marca del documento del fixture de fondo en el invitado activo. */
const ACTIVE_GUEST_COUNTER_EXPRESSION = `(() => {
  const pane = document.querySelector('[data-e2e="browser-pane"][data-active="true"]');
  const view = pane ? pane.querySelector('webview') : null;
  if (!view || typeof view.executeJavaScript !== 'function') return Promise.resolve({ has: false });
  return Promise.resolve(
    view.executeJavaScript('(() => { const el = document.getElementById("contador"); return { url: location.href, value: el ? Number(el.textContent) : null, createdAt: window.__createdAt ?? null }; })()')
  )
    .then((state) => ({ has: Boolean(view), ...state }))
    .catch(() => ({ has: Boolean(view), url: view.getURL?.() ?? null, value: null, createdAt: null }));
})()`;

/** Fixture local: una página con un enlace que responde como descarga. */
function startDownloadFixture() {
  const fileName = 'terminus-e2e.txt';
  const body = 'descarga real de terminus\n';

  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      if ((request.url || '').startsWith('/archivo')) {
        response.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${fileName}"`,
          'Cache-Control': 'no-store',
        });
        response.end(body);
        return;
      }
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(`<!doctype html>
<html lang="es">
  <head><meta charset="utf-8"><title>Terminus E2E descargas</title></head>
  <body>
    <main>
      <h1>Fixture de descargas</h1>
      <a id="dl" href="/archivo">Descargar el archivo</a>
    </main>
  </body>
</html>`);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      if (!port) {
        server.close();
        reject(new Error('El fixture de descargas no pudo abrir un puerto.'));
        return;
      }
      resolve({ server, pageUrl: `http://127.0.0.1:${port}/`, fileName, body });
    });
  });
}

/** Fixture local: una página con un enlace `target=_blank` a otra página. */
function startNewTabFixture() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      if ((request.url || '').startsWith('/destino')) {
        response.end(`<!doctype html>
<html lang="es">
  <head><meta charset="utf-8"><title>Destino de la pestaña nueva</title></head>
  <body><h1 id="destino">Pestaña nueva</h1></body>
</html>`);
        return;
      }
      response.end(`<!doctype html>
<html lang="es">
  <head><meta charset="utf-8"><title>Terminus E2E target blank</title></head>
  <body>
    <main>
      <h1>Fixture de pestaña nueva</h1>
      <a id="nueva" href="/destino" target="_blank">Abrir en pestaña nueva</a>
    </main>
  </body>
</html>`);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      if (!port) {
        server.close();
        reject(new Error('El fixture de pestaña nueva no pudo abrir un puerto.'));
        return;
      }
      const origin = `http://127.0.0.1:${port}`;
      resolve({ server, pageUrl: `${origin}/`, destinationUrl: `${origin}/destino` });
    });
  });
}

/** Fixture local: una página con un contador que avanza por `setInterval`. */
function startBackgroundTabFixture() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(`<!doctype html>
<html lang="es">
  <head><meta charset="utf-8"><title>Terminus E2E pestaña de fondo</title></head>
  <body>
    <main>
      <h1>Fixture de pestaña de fondo</h1>
      <p>Latidos: <span id="contador">0</span></p>
    </main>
    <script>
      window.__createdAt = Date.now() + '-' + Math.random().toString(36).slice(2);
      let beats = 0;
      setInterval(() => {
        beats += 1;
        const el = document.getElementById('contador');
        if (el) el.textContent = String(beats);
      }, 250);
    </script>
  </body>
</html>`);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      if (!port) {
        server.close();
        reject(new Error('El fixture de pestaña de fondo no pudo abrir un puerto.'));
        return;
      }
      resolve({ server, pageUrl: `http://127.0.0.1:${port}/` });
    });
  });
}

/** Anota un paso superado, lo numera sobre el total y registra lo que tardó. */
function pass(message) {
  stepsRun += 1;
  const seconds = ((Date.now() - stepStartedAt) / 1000).toFixed(1).replace('.', ',');
  stepStartedAt = Date.now();
  console.log(LOG + ' PASS ' + stepsRun + '/' + TOTAL_STEPS + ': ' + message + ` (${seconds} s)`);
}

const installedExe = resolvedExe({ fallbackToLocalAppData: true }) || path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Terminus', 'Terminus.exe');

let app = null;
let downloadFixture = null;
let newTabFixture = null;
let backgroundFixture = null;

/**
 * Estado de la sesión guardada más lo que muestra la interfaz: pestañas persistidas
 * (id, URL, historial e índice), pestaña activa, y la tira de pestañas y la barra.
 * Se comparan los datos guardados, no el texto de las etiquetas, así sirve en cualquier idioma.
 */
const SESSION_STATE_EXPRESSION = `(() => {
  let session = null;
  try {
    session = JSON.parse(localStorage.getItem(${JSON.stringify(SESSION_KEY)}) ?? 'null');
  } catch {}
  const saved = Array.isArray(session?.tabs) ? session.tabs : [];
  const strip = [...document.querySelectorAll('[role="tab"]')];
  return {
    active: session?.activeTabId ?? null,
    tabs: saved.map((tab) => ({
      id: tab.id,
      url: tab.url,
      history: Array.isArray(tab.history) ? tab.history : [],
      index: typeof tab.historyIndex === 'number' ? tab.historyIndex : -1,
    })),
    dom: {
      header: Boolean(document.querySelector('header')),
      tabs: strip.map((tab) => ({
        selected: tab.getAttribute('aria-selected') === 'true',
        text: (tab.textContent ?? '').trim(),
      })),
      selected: strip.filter((tab) => tab.getAttribute('aria-selected') === 'true').length,
      address: document.querySelector(${JSON.stringify(ADDRESS_SELECTOR)})?.value ?? null,
      onStart: Boolean(document.querySelector(${JSON.stringify(START_INPUT)})),
    },
  };
})()`;

/** La barra muestra vacío para `about:blank`, así que se compara con esa regla. */
const shownAddress = (url) => (url === 'about:blank' ? '' : url);

/** Escribe una consulta en el formulario del inicio de la pestaña activa. */
async function typeStartQuery(client, query) {
  return client.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(START_INPUT)});
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(query)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    return true;
  })()`);
}

const ROOT_STATE_EXPRESSION = `(() => {
  const root = document.getElementById('root')?.firstElementChild ?? null;
  return {
    bg: root?.style.backgroundColor ?? null,
    theme: localStorage.getItem(${JSON.stringify(THEME_KEY)}),
  };
})()`;

/** Presses Enter through CDP so the renderer handles it as a real key press. */
async function pressEnter(client) {
  // Marca la ventana en la que las teclas que lleguen son las que envía la prueba.
  await client.evaluate(markTestKeys()).catch(() => undefined);
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await client.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, text: '\r', unmodifiedText: '\r' });
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  await client.evaluate(CLEAR_TEST_KEYS).catch(() => undefined);
}

/**
 * Teclas que no envió la prueba en el campo del inicio. La suite marca cada tecla que
 * envía y lo que llega fuera de esa marca queda registrado: un espacio ajeno en el campo
 * explica un «un carácter» sin tener que adivinar con el valor final.
 */
const STRAY_KEYS_EXPRESSION = `(() => {
  if (window.__e2eStrayTrace) return true;
  window.__e2eStrayTrace = true;
  document.addEventListener('keydown', (event) => {
    if (${SENT_BY_TEST}) return;
    const hit = ${JSON.stringify(STRAY_FIELDS)}
      .map(([name, selector]) => [name, document.querySelector(selector)])
      .find(([, field]) => field && field === event.target) ?? null;
    const list = (window.${STRAY_LIST} = window.${STRAY_LIST} || []);
    list.push({
      where: hit ? hit[0] : 'documento',
      sentByTest: false,
      key: event.key ?? null,
      code: event.code ?? null,
      keyCode: event.keyCode ?? null,
      visibility: document.visibilityState,
      hasFocus: document.hasFocus(),
      value: hit ? hit[1].value : null,
    });
    if (list.length > 20) list.shift();
  }, true);
  return true;
})()`;

/** Lee las teclas ajenas y las vacía en la página: se acumulan aquí para sobrevivir a una recarga. */
const strayKeys = [];
async function collectStrayKeys(client) {
  const found = await client
    .evaluate(READ_STRAY_KEYS)
    .catch(() => null);
  if (Array.isArray(found)) strayKeys.push(...found);
  return strayKeys;
}

/** Lee el renderer, imprime lo que haya y vacía lo acumulado: una tecla no se repite. */
async function logStrayKeys(client, label) {
  await collectStrayKeys(client);
  console.log(strayKeysLine(LOG, label, strayKeys.splice(0)));
}

/**
 * Traza del Enter en la barra de direcciones: qué sugerencia estaba resaltada al
 * pulsarlo. La app ejecuta la sugerencia resaltada en vez del comando escrito
 * (`suggestionIndex >= 0`), y también la resalta al pasar el ratón por encima, así que
 * una lista que se dibuja bajo un cursor quieto puede dejarla elegida sin que nadie
 * apunte. Solo lee el DOM: no cambia nada de la app ni de las condiciones de ningún paso.
 *
 * El hover sale de `:hover`, que es el estado real del puntero: no depende de que llegue
 * un `mousemove`, que es justo lo que falta cuando el cursor está quieto y la lista
 * aparece debajo. Con la última posición del puntero ese caso salía `false`.
 */
const ENTER_TRACE_EXPRESSION = `(() => {
  const input = document.querySelector(${JSON.stringify(ADDRESS_SELECTOR)});
  if (!input) return false;
  if (window.__e2eEnterTrace) return true;
  window.__e2eEnterTrace = [];
  const read = () => {
    const box = document.getElementById('terminus-address-suggestions');
    const options = box ? [...box.querySelectorAll('[role="option"]')] : [];
    const selected = options.filter((option) => option.getAttribute('aria-selected') === 'true');
    const hovered = options.find((option) => option.matches(':hover'));
    return {
      options: options.length,
      selected: selected.map((option) => (option.textContent ?? '').trim().slice(0, 60)),
      selectedIndex: options.indexOf(selected[0]),
      optionHovered: hovered ? (hovered.textContent ?? '').trim().slice(0, 60) : null,
      pointerOverList: Boolean(box && box.matches(':hover')),
    };
  };
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    window.__e2eEnterTrace.push({
      at: Math.round(performance.now()),
      value: input.value,
      isTrusted: event.isTrusted,
      ...read(),
    });
  }, true);
  return true;
})()`;

/** Instala la traza del Enter; la llama cada comando porque el reload del paso 3 la borra. */
async function installEnterTrace(client) {
  const installed = await client.evaluate(ENTER_TRACE_EXPRESSION).catch(() => false);
  assert.equal(installed, true, 'No se pudo instalar la traza del Enter en la barra.');
}

/** Últimos Enter pulsados en la barra, con la sugerencia que estaba resaltada. */
async function readEnterTrace(client) {
  return client
    .evaluate('window.__e2eEnterTrace ? window.__e2eEnterTrace.slice(-3) : null')
    .catch(() => null);
}

/** Runs a terminal command through the address bar of the browser surface. */
async function runCommand(client, command) {
  // El reintento vive en `lib/e2e-address-bar.mjs`: en un arranque en frío el
  // primer `insertText` cae en un input que React repinta y la barra queda vacía.
  await typeInAddressBar(client, command, { selector: ADDRESS_SELECTOR });
  // Deja que React aplique el valor antes de enviar Enter.
  await sleep(200);
  await installEnterTrace(client);
  await pressEnter(client);
}

// Consulta de la carrera de pestañas: tiene que devolver página de resultados, pero
// el paso no exige un número de resultados, solo que el payload caiga donde toca.
const IN_FLIGHT_QUERY = 'javascript';

/**
 * Estado de la página de resultados visible: consulta del campo, dirección y si la
 * sección que envuelve al formulario sigue ocupada. En el inicio esa sección no
 * existe, así que `busy` sale nulo.
 */
const RESULTS_STATE_EXPRESSION = `(() => {
  const form = (${PAGE_SEARCH_FORMS})[0] ?? null;
  const input = form?.querySelector('input[type="search"]') ?? null;
  const busy = form?.closest('section[aria-busy]')?.getAttribute('aria-busy') ?? null;
  return {
    onStart: Boolean(document.querySelector(${JSON.stringify(START_INPUT)})),
    query: input?.value ?? null,
    busy,
    address: document.querySelector(${JSON.stringify(ADDRESS_SELECTOR)})?.value ?? null,
  };
})()`;

/** Pulsa la pestaña `index` (desde 1) en la tira, sin pasar por la barra de direcciones. */
async function clickTab(client, index) {
  const clicked = await client.evaluate(`(() => {
    const strip = [...document.querySelectorAll('[role="tab"]')];
    const tab = strip[${index} - 1];
    if (!tab) return false;
    tab.click();
    return true;
  })()`);
  assert.equal(clicked, true, `No se pudo pulsar la pestaña ${index}.`);
}

/**
 * Espera la página de resultados de `query`, ya asentada.
 *
 * Se comprueba por el campo de la página de resultados y por la dirección, no por el
 * texto visible: sirve igual en cualquier idioma. Además exige `aria-busy="false"`
 * en la sección que envuelve al formulario, que es como la página dice que el payload
 * de esta consulta ya está aplicado; con solo la dirección y el texto, el paso se daba
 * por bueno con la petición en vuelo y la siguiente búsqueda se lanzaba encima.
 */
async function waitForSearchResults(client, query, label) {
  return waitForExpression(
    client,
    RESULTS_STATE_EXPRESSION,
    (state) =>
      !state.onStart &&
      state.query === query &&
      state.busy === 'false' &&
      /\bterminus:\/\/search\b/.test(state.address ?? ''),
    label,
    25000,
  );
}

const HEADER_STATE_EXPRESSION = `(() => {
  const headers = document.querySelectorAll('header');
  const header = headers[0] ?? null;
  const trigger = document.querySelector('button[aria-haspopup="dialog"]');
  return {
    headers: headers.length,
    tablists: header ? header.querySelectorAll('[role="tablist"]').length : 0,
    windowButtons: header ? header.querySelectorAll('.tb-window-controls .tb-window-button').length : 0,
    windowControlGroups: document.querySelectorAll('.tb-window-controls').length,
    menuInsideHeader: Boolean(header && trigger && header.contains(trigger)),
  };
})()`;

const MENU_STATE_EXPRESSION = `(() => {
  const dialog = [...document.querySelectorAll('[role="dialog"]')]
    .find((item) => item.querySelector('#${UI_MARKER}'));
  const select = document.getElementById('${UI_MARKER}');
  return {
    open: Boolean(dialog),
    theme: select?.value ?? null,
    options: select ? select.options.length : 0,
    locale: document.getElementById('terminus-locale-select')?.value ?? null,
  };
})()`;

async function openSettingsMenu(client) {
  const clicked = await client.evaluate(`(() => {
    const trigger = document.querySelector('button[aria-haspopup="dialog"]');
    if (!trigger) return false;
    trigger.click();
    return true;
  })()`);
  assert.equal(clicked, true, 'No se encontró el botón del menú de configuración.');

  return waitForExpression(
    client,
    MENU_STATE_EXPRESSION,
    (state) => state.open && Boolean(state.theme),
    'el menú de configuración con el selector de tema',
    10000,
  );
}

async function closeSettingsMenu(client) {
  await client.evaluate(
    `document.querySelector('button[aria-haspopup="dialog"]')?.click()`,
  );
  await waitForExpression(
    client,
    MENU_STATE_EXPRESSION,
    (state) => !state.open,
    'el cierre del menú de configuración',
    5000,
  );
}

/** Cambia el idioma desde el menú real y espera a que la interfaz lo aplique. */
async function applyE2ELocale(client) {
  await waitForExpression(
    client,
    "Boolean(document.querySelector('button[aria-haspopup=\"dialog\"]'))",
    Boolean,
    'la cabecera antes de cambiar el idioma',
    20000,
  );

  const current = await openSettingsMenu(client);
  assert.ok(current.locale, 'El menú de configuración no expone el selector de idioma.');
  if (current.locale !== e2eLocale) {
    const changed = await client.evaluate(`(() => {
      const select = document.getElementById('terminus-locale-select');
      if (!select) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(select, ${JSON.stringify(e2eLocale)});
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    assert.equal(changed, true, 'No se pudo cambiar el idioma desde el menú.');
  }

  // El idioma se comprueba con el `lang` que fija la app al aplicarlo y con que quede
  // guardado; el nombre accesible de la barra solo se registra, no se compara.
  const applied = await waitForExpression(
    client,
    `(() => ({
      stored: localStorage.getItem(${JSON.stringify(LOCALE_KEY)}),
      lang: document.documentElement.lang || null,
      address: document.querySelector(${JSON.stringify(ADDRESS_SELECTOR)})?.getAttribute('aria-label') ?? null,
    }))()`,
    (state) => state.stored === e2eLocale && state.lang === e2eLocale,
    `la interfaz en ${e2eLocale}`,
    10000,
  );

  await closeSettingsMenu(client);
  console.log(
    `${LOG} Idioma de la app: ${e2eLocale} (html lang=${applied.lang}, barra: «${applied.address}»).`,
  );
}

/**
 * Devuelve el layout ancho después de la ventana estrecha del paso 7.
 *
 * `clearDeviceMetricsOverride` no siempre surte efecto: con la interfaz en alemán
 * el viewport se queda en 433 px y el paso 8 no ve las chips recortadas. Si el
 * layout no vuelve, se fija el tamaño real que tenía la ventana antes de
 * encogerla, así que el estado queda igual que sin emulación y los pasos
 * siguientes no corren en un viewport inventado.
 *
 * El repintado no es inmediato aunque el ancho sea el correcto, y lo que se
 * exige no es solo el ancho: la etiqueta del grupo y las dos recientes tienen que
 * verse, que es lo que necesita el paso 8 para pulsar la chip correcta.
 */
async function restoreWideLayout(client, wide) {
  const expression = `(() => {
    const label = document.querySelector(${JSON.stringify(START_CHIPS_LABEL)});
    const recents = [...document.querySelectorAll(${JSON.stringify(RECENT_CHIP)})];
    return {
      width: window.innerWidth,
      labelVisible: Boolean(label) && label.getClientRects().length > 0,
      visibleRecents: recents
        .filter((chip) => chip.getClientRects().length > 0)
        .map((chip) => (chip.textContent ?? '').trim()),
    };
  })()`;
  const restored = (state) =>
    state.width === wide.width &&
    state.labelVisible &&
    state.visibleRecents.includes(SEARCH_QUERY) &&
    state.visibleRecents.includes(NARROW_QUERY);
  const label = `el layout ancho de vuelta (${wide.width} px, etiqueta del grupo y las dos recientes visibles)`;

  try {
    return await waitForExpression(client, expression, restored, label, 3000);
  } catch {
    // Se deja dicho: si este aviso sale en todas las corridas, limpiar la emulación
    // no está funcionando y el que sostiene el layout es este override.
    console.log(
      `${LOG} Limpiar la emulación no devolvió la ventana; se fija su tamaño real (${wide.width}×${wide.height}).`,
    );
    await client.send('Emulation.setDeviceMetricsOverride', wide);
    return waitForExpression(client, expression, restored, label, 7000);
  }
}

async function main() {
  assert.ok(
    process.platform === 'win32',
    'Esta prueba requiere Windows porque arranca el instalador de la app.',
  );
  assert.ok(
    fs.existsSync(installedExe),
    `No se encontró la app instalada en ${installedExe}. Instala el build actual o define TERMINUS_INSTALLED_EXE.`,
  );

  // Si hay un build local, tiene que ser exactamente el que está instalado: así un
  // instalador viejo se detecta aquí y no como un timeout confuso más adelante.
  const installed = assertInstalledMatchesBuild({ exe: installedExe });
  const asarPath = installed.asar;
  if (installed.compared) {
    console.log(`${LOG} Instalación verificada: el app.asar es el del build local.`);
  }
  assert.ok(
    fs.readFileSync(asarPath).includes(Buffer.from(UI_MARKER)),
    'La app instalada no contiene el menú con selector de tema. Instala el build actual antes de ejecutar la prueba.',
  );

  console.log(`${LOG} Ejecutable instalado: ${installedExe}`);

  app = await launchInstalledApp({
    exe: installedExe,
    profilePrefix: 'terminus-e2e-ui-',
    env: {
      // La prueba no navega fuera de la app; evita depender de la política de red del usuario.
      TERMINUS_BLOCK_PRIVATE: '0',
      TERMINUS_NETWORK_POLICY: 'local',
      // Las descargas van a una carpeta temporal conocida, sin diálogo nativo.
      TERMINUS_DOWNLOAD_DIR: DOWNLOAD_DIR,
    },
  });
  const cdp = app.client;
  // Desde el arranque, para que la línea final cubra toda la corrida y no solo los pasos
  // del inicio. Es idempotente y se repite tras cada recarga, que borra el renderer.
  await cdp.evaluate(STRAY_KEYS_EXPRESSION).catch(() => undefined);

  if (e2eLocale) await applyE2ELocale(cdp);

  // 1. Cabecera única: un solo <header>, con las pestañas y los controles de ventana dentro.
  const header = await waitForExpression(
    cdp,
    HEADER_STATE_EXPRESSION,
    (state) =>
      state.headers === 1 &&
      state.tablists === 1 &&
      state.windowButtons === 3 &&
      state.menuInsideHeader,
    'la cabecera única de la app instalada',
    20000,
  );
  assert.equal(header.windowControlGroups, 1, 'Los controles de ventana están duplicados.');
  pass(`cabecera única (1 header, pestañas y controles de ventana dentro).`);

  // 2. Menú de configuración y cambio de tema.
  const menu = await openSettingsMenu(cdp);
  assert.ok(menu.options >= 2, 'El selector de tema no ofrece temas.');
  const before = await cdp.evaluate(ROOT_STATE_EXPRESSION);
  const chosen = menu.theme === THEMES.msdos.id ? THEMES.matrix : THEMES.msdos;

  const changed = await cdp.evaluate(`(() => {
    const select = document.getElementById('${UI_MARKER}');
    if (!select) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, ${JSON.stringify(chosen.id)});
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  assert.equal(changed, true, 'No se pudo cambiar el tema desde el menú.');

  const applied = await waitForExpression(
    cdp,
    ROOT_STATE_EXPRESSION,
    (state) => state.theme === chosen.id && state.bg === chosen.rgb,
    `el tema ${chosen.id} aplicado y guardado`,
    10000,
  );
  assert.notEqual(applied.bg, before.bg, 'El fondo no cambió al cambiar de tema.');
  pass(`menú abierto y tema ${before.theme} -> ${chosen.id} guardado en ${THEME_KEY}.`);

  // 3. Persistencia: recarga real del renderer y el tema guardado se aplica al arrancar.
  await cdp.send('Page.enable');
  await cdp.send('Page.reload', { ignoreCache: false });

  const restored = await waitForExpression(
    cdp,
    `(() => {
      const state = ${ROOT_STATE_EXPRESSION};
      return {
        ...state,
        header: Boolean(document.querySelector('header')),
        address: Boolean(document.querySelector(${JSON.stringify(ADDRESS_SELECTOR)})),
      };
    })()`,
    (state) => state.header && state.address && state.theme === chosen.id && state.bg === chosen.rgb,
    `el tema ${chosen.id} tras recargar la app`,
    30000,
  );
  await cdp.evaluate(STRAY_KEYS_EXPRESSION).catch(() => undefined);

  const reopened = await openSettingsMenu(cdp);
  assert.equal(reopened.theme, chosen.id, 'El menú no refleja el tema guardado tras recargar.');
  await closeSettingsMenu(cdp);
  pass(`tras recargar, el tema ${restored.theme} sigue aplicado y seleccionado en el menú.`);

  // 4. Búsqueda del inicio en un paso: escribir, Enter y resultados; sin botón intermedio.
  await runCommand(cdp, 'home');

  const startPage = await waitForExpression(
    cdp,
    `(() => {
      const forms = ${PAGE_SEARCH_FORMS};
      const form = forms.find((item) => item.querySelector(${JSON.stringify(START_INPUT)})) ?? null;
      const input = form?.querySelector(${JSON.stringify(START_INPUT)}) ?? null;
      return {
        forms: forms.length,
        hasInput: Boolean(input),
        iframe: Boolean(document.querySelector('iframe')),
        formButtons: form ? form.querySelectorAll('button').length : 0,
        submitButtons: form ? form.querySelectorAll('button[type="submit"]').length : 0,
      };
    })()`,
    (state) => state.forms === 1 && state.hasInput && !state.iframe,
    'la página de inicio con su formulario de búsqueda',
    20000,
  );
  // Sin mirar textos: el formulario de inicio solo debe tener su botón de envío.
  assert.equal(startPage.formButtons, 1, 'El formulario de inicio tiene botones de más: ¿volvió el botón intermedio?');
  assert.equal(startPage.submitButtons, 1, 'El único botón del formulario de inicio no es el de envío.');

  // Si el envío se pierde, bastan dos banderas: si el Enter llegó al campo y si el
  // formulario se envió. Separa «la tecla fue a otro sitio» de «el formulario no
  // reaccionó», que es toda la clasificación que hace falta aquí.
  await cdp.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(START_INPUT)});
    window.__e2eFieldEvents = { enterOnField: false, submit: false, valueAtEnter: null, hasFocusAtEnter: null };
    input?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      window.__e2eFieldEvents.enterOnField = true;
      window.__e2eFieldEvents.valueAtEnter = input.value;
      window.__e2eFieldEvents.hasFocusAtEnter = document.hasFocus();
    });
    document.addEventListener('submit', () => { window.__e2eFieldEvents.submit = true; }, true);
    return true;
  })()`);

  const typed = await cdp.evaluate(`(() => {
    const form = document.querySelector(${JSON.stringify(START_FORM_SCOPED)});
    const input = form?.querySelector(${JSON.stringify(START_INPUT)});
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(SEARCH_QUERY)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    return true;
  })()`);
  assert.equal(typed, true, 'No se pudo escribir en el formulario de inicio.');
  // El submit lee el estado de React, no el DOM: se espera a que el propio
  // formulario lo refleje (botón de envío habilitado) antes de pulsar Enter, en
  // lugar de confiar en un retardo fijo.
  await waitForExpression(
    cdp,
    `(() => {
      const form = document.querySelector(${JSON.stringify(START_FORM_SCOPED)});
      const input = form?.querySelector(${JSON.stringify(START_INPUT)});
      const submit = form?.querySelector('button[type="submit"]');
      return { value: input?.value ?? null, enabled: Boolean(submit) && !submit.disabled };
    })()`,
    (state) => state.value === SEARCH_QUERY && state.enabled,
    'la consulta del inicio aplicada en el formulario',
    5000,
  );
  await pressEnter(cdp);

  const searched = await waitForExpression(
    cdp,
    `(() => {
      // Ya en los resultados, el formulario de la pantalla es el de TerminusSearchPage;
      // el de la cabecera sigue en el DOM y se descarta.
      const forms = ${PAGE_SEARCH_FORMS};
      const form = forms[0] ?? null;
      const input = form?.querySelector('input[type="search"]') ?? null;
      let history = [];
      try {
        history = JSON.parse(localStorage.getItem(${JSON.stringify(HISTORY_KEY)}) ?? '[]');
      } catch {}
      return {
        forms: forms.length,
        inputValue: input?.value ?? null,
        address: document.querySelector(${JSON.stringify(ADDRESS_SELECTOR)})?.value ?? null,
        commandLogged: Array.isArray(history) && history.includes('search ' + ${JSON.stringify(SEARCH_QUERY)}),
      };
    })()`,
    (state) =>
      state.forms === 1 &&
      state.inputValue === SEARCH_QUERY &&
      /\bterminus:\/\/search\b/.test(state.address ?? '') &&
      state.commandLogged,
    'la búsqueda del inicio en un solo paso',
    25000,
  ).catch(async (error) => {
    const events = await cdp.evaluate('window.__e2eFieldEvents').catch(() => null);
    const probe = await cdp.evaluate(inputProbeExpression(ADDRESS_SELECTOR)).catch(() => null);
    console.log(`${LOG} Eventos del campo del inicio: ${JSON.stringify(events)}`);
    console.log(`${LOG} Foco y barra tras el Enter: ${JSON.stringify(probe)}`);
    throw error;
  });

  pass(`búsqueda del inicio en un paso («search ${SEARCH_QUERY}» registrado, resultados en ${searched.address}).`);
  // 5. La búsqueda lanzada arriba queda como chip reciente del inicio.
  await runCommand(cdp, 'home');
  const recent = await waitForExpression(
    cdp,
    `(() => {
      const form = document.querySelector(${JSON.stringify(START_FORM_SCOPED)});
      const chips = [...document.querySelectorAll(${JSON.stringify(RECENT_CHIP)})];
      const input = form?.querySelector(${JSON.stringify(START_INPUT)}) ?? null;
      return {
        onStart: Boolean(input),
        focused: document.activeElement === input,
        chips: chips.map((chip) => (chip.textContent ?? '').trim()),
        visible: chips
          .filter((chip) => chip.getClientRects().length > 0)
          .map((chip) => (chip.textContent ?? '').trim()),
      };
    })()`,
    (state) =>
      state.onStart &&
      state.focused &&
      state.chips[0] === SEARCH_QUERY &&
      state.visible.includes(SEARCH_QUERY),
    'la búsqueda reciente como chip del inicio y el campo enfocado',
    20000,
  );

  // Repetir `home` sin cambiar de pantalla también debe devolver el cursor al campo.
  await runCommand(cdp, 'home');
  await waitForExpression(
    cdp,
    `(() => {
      const input = document.querySelector(${JSON.stringify(START_INPUT)});
      return Boolean(input) && document.activeElement === input;
    })()`,
    (focused) => focused === true,
    'el campo del inicio enfocado al repetir "home"',
    20000,
  ).catch(async (error) => {
    const probe = await cdp
      .evaluate(`(() => {
        const input = document.querySelector(${JSON.stringify(START_INPUT)});
        const active = document.activeElement;
        return {
          hasFocus: document.hasFocus(),
          startInput: Boolean(input),
          startInputFocused: Boolean(input) && active === input,
          activeElement: (active?.tagName ?? '') + (active?.getAttribute('aria-label') ? '[' + active.getAttribute('aria-label') + ']' : ''),
        };
      })()`)
      .catch(() => null);
    console.log(`${LOG} Foco al repetir «home»: ${JSON.stringify(probe)}`);
    throw error;
  });

  pass(
    `la búsqueda del inicio queda como chip reciente (${recent.chips.length} guardada(s), ancla ${RECENT_CHIP}) y el campo recupera el foco al volver con "home".`,
  );

  // 6. Ventana estrecha (~430 px): el cartel del inicio cabe entero y las recientes se
  //    recortan a la más nueva, con la etiqueta del grupo oculta.
  const narrowTyped = await cdp.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(START_INPUT)});
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(NARROW_QUERY)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    return true;
  })()`);
  assert.equal(narrowTyped, true, 'No se pudo escribir la segunda búsqueda en el inicio.');
  await sleep(200);
  await pressEnter(cdp);

  await waitForExpression(
    cdp,
    `(() => ({
      address: document.querySelector(${JSON.stringify(ADDRESS_SELECTOR)})?.value ?? null,
      onStart: Boolean(document.querySelector(${JSON.stringify(START_INPUT)})),
    }))()`,
    (state) => /terminus:\/\/search/.test(state.address ?? '') && !state.onStart,
    'los resultados de la segunda búsqueda',
    25000,
  );

  // Dos recientes para que el recorte tenga algo que ocultar.
  await runCommand(cdp, 'home');
  await waitForExpression(
    cdp,
    `document.querySelectorAll(${JSON.stringify(RECENT_CHIP)}).length`,
    (count) => count >= 2,
    'las dos búsquedas recientes en el inicio',
    20000,
  );
  // 6.5. Pestañas de fondo vivas: una superficie por pestaña web, montada siempre.
  // Al abrir otra pestaña, la anterior sigue en el DOM y se oculta con `visibility`
  // (clase `invisible`), no con `display: none`, así que su audio, sus descargas y lo
  // escrito sobreviven al cambio de pestaña. Si el panel se desmontara vería la marca
  // `data-e2e-survived` desaparecer, que es lo que comprueba el paso.
  const panesBefore = await cdp.evaluate(
    `(() => {
      const panes = [...document.querySelectorAll('[data-e2e="browser-pane"]')];
      panes.forEach((pane) => { pane.dataset.e2eSurvived = 'si'; });
      return panes.length;
    })()`,
  );
  await runCommand(cdp, 'tab new web');
  const backgroundPanes = await waitForExpression(
    cdp,
    `(() => {
      const panes = [...document.querySelectorAll('[data-e2e="browser-pane"]')];
      const active = panes.filter((pane) => pane.getAttribute('data-active') === 'true');
      const inactive = panes.filter((pane) => pane.getAttribute('data-active') === 'false');
      const hidden = inactive[0] ?? null;
      const style = hidden ? getComputedStyle(hidden) : null;
      return {
        panes: panes.length,
        active: active.length,
        keepsWebview: Boolean(hidden && hidden.querySelector('webview')),
        survived: hidden ? hidden.dataset.e2eSurvived ?? null : null,
        ariaHidden: hidden ? hidden.getAttribute('aria-hidden') : null,
        display: style ? style.display : null,
        visibility: style ? style.visibility : null,
      };
    })()`,
    (state) =>
      state.panes >= 2 &&
      state.active === 1 &&
      state.survived === 'si' &&
      state.ariaHidden === 'true' &&
      state.display !== 'none' &&
      state.visibility === 'hidden',
    'la superficie de la pestaña de fondo montada y oculta por visibility',
    20000,
  );
  assert.equal(
    backgroundPanes.panes,
    panesBefore + 1,
    `Tras «tab new web» hay ${backgroundPanes.panes} superficies; se esperaban ${panesBefore + 1}.`,
  );
  pass(
    `pestaña de fondo viva: ${backgroundPanes.panes} superficies, la inactiva conserva su nodo (no se remonta) y se oculta con visibility (display: ${backgroundPanes.display}${backgroundPanes.keepsWebview ? ', con su <webview> adjunto' : ''}).`,
  );

  // Se cierra la pestaña extra para no alterar los pasos de pestañas que vienen después.
  await runCommand(cdp, 'tab close');
  await waitForExpression(
    cdp,
    `document.querySelectorAll('[data-e2e="browser-pane"]').length`,
    (count) => count === panesBefore,
    'volver a la pestaña que estaba activa antes de 6.5',
    10000,
  );


  // Tamaño real de la ventana antes de encogerla: es el que se restaura después.
  const wide = await cdp.evaluate(`(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    deviceScaleFactor: window.devicePixelRatio,
    mobile: false,
  }))()`);

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: NARROW_WIDTH,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const narrow = await waitForExpression(
    cdp,
    `(() => {
      const sign = document.querySelector(${JSON.stringify(START_SIGN)});
      const rect = sign?.getBoundingClientRect() ?? null;
      // Los glifos, no la caja: scrollWidth incluye la copia fantasma del glitch.
      const glyphs = document.createRange();
      if (sign) glyphs.selectNodeContents(sign);
      const glyphRect = glyphs.getBoundingClientRect();
      const box = document.querySelector(${JSON.stringify(START_CHIPS)});
      const label = document.querySelector(${JSON.stringify(START_CHIPS_LABEL)});
      return {
        width: window.innerWidth,
        pageWidth: document.documentElement.scrollWidth,
        fontSize: sign ? parseFloat(getComputedStyle(sign).fontSize) : 0,
        signFits: Boolean(sign) && glyphRect.width <= (rect?.width ?? 0) + 1,
        signInside: Boolean(rect) && rect.left >= -0.5 && rect.right <= window.innerWidth + 0.5,
        labelVisible: Boolean(label) && label.getClientRects().length > 0,
        chips: [...(box?.querySelectorAll('button') ?? [])].map((chip) => ({
          text: (chip.textContent ?? '').trim(),
          recent: chip.getAttribute('data-e2e') === 'recent-search',
          visible: chip.getClientRects().length > 0,
        })),
      };
    })()`,
    (state) =>
      state.width <= NARROW_WIDTH + 8 &&
      state.pageWidth <= state.width &&
      state.signFits &&
      state.signInside &&
      state.fontSize < 10 &&
      !state.labelVisible &&
      state.chips.filter((chip) => chip.recent && chip.visible).length === 1 &&
      state.chips.some((chip) => chip.recent && !chip.visible) &&
      state.chips.filter((chip) => !chip.recent).length > 0 &&
      state.chips.filter((chip) => !chip.recent).every((chip) => chip.visible),
    `el inicio a ${NARROW_WIDTH} px con el cartel entero`,
    20000,
  );

  const visibleRecent = narrow.chips.find((chip) => chip.recent && chip.visible);
  const hiddenRecent = narrow.chips.find((chip) => chip.recent && !chip.visible);
  assert.equal(visibleRecent?.text, NARROW_QUERY, 'La reciente visible no es la más nueva.');
  assert.equal(hiddenRecent?.text, SEARCH_QUERY, 'La reciente oculta no es la anterior.');

  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await restoreWideLayout(cdp, wide);

  pass(
    `ventana de ${NARROW_WIDTH} px: cartel entero (${narrow.fontSize.toFixed(2)} px, sin desbordar su caja) y solo la reciente más nueva («${NARROW_QUERY}») visible, con la etiqueta del grupo oculta.`,
  );

  // 7. Chips del inicio: pulsar una fija y una reciente lanza su búsqueda.
  const fixedChip = await cdp.evaluate(`(() => {
    const box = document.querySelector(${JSON.stringify(START_CHIPS)});
    const chips = [...(box?.querySelectorAll('button') ?? [])];
    // Las recientes llevan data-e2e; las fijas se distinguen por eso y por estar visibles.
    const chip = chips.find(
      (item) => item.getAttribute('data-e2e') !== 'recent-search' && item.getClientRects().length > 0,
    );
    if (!chip) return { clicked: false, total: chips.length };
    const query = (chip.textContent ?? '').trim();
    chip.click();
    return { clicked: true, query, total: chips.length };
  })()`);
  assert.equal(
    fixedChip.clicked,
    true,
    `No se encontró una chip fija en el inicio (${fixedChip.total} chips).`,
  );
  assert.ok(fixedChip.query.length > 0, 'La chip fija del inicio no tiene texto.');
  const fixedResult = await waitForSearchResults(
    cdp,
    fixedChip.query,
    `los resultados de la chip fija «${fixedChip.query}»`,
  );

  // Una consulta que ya es chip fija no se repite como reciente: la chip fija sigue
  // ahí y las recientes no ganan una copia. Es la regla de `mergeStartChips`.
  await runCommand(cdp, 'home');
  const afterChip = await waitForExpression(
    cdp,
    `(() => {
      const box = document.querySelector(${JSON.stringify(START_CHIPS)});
      const chips = [...(box?.querySelectorAll('button') ?? [])].map((chip) => ({
        text: (chip.textContent ?? '').trim(),
        recent: chip.getAttribute('data-e2e') === 'recent-search',
        visible: chip.getClientRects().length > 0,
      }));
      return {
        onStart: Boolean(document.querySelector(${JSON.stringify(START_INPUT)})),
        recents: chips.filter((chip) => chip.recent).map((chip) => chip.text),
        fixedVisible: chips.some(
          (chip) =>
            !chip.recent &&
            chip.text === ${JSON.stringify(fixedChip.query)} &&
            chip.visible,
        ),
      };
    })()`,
    (state) => state.onStart && state.fixedVisible,
    `la chip fija «${fixedChip.query}» de vuelta en el inicio`,
    20000,
  );
  assert.equal(
    afterChip.recents.length,
    2,
    `La consulta de una chip fija no debe duplicarse como reciente: ${JSON.stringify(afterChip.recents)}.`,
  );
  assert.ok(
    !afterChip.recents.includes(fixedChip.query),
    `La chip fija «${fixedChip.query}» se duplicó como reciente.`,
  );

  const recentClicked = await cdp.evaluate(`(() => {
    const chip = [...document.querySelectorAll(${JSON.stringify(RECENT_CHIP)})].find(
      (item) => (item.textContent ?? '').trim() === ${JSON.stringify(SEARCH_QUERY)} &&
        item.getClientRects().length > 0,
    );
    if (!chip) return false;
    chip.click();
    return true;
  })()`);
  assert.equal(recentClicked, true, 'No se encontró la chip reciente de la primera búsqueda.');
  const recentResult = await waitForSearchResults(
    cdp,
    SEARCH_QUERY,
    'los resultados de la chip reciente',
  );

  pass(
    `chip fija «${fixedChip.query}» (${fixedResult.address}) y reciente «${SEARCH_QUERY}» (${recentResult.address}) abren sus resultados; la fija no se duplica como reciente.`,
  );

  // 8. El sinónimo `inicio` hace lo mismo que `home` y reenfoca el campo.
  await runCommand(cdp, 'inicio');
  await waitForExpression(
    cdp,
    `(() => {
      const input = document.querySelector(${JSON.stringify(START_INPUT)});
      const probe = ${inputProbeExpression(ADDRESS_SELECTOR)};
      return {
        ...probe,
        onStart: Boolean(input),
        focused: Boolean(input) && document.activeElement === input,
        field: input ? { value: input.value, selStart: input.selectionStart } : null,
      };
    })()`,
    (state) => state.onStart && state.focused,
    'el inicio con el campo enfocado tras «inicio»',
    20000,
  ).catch(async (error) => {
    console.log(`${LOG} Enter tras «inicio»: ${JSON.stringify(await readEnterTrace(cdp))}`);
    throw error;
  });

  pass('el sinónimo «inicio» vuelve al inicio con el campo enfocado, como «home».');

  // 9. Segunda pestaña: se abre desde la barra, navega por su cuenta y la primera
  //    conserva su URL y su historial mientras tanto.
  // La sesión se guarda con retardo: se espera a que incluya el `inicio` del paso 9
  // (URL en el inicio, índice al final y entrada anterior distinta) antes de comparar.
  const firstTab = (
    await waitForExpression(
      cdp,
      SESSION_STATE_EXPRESSION,
      (state) =>
        state.tabs.length === 1 &&
        state.dom.onStart &&
        state.tabs[0].url === 'about:blank' &&
        state.tabs[0].index === state.tabs[0].history.length - 1 &&
        state.tabs[0].history.length >= 2 &&
        state.tabs[0].history[state.tabs[0].history.length - 2] !== 'about:blank',
      'la sesión guardada con la primera pestaña en el inicio',
      20000,
    )
  ).tabs[0];
  await runCommand(cdp, 'tab new web');

  const opened = await waitForExpression(
    cdp,
    SESSION_STATE_EXPRESSION,
    (state) =>
      state.tabs.length === 2 &&
      state.dom.tabs.length === 2 &&
      state.tabs[1].id !== firstTab.id &&
      state.active === state.tabs[1].id &&
      state.dom.selected === 1 &&
      state.dom.tabs[1].selected &&
      state.dom.onStart,
    'la segunda pestaña abierta, activa y en el inicio',
    20000,
  ).catch(async (error) => {
    const fingerprint = await cdp
      .evaluate(`(() => {
        let history = [];
        try {
          history = JSON.parse(localStorage.getItem(${JSON.stringify(HISTORY_KEY)}) ?? '[]');
        } catch {}
        return {
          lastCommands: Array.isArray(history) ? history.slice(-2) : [],
          dispatched: Array.isArray(history) && history.includes('tab new web'),
          address: document.querySelector(${JSON.stringify(ADDRESS_SELECTOR)})?.value ?? null,
          documentFocused: document.hasFocus(),
        };
      })()`)
      .catch(() => null);
    console.log(`${LOG} Huella de «tab new web»: ${JSON.stringify(fingerprint)}`);
    console.log(`${LOG} Enter tras «tab new web»: ${JSON.stringify(await readEnterTrace(cdp))}`);
    throw error;
  });
  assert.deepEqual(
    opened.tabs[0],
    firstTab,
    'Abrir la segunda pestaña cambió la URL o el historial de la primera.',
  );

  const secondTyped = await typeStartQuery(cdp, SECOND_QUERY);
  assert.equal(secondTyped, true, 'No se pudo escribir en el inicio de la segunda pestaña.');
  await sleep(200);
  await pressEnter(cdp);
  const secondResult = await waitForSearchResults(
    cdp,
    SECOND_QUERY,
    'los resultados de la segunda pestaña',
  );

  const navigated = await waitForExpression(
    cdp,
    SESSION_STATE_EXPRESSION,
    (state) =>
      state.tabs.length === 2 &&
      state.active === state.tabs[1].id &&
      state.tabs[1].url === secondResult.address &&
      state.tabs[1].history[state.tabs[1].index] === secondResult.address &&
      state.dom.address === secondResult.address,
    'la segunda pestaña en su propia búsqueda',
    20000,
  );
  assert.deepEqual(
    navigated.tabs[0],
    firstTab,
    'La primera pestaña cambió mientras la segunda navegaba.',
  );
  assert.ok(
    navigated.tabs[1].history.length >= 2,
    'La segunda pestaña no guardó su historial.',
  );

  pass(
    `segunda pestaña con «tab new web» en ${secondResult.address}, con la primera intacta en su URL e historial.`,
  );

  // 10. Volver a la primera: conserva su URL e historial, y «back»/«forward» solo
  //     mueven esa pestaña, no la segunda.
  const clicked = await cdp.evaluate(`(() => {
    const strip = [...document.querySelectorAll('[role="tab"]')];
    if (strip.length < 2) return false;
    strip[0].click();
    return true;
  })()`);
  assert.equal(clicked, true, 'No se pudo pulsar la primera pestaña.');

  const backOnFirst = await waitForExpression(
    cdp,
    SESSION_STATE_EXPRESSION,
    (state) =>
      state.active === firstTab.id &&
      state.dom.selected === 1 &&
      state.dom.tabs[0].selected &&
      state.dom.address === shownAddress(firstTab.url),
    'la primera pestaña activa con su URL',
    20000,
  );
  assert.deepEqual(
    backOnFirst.tabs[0],
    firstTab,
    'La primera pestaña perdió su historial al volver a ella.',
  );
  assert.equal(
    backOnFirst.tabs[1].url,
    secondResult.address,
    'La segunda pestaña perdió su URL al volver a la primera.',
  );

  await runCommand(cdp, 'back');
  const wentBack = await waitForExpression(
    cdp,
    SESSION_STATE_EXPRESSION,
    (state) =>
      state.tabs[0].index === firstTab.index - 1 &&
      state.tabs[0].url === firstTab.history[firstTab.index - 1] &&
      state.dom.address === shownAddress(state.tabs[0].url),
    '«back» recorriendo el historial de la primera pestaña',
    25000,
  );
  assert.deepEqual(
    wentBack.tabs[1],
    backOnFirst.tabs[1],
    'El historial de la segunda pestaña cambió al retroceder en la primera.',
  );

  await runCommand(cdp, 'forward');
  const wentForward = await waitForExpression(
    cdp,
    SESSION_STATE_EXPRESSION,
    (state) =>
      state.tabs[0].index === firstTab.index &&
      state.tabs[0].url === firstTab.url &&
      state.dom.address === shownAddress(firstTab.url),
    '«forward» devolviendo la primera pestaña a su URL',
    25000,
  );

  assert.deepEqual(
    wentForward.tabs[1],
    backOnFirst.tabs[1],
    'El historial de la segunda pestaña cambió al avanzar en la primera.',
  );

  pass(
    `la primera pestaña conserva URL e historial (${firstTab.history.length} entradas) y «back»/«forward» lo recorren sin tocar la segunda.`,
  );

  // 11. Recargar el renderer: las dos pestañas vuelven con su URL, su historial y la activa.
  const beforeReload = await cdp.evaluate(SESSION_STATE_EXPRESSION);
  await cdp.send('Page.enable');
  await collectStrayKeys(cdp);
  await cdp.send('Page.reload', { ignoreCache: false });

  const restoredTabs = await waitForExpression(
    cdp,
    SESSION_STATE_EXPRESSION,
    (state) =>
      state.dom.header &&
      state.tabs.length === beforeReload.tabs.length &&
      state.dom.tabs.length === beforeReload.tabs.length &&
      state.active === beforeReload.active &&
      state.dom.selected === 1 &&
      state.tabs.every((tab, index) => {
        const prior = beforeReload.tabs[index];
        return (
          tab.id === prior.id &&
          tab.url === prior.url &&
          tab.index === prior.index &&
          tab.history.length === prior.history.length &&
          tab.history.every((entry, position) => entry === prior.history[position])
        );
      }) &&
      state.dom.address === shownAddress(beforeReload.tabs[0].url),
    'las dos pestañas con su URL e historial tras recargar el renderer',
    30000,
  );
  await cdp.evaluate(STRAY_KEYS_EXPRESSION).catch(() => undefined);

  assert.equal(
    restoredTabs.tabs[1].url,
    secondResult.address,
    'La segunda pestaña no volvió a su búsqueda tras recargar.',
  );

  pass(
    `tras recargar, las 2 pestañas vuelven con su URL e historial (${restoredTabs.tabs[0].history.length} y ${restoredTabs.tabs[1].history.length} entradas) y la primera sigue activa.`,
  );

  // 12. Búsqueda en vuelo y cambio de pestaña: el payload cae solo en la pestaña que
  //     la lanzó y ninguna se queda cargando. Antes la respuesta se aplicaba a la
  //     pestaña activa al resolver, así que cambiarse de pestaña la perdía. La
  //     respuesta se retrasa con la red emulada para que la carrera no dependa de lo
  //     que tarde el proveedor: la petición sigue en vuelo al cambiar de pestaña.
  await cdp.send('Network.enable');
  const throttle = (latency) =>
    cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  await throttle(2000);

  let race = null;
  try {
    for (let attempt = 1; attempt <= 3 && !race; attempt += 1) {
      // Siempre desde el mismo sitio: la primera pestaña en el inicio.
      await clickTab(cdp, 1);
      await runCommand(cdp, 'home');
      await waitForExpression(
        cdp,
        RESULTS_STATE_EXPRESSION,
        (state) => state.onStart,
        'el inicio de la primera pestaña antes de la carrera',
        15000,
      );

      const query = attempt === 1 ? IN_FLIGHT_QUERY : `${IN_FLIGHT_QUERY} ${attempt}`;
      // La consulta se escribe y se envía en el formulario del inicio: después de
      // `home` la barra y el campo del inicio se pelean el foco, y un Enter acabaría
      // en el sitio equivocado. El clic en el botón no depende del foco.
      const typed = await typeStartQuery(cdp, query);
      assert.equal(typed, true, 'No se pudo escribir la consulta de la carrera en el inicio.');
      await waitForExpression(
        cdp,
        `(() => {
          const form = document.querySelector(${JSON.stringify(START_FORM_SCOPED)});
          const input = form?.querySelector(${JSON.stringify(START_INPUT)});
          const submit = form?.querySelector('button[type="submit"]');
          return { value: input?.value ?? null, enabled: Boolean(submit) && !submit.disabled };
        })()`,
        (state) => state.value === query && state.enabled,
        'la consulta de la carrera aplicada en el inicio',
        5000,
      );
      const submitted = await cdp.evaluate(`(() => {
        const form = document.querySelector(${JSON.stringify(START_FORM_SCOPED)});
        const submit = form?.querySelector('button[type="submit"]');
        if (!submit || submit.disabled) return false;
        submit.click();
        return true;
      })()`);
      assert.equal(
        submitted,
        true,
        'No se pudo enviar la consulta de la carrera desde el inicio.',
      );

      // La página de resultados se pinta al momento (solo cambia el estado local), con
      // la petición todavía en vuelo; el cambio va por la tira de pestañas, no por la
      // barra, que llegaría tarde.
      const inFlight = await waitForExpression(
        cdp,
        RESULTS_STATE_EXPRESSION,
        (state) => !state.onStart && state.query === query,
        'la página de resultados antes de cambiar de pestaña',
        5000,
      );
      await clickTab(cdp, 2);
      if (inFlight.busy !== 'true') continue;

      // La segunda pestaña queda activa mientras la primera responde. Si la respuesta
      // se aplicara a la pestaña activa, aquí aparecería la consulta nueva. En vez de
      // dormir 4 s fijos se espera al fetch de la pestaña 1: el renderer es el mismo
      // documento, así que su entrada de recurso aparece aquí, y cuando tiene
      // `responseEnd` el payload ya viajó a su pestaña.
      await waitForExpression(
        cdp,
        `(() => {
          const name = '/api/search?q=' + ${JSON.stringify(encodeURIComponent(query))};
          const entries = performance.getEntriesByType('resource')
            .filter((entry) => entry.name.includes(name));
          return { requests: entries.length, done: entries.some((entry) => entry.responseEnd > 0) };
        })()`,
        (state) => state.done,
        'la respuesta de la búsqueda en vuelo',
        15000,
      );
      // Un frame de margen para que React aplique el payload antes de mirar la otra.
      await sleep(120);
      const otherTab = await waitForExpression(
        cdp,
        RESULTS_STATE_EXPRESSION,
        (state) => state.query === SECOND_QUERY && state.busy === 'false',
        'la segunda pestaña intacta mientras la primera responde',
        10000,
      );
      assert.notEqual(
        otherTab.query,
        query,
        'La respuesta de la búsqueda se aplicó a la pestaña activa en vez de a la que la lanzó.',
      );

      await clickTab(cdp, 1);
      const origin = await waitForExpression(
        cdp,
        RESULTS_STATE_EXPRESSION,
        (state) => state.query === query && state.busy === 'false',
        'la búsqueda resuelta en la pestaña que la lanzó',
        25000,
      );
      assert.equal(origin.busy, 'false', 'La pestaña que lanzó la búsqueda se quedó cargando.');
      race = { query, otherTab, origin, attempt };
    }
  } finally {
    await throttle(0).catch(() => undefined);
  }

  assert.ok(race, 'No se pudo pillar una búsqueda en vuelo al cambiar de pestaña en 3 intentos.');
  pass(
    `búsqueda «${race.query}» en vuelo (intento ${race.attempt}, red emulada) y salto a la pestaña 2: la 2 sigue en «${race.otherTab.query}» y la 1 resuelve la suya, sin quedarse cargando.`,
  );

  // 13. Descarga real: el enlace del fixture responde con `Content-Disposition`,
  //     el proceso principal lo escribe en la carpeta forzada y el panel lo lista
  //     como completado. Se comprueba el archivo en disco, no solo la interfaz.
  downloadFixture = await startDownloadFixture();
  await clickTab(cdp, 1);
  await runCommand(cdp, `goto ${downloadFixture.pageUrl}`);
  await waitForExpression(
    cdp,
    ACTIVE_GUEST_EXPRESSION,
    (state) => state.has && state.url === downloadFixture.pageUrl,
    'la página del fixture de descargas en la pestaña nativa',
    30000,
  );

  const clickedDownload = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-e2e="browser-pane"][data-active="true"]');
    const view = pane ? pane.querySelector('webview') : document.querySelector('webview');
    if (!view || typeof view.executeJavaScript !== 'function') return false;
    return Promise.resolve(
      view.executeJavaScript('(() => { const link = document.getElementById("dl"); if (!link) return false; link.click(); return true; })()')
    ).then((value) => Boolean(value));
  })()`);
  assert.equal(clickedDownload, true, 'No se pudo pulsar el enlace de descarga del fixture.');

  const expectedFile = path.join(DOWNLOAD_DIR, downloadFixture.fileName);
  const fileDeadline = Date.now() + 25000;
  let fileContent = null;
  while (Date.now() < fileDeadline) {
    if (fs.existsSync(expectedFile)) {
      fileContent = fs.readFileSync(expectedFile, 'utf8');
      if (fileContent === downloadFixture.body) break;
    }
    await sleep(200);
  }
  assert.equal(
    fileContent,
    downloadFixture.body,
    `La descarga no llegó a ${expectedFile} con su contenido.`,
  );

  const openedPanel = await cdp.evaluate(`(() => {
    const button = document.querySelector('[data-e2e="downloads-toggle"]');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert.equal(openedPanel, true, 'No se encontró el botón de descargas en la barra.');

  const listed = await waitForExpression(
    cdp,
    DOWNLOADS_EXPRESSION,
    (state) =>
      state.open &&
      state.rows.some((row) => row.name === downloadFixture.fileName && row.state === 'completed'),
    'la descarga completada en el panel',
    20000,
  );
  const row = listed.rows.find((entry) => entry.name === downloadFixture.fileName);
  assert.ok(row, 'El panel no listó el archivo descargado.');

  pass(
    `descarga real de «${downloadFixture.fileName}» (${downloadFixture.body.length} B) escrita en la carpeta temporal y listada como completada en el panel.`,
  );

  // 14. target=_blank: el enlace del invitado abre una pestaña nueva de la app, la
  //     deja activa y la de origen sigue en su página (antes recargaba la misma).
  newTabFixture = await startNewTabFixture();
  await clickTab(cdp, 1);
  await runCommand(cdp, `goto ${newTabFixture.pageUrl}`);
  await waitForExpression(
    cdp,
    ACTIVE_GUEST_EXPRESSION,
    (state) => state.has && state.url === newTabFixture.pageUrl,
    'la página del fixture de pestaña nueva en el invitado',
    30000,
  );

  // La comparación usa el estado persistido, que se escribe con retardo: hay que
  // esperar a que la sesión guardada refleje la página del fixture antes de medir.
  const beforeNewTab = await waitForExpression(
    cdp,
    SESSION_STATE_EXPRESSION,
    (state) => state.tabs[0]?.url === newTabFixture.pageUrl && state.active === state.tabs[0].id,
    'la pestaña de origen con la página del fixture en la sesión guardada',
    15000,
  );
  // El clic se manda con eventos de ratón del propio invitado (`sendInputEvent`): un
  // `link.click()` por `executeJavaScript` no lleva gesto de usuario y Chromium trata
  // el `target=_blank` como ventana emergente, así que no abre nada.
  const clickedBlank = await cdp.evaluate(`(() => {
    const view = document.querySelector('[data-e2e="browser-pane"][data-active="true"] webview');
    if (!view || typeof view.sendInputEvent !== 'function') {
      return { ok: false, reason: 'el invitado no expone sendInputEvent' };
    }
    return Promise.resolve(
      view.executeJavaScript('(() => { const link = document.getElementById("nueva"); if (!link) return null; const box = link.getBoundingClientRect(); const hit = document.elementFromPoint(Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2), hit: hit?.id || hit?.tagName || null, viewport: window.innerWidth + "x" + window.innerHeight }; })()')
    ).then((point) => {
      if (!point) return { ok: false, reason: 'el fixture no tiene el enlace' };
      if (point.hit !== 'nueva') {
        return {
          ok: false,
          reason:
            'el punto ' +
            point.x +
            ',' +
            point.y +
            ' cae sobre ' +
            point.hit +
            ' (ventana ' +
            point.viewport +
            ')',
        };
      }
      view.focus();
      view.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
      view.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      view.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      return { ok: true, point };
    });
  })()`);
  assert.equal(
    clickedBlank.ok,
    true,
    `No se pudo pulsar el enlace target=_blank del fixture (${clickedBlank.reason}).`,
  );

  const openedTab = await waitForExpression(
    cdp,
    SESSION_STATE_EXPRESSION,
    (state) => {
      const created = state.tabs[state.tabs.length - 1];
      return (
        state.tabs.length === beforeNewTab.tabs.length + 1 &&
        state.dom.tabs.length === state.tabs.length &&
        state.dom.selected === 1 &&
        state.active === created.id &&
        created.url === newTabFixture.destinationUrl &&
        state.dom.address === newTabFixture.destinationUrl &&
        state.tabs[0].url === newTabFixture.pageUrl
      );
    },
    'la pestaña nueva del enlace target=_blank, activa y con su URL',
    25000,
  );

  assert.equal(
    openedTab.tabs[0].id,
    beforeNewTab.tabs[0].id,
    'La pestaña de origen cambió de id al abrir un enlace target=_blank.',
  );
  assert.equal(
    openedTab.tabs[0].url,
    newTabFixture.pageUrl,
    'La pestaña de origen navegó en vez de abrir una pestaña nueva.',
  );
  assert.equal(
    openedTab.tabs[0].history.includes(newTabFixture.destinationUrl),
    false,
    'La pestaña de origen guardó el destino en su propio historial.',
  );

  const loadedDestination = await waitForExpression(
    cdp,
    ACTIVE_GUEST_EXPRESSION,
    (state) => state.has && state.url === newTabFixture.destinationUrl,
    'el destino cargado en el invitado de la pestaña nueva',
    20000,
  );

  pass(
    `target=_blank desde el invitado abre la pestaña ${openedTab.tabs.length} en ${loadedDestination.url} y la deja activa, con la de origen intacta en ${openedTab.tabs[0].url}.`,
  );

  // 15. Pestaña de fondo viva de verdad: el contador de la página sigue avanzando
  //     mientras la pestaña está oculta y el documento no se recrea al volver.
  backgroundFixture = await startBackgroundTabFixture();
  await clickTab(cdp, 1);
  await runCommand(cdp, `goto ${backgroundFixture.pageUrl}`);
  const firstBeat = await waitForExpression(
    cdp,
    ACTIVE_GUEST_COUNTER_EXPRESSION,
    (state) =>
      state.has &&
      state.url === backgroundFixture.pageUrl &&
      typeof state.value === 'number' &&
      state.value >= 1 &&
      typeof state.createdAt === 'string',
    'el contador del fixture avanzando en la pestaña 1',
    30000,
  );
  const backgroundTabId = await cdp.evaluate(
    `(() => {
      const pane = document.querySelector('[data-e2e="browser-pane"][data-active="true"]');
      return pane?.dataset.tabId ?? null;
    })()`,
  );
  assert.ok(backgroundTabId, 'No se encontró el panel activo con el contador.');

  await clickTab(cdp, 2);
  await waitForExpression(
    cdp,
    `(() => {
      const pane = document.querySelector('[data-e2e="browser-pane"][data-active="true"]');
      return pane?.dataset.tabId ?? null;
    })()`,
    (tabId) => Boolean(tabId) && tabId !== backgroundTabId,
    'la pestaña 2 activa con la del contador en segundo plano',
    10000,
  );
  await sleep(1200);
  await clickTab(cdp, 1);

  const returnedBeat = await waitForExpression(
    cdp,
    ACTIVE_GUEST_COUNTER_EXPRESSION,
    (state) =>
      state.has &&
      state.url === backgroundFixture.pageUrl &&
      state.createdAt === firstBeat.createdAt &&
      typeof state.value === 'number' &&
      state.value > firstBeat.value,
    'el contador de la pestaña 1 tras volver del segundo plano',
    10000,
  );
  assert.equal(
    returnedBeat.createdAt,
    firstBeat.createdAt,
    'La pestaña de fondo recreó el documento al volver.',
  );

  pass(
    `pestaña de fondo viva: el contador siguió de ${firstBeat.value} a ${returnedBeat.value} mientras la pestaña 1 estaba oculta y el documento es el mismo (${returnedBeat.createdAt}).`,
  );

  // El override de respaldo deja la ventana con su tamaño real, pero sigue siendo
  // una emulación: se intenta quitar al final para no cerrar con ella puesta.
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);

  assert.equal(
    stepsRun,
    TOTAL_STEPS,
    'pasos ejecutados: ' + stepsRun + '/' + TOTAL_STEPS,
  );

}

try {
  if (process.platform !== 'win32') {
    console.log(`${LOG} SKIP: la prueba arranca el instalador y solo corre en Windows.`);
  } else {
    await main();
  }
} catch (error) {
  console.error(`${LOG} FAIL: ${error instanceof Error ? error.message : String(error)}`);
  if (app?.logs().trim()) {
    console.error(`${LOG} Log de la app (cola):\n${app.logs().trim()}`);
  }
  // Una imagen del estado en el momento del fallo ahorra adivinar con el JSON del timeout.
  await captureFailureScreenshot(app?.client, 'ui');
  process.exitCode = 1;
} finally {
  // Una sola línea para la corrida entera, en verde o en fallo: el FAIL de arriba dice
  // en qué paso fue. La recarga del paso 12 borra el renderer, por eso se lee antes.
  if (app?.client) await logStrayKeys(app.client, 'fin de la corrida').catch(() => undefined);
  // El paso del E2E en CI lee esta línea para comparar con el total esperado.
  console.log(LOG + ' STEPS: ' + stepsRun + '/' + TOTAL_STEPS);
  await app?.cleanup();
  downloadFixture?.server?.close();
  newTabFixture?.server?.close();
  backgroundFixture?.server?.close();
  try {
    fs.rmSync(DOWNLOAD_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch (error) {
    console.warn(
      `No se pudo borrar la carpeta de descargas ${DOWNLOAD_DIR}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
