# Terminus 0.3.1 — Windows x64

Release construida desde `main` con las correcciones de búsqueda, el hito 6 (navegador de uso diario), la cobertura del servidor y Electron, el troceo de los archivos grandes y la limpieza de dependencias. La instalación sigue siendo por usuario y sin firma Authenticode.

## Cambios

- **Una búsqueda ya no pisa a la que vino después.** Con dos búsquedas seguidas, si la primera respondía más tarde que la segunda, su resultado reemplazaba al de la nueva y la página de resultados mostraba una consulta distinta de la de la barra de direcciones, sin recuperarse sola. Ahora el resultado se descarta cuando la pestaña ya no está en esa búsqueda: la consulta que ves en la barra y la que aparece en la página dejan de poder contradecirse. Medido con dos búsquedas encoladas desde la app instalada: desajuste en 7 de 7 corridas antes (dos de ellas permanentes), en 0 de 3 después. Atrás, adelante y recargar una búsqueda siguen mostrando sus resultados.
- **La búsqueda se queda en su pestaña.** Si cambiabas de pestaña mientras una búsqueda estaba en vuelo, la respuesta se descartaba y esa pestaña se quedaba cargando para siempre. Ahora la respuesta se aplica a la pestaña que lanzó la búsqueda, esté activa o no. Verificado con dos pestañas en la app instalada: con la búsqueda en vuelo en la segunda y salto a la primera, la primera sigue en el inicio y la segunda muestra sus 10 resultados al volver; y con una búsqueda en vuelo en cada pestaña, cada una termina con su propia consulta y sus 10 resultados.
- **Ctrl+F nativo dentro de la página.** En ELECTRON, `Ctrl+F` busca dentro del `<webview>` NATIVO con `findInPage`, muestra el recuento `n/m`, permite siguiente/anterior con Enter y `Shift+Enter` y limpia el resaltado al cerrar. El aviso de «cambia de modo» queda solo para la vista REAL directa.
- **`target=_blank` abre una pestaña de Terminus.** Un enlace con `target=_blank` o `window.open` dentro del invitado crea una pestaña nueva, activa y con su URL; los esquemas que no son web y los enlaces que bloquea el adblock no ganan pestaña.
- **Permisos con diálogo.** Micrófono, notificaciones, portapapeles y acceso a carpetas elegidas se preguntan al usuario solo para el frame principal del origen local; los iframes remotos no pueden pedirlos y el resto se deniega sin preguntar. La decisión se recuerda por sitio.
- **Descargas de sitios.** Los enlaces con `Content-Disposition` o descarga directa pasan por `will-download` en la sesión por defecto y en cada sesión de sitio, con nombres seguros, progreso, cancelación y carpeta forzada opcional (`TERMINUS_DOWNLOAD_DIR`); la descarga aparece en su panel con su estado.
- **Pestañas de fondo vivas.** Cada pestaña web mantiene montada su superficie; la inactiva se oculta con `visibility` en vez de desmontarse, así el audio, las descargas en curso y los formularios sobreviven al cambio. El tope es de **6 pestañas web vivas**: al superarlo se descartan las inactivas menos usadas (LRU), que conservan URL, título e historial y se recargan al activarlas. Medido en la app empaquetada: cada pestaña viva extra suma ~31–37 MB privados y un renderer; con 6 vivas el peor caso medido es 666,2 MB privados (estimación ~0,70 GB).
- **Sesión compartida opcional.** Configuración → Sesión alterna entre una partición por host (`persist:terminus-site-<host>`, por defecto) y una compartida (`persist:terminus-shared`) para SSO; las pestañas abiertas recrean su invitado al cambiar.
- **Extensiones desempaquetadas.** Configuración → Extensiones de navegador carga una carpeta con `manifest.json` MV2/MV3, la persiste y la aplica solo a las sesiones de sitio; `session.defaultSession` (la UI de la app) queda fuera.
- **Pestañas NATIVO restauradas y `tab new <url>` corregido.** Una pestaña guardada en NATIVO vuelve en ese modo al recargar, y el comando `tab new <url>` ya no navega la pestaña anterior.

## Herramientas internas del E2E instalado

No cambian lo que ves en la aplicación; son para que las suites digan la verdad cuando fallan.

- **Espera asentada.** La espera de resultados acepta la página solo con `aria-busy="false"`.
- **Log de las suites fallidas.** El log de una suite que falla se copia a `failure-<suite>-<fecha>.log` y su ruta sale en consola; una corrida en verde no deja copias.
- **Sonda de foco y selección.** Las esperas que fallan registran si el documento tiene el foco, el valor y la selección de la barra de direcciones y si la lista de sugerencias está desplegada.
- **Búsqueda con cambio de pestaña.** El paso 13 de `ui` lanza una búsqueda, cambia de pestaña con la petición en vuelo y exige que el resultado caiga solo en la pestaña que la lanzó y que ninguna se quede cargando.
- **Pestaña de fondo viva.** El paso 16 de `ui` abre un fixture con un contador que avanza por `setInterval`, cambia a la pestaña 2, espera y al volver exige que el contador haya avanzado y que el documento sea el mismo. La suite alemana repite el total sin cambios.
- **Traza del buscador.** El campo del buscador de Ctrl+F queda trazado después de escribir y en cada evento posterior; si el texto deja de coincidir, la traza se imprime en el log.

## Seguridad y dependencias

- `npm audit` queda en **0 vulnerabilidades** (antes 18). Se cerraron `vite` (crítica), `sanitize-html` y `domutils` en producción, y los avisos de la cadena de `electron-builder` en desarrollo con overrides acotados en `package.json` (`tar` 8.2.3, `minimatch` 11.0.28, `semver` 7.8.6).
- El gate `scripts/lib/audit-gate.mjs` mantiene el nivel estricto `moderate`; la última exclusión (`picomatch`, GHSA-fc5q-39xc-vjpf) se retiró: `AUDIT_WAIVERS` queda vacío.
- No hay cambios en la política de red privada ni en la CSP de producción.

## Calidad y mantenibilidad

- **Cobertura del servidor y Electron.** `server.ts` se puede importar en proceso (`startServer` exportado y `TERMINUS_SERVER_NO_AUTOSTART=1` solo para pruebas) y la cobertura incluye `server.ts` y `electron/**/*.cjs` (sin el arranque `electron/main.cjs`, cubierto por el E2E). Total: **89 archivos y 536 pruebas**; líneas **59,83 %**, ramas 49,07 %, funciones 56,27 %, sentencias 58,33 % (antes 53,2 / 43,2 / 50,5 / 52,0). Umbrales de `vitest.config.ts`: **57/53/46/55**.
- **Archivos grandes troceados.** `src/utils/commandProcessor.ts` (2781 → 1783 líneas), `src/components/WebBrowserSurface.tsx` (2195 → 1991) y `electron/main.cjs` (2230 → 1855) delegan en módulos nuevos bajo `src/utils/commandProcessor/`, `src/components/browserSurface/` y `electron/archives.cjs` (con 10 pruebas nuevas). Ningún archivo de producción supera las 2000 líneas.

## Verificación

- `npm run lint`: correcto (`tsc --noEmit` y `eslint .`).
- `npm test`: **89 archivos, 536 pruebas**, todas pasan.
- `npm run test:coverage`: umbrales 57/53/46/55 superados (59,83 / 56,27 / 49,07 / 58,33 %).
- `npm run build:server` y `npm run desktop:build`: correctos; genera `Terminus Setup 0.3.1.exe`.
- E2E sobre la app empaquetada: `ctrl-f 7/7 · ui 16/16 · ui-de 16/16 · browser 6/6 · network 16/16`.
- El workflow `Release` del tag `v0.3.1` construyó el instalador con `npm run desktop:build`, lo instaló con `/S` en limpio, ejecutó `ctrl-f` sobre la app instalada y publicó la release el 28 de diciembre de 2026 (run 52249065845).

## Artefactos

El release `v0.3.1` (https://github.com/earenbaz80/terminus/releases/tag/v0.3.1) publica:

- `Terminus.Setup.0.3.1.exe` (141.410.977 bytes; instalador NSIS, mismo binario que `Terminus Setup 0.3.1.exe`)
- `SHA256SUMS.txt` (91 bytes; hash SHA-256 del instalador publicado)

### SHA-256

```text
94977f1ee3eb8ce64b71a05241ca5cd4cae987831949f1fa1fa45cef8b5a0e9c  Terminus.Setup.0.3.1.exe
```

`SHA256SUMS.txt` contiene esa misma línea. Verifica el fichero descargado:

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath 'Terminus.Setup.0.3.1.exe').Hash.ToLowerInvariant()
(Get-AuthenticodeSignature -LiteralPath 'Terminus.Setup.0.3.1.exe').Status
```

## Instalación

1. Descarga `Terminus.Setup.0.3.1.exe`.
2. Ejecútalo (o instala en silencio con `.\Terminus.Setup.0.3.1.exe /S`).
3. La instalación es por usuario, en `%LOCALAPPDATA%\Programs\Terminus`. Instalar encima de una versión anterior conserva el perfil (tema, pestañas, búsquedas recientes).

## Firma

Terminus se distribuye sin firma Authenticode por decisión del proyecto. Windows SmartScreen puede advertir al ejecutar el instalador; la verificación se hace con el hash publicado en `SHA256SUMS.txt` y el estado de Authenticode debe ser `NotSigned`.
