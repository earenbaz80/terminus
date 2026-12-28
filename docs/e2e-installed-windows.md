# E2E instalado en un runner Windows interactivo

Esta guía prepara la ejecución de `npm run test:e2e:installed` en un runner de GitHub Actions con una sesión de escritorio Windows real. El E2E valida la app Electron instalada, no `electron .`:

- arranca el ejecutable instalado con un perfil temporal;
- carga `https://example.com/` para el iframe REAL cross-origin y sirve un fixture HTTP local en otro puerto para las vistas `OSCURO` y `TEXTO`;
- obtiene el control del renderer mediante CDP;
- envía `Ctrl+F` con `SendKeys` nativo de Windows y, si otra ventana retiene el primer plano o la tecla se pierde, repite el atajo por CDP (mismo `before-input-event` de Chromium y mismo IPC);
- comprueba que el buscador encuentra texto real en las vistas `OSCURO` y `TEXTO`.

La única salida a Internet es `https://example.com/`; el resto se sirve en loopback.

## Requisitos del runner

- Windows 10/11 x64, dedicado a CI (máquina física o VM).
- Una cuenta de Windows con sesión iniciada y **escritorio interactivo desbloqueado**.
- El runner debe ejecutarse con `run.cmd` en esa sesión, no como servicio.
- PowerShell 5.1 disponible (`powershell.exe`).
- Node.js 22 o superior; el workflow ya instala Node 22 con `actions/setup-node`.
- Salida a GitHub y al registro de npm para `npm ci`.
- Permisos para instalar el NSIS por usuario en `%LOCALAPPDATA%\Programs\Terminus`.
- Sin suspensión, bloqueo de pantalla ni desconexión de RDP durante la prueba.

### El runner no puede ser un servicio

Un runner instalado con `svc.cmd install` se ejecuta en la **sesión 0**, sin escritorio interactivo. En ese contexto `AppActivate` y `SendKeys` no pueden activar la ventana de Terminus y el E2E falla con un mensaje similar a:

```text
No se pudo activar la ventana de Terminus.
```

Configura el runner y arráncalo desde la sesión del usuario:

```powershell
.\config.cmd --url https://github.com/<owner>/<repo> --token <token> --labels terminus-e2e
.\run.cmd
```

GitHub añade automáticamente las etiquetas `self-hosted`, `Windows` y `X64`; `terminus-e2e` es la etiqueta personalizada que usará el workflow. No uses `svc.cmd install` para este runner.

Para comprobar que el proceso está en una sesión interactiva:

```powershell
(Get-Process -Id $PID).SessionId
```

Debe devolver un valor distinto de `0`. Si devuelve `0`, el runner está en la sesión de servicios y el E2E no puede funcionar.

### Mantener la sesión disponible

En la cuenta del runner:

```powershell
powercfg /change standby-timeout-ac 0
powercfg /change monitor-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
```

Desactiva el bloqueo automático y el protector de pantalla. Si usas RDP, no dejes la sesión desconectada ni bloqueada; el runner debe seguir en una sesión con escritorio visible. Para un runner dedicado, es preferible usar la consola de la VM o una sesión RDP que permanezca conectada.

No ejecutes Terminus como administrador: `SendKeys` puede ser bloqueado por UIPI si la app y el proceso que envía las teclas tienen niveles de integridad distintos.

## Configurar el repositorio

En **Settings → Secrets and variables → Actions → Variables** crea:

| Variable | Valor | Uso |
| --- | --- | --- |
| `TERMINUS_CI_RUNNER` | `terminus-e2e` | Etiqueta del runner interactivo. |
| `TERMINUS_RUN_INSTALLED_E2E` | `true` | Opcional: ejecutar el E2E en cada push a `main` y en PRs del mismo repositorio. |

Recomendación: deja `TERMINUS_RUN_INSTALLED_E2E` sin definir y lanza el E2E solo con `workflow_dispatch`. Así el runner interactivo no ejecuta la prueba en cada cambio.

`TERMINUS_CI_RUNNER` debe contener **una sola etiqueta**. El workflow usa la etiqueta configurada para `push` (que ya solo ocurre en `main`), `workflow_dispatch` y PRs del mismo repositorio, pero **nunca** la usa para un PR desde un fork:

```yaml
runs-on: ${{ (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository) && 'windows-latest' || vars.TERMINUS_CI_RUNNER || 'windows-latest' }}
```

Sin la variable el job usa `windows-latest`: allí el escritorio no está garantizado, pero el preflight decide y la corrida 43384471680 ejecutó los tres guiones en verde (Ctrl+F, UI y UI en alemán). Para ejecuciones repetidas conviene un runner propio con `TERMINUS_CI_RUNNER`. En PRs desde forks se omiten la instalación y el E2E, aunque `TERMINUS_RUN_INSTALLED_E2E` esté activo.

> **Seguridad:** al definir `TERMINUS_CI_RUNNER`, los jobs de `push`, `workflow_dispatch` y PRs del mismo repositorio se ejecutan en ese runner, no solo el E2E. El workflow fuerza `windows-latest` para PRs desde forks, pero un runner autoalojado sigue siendo una superficie de riesgo. No lo configures para un repositorio público que acepte PRs de desconocidos; usa un runner dedicado y, preferiblemente, una VM desechable o una instantánea restaurable.

## Vigilancia del nocturno

El cron de CI (`30 3 * * *`) dispara las cinco suites en `main`. Que GitHub deje de lanzarlo —el cron se desactiva tras semanas de inactividad, el YAML pierde `on.schedule` o el workflow se renombra— no lo nota nadie: simplemente dejan de existir corridas y los PRs siguen en verde.

`nightly-watchdog.yml` corre a las 09:00 UTC y falla si el workflow de CI no tiene ninguna corrida **programada** en las últimas 36 h, o si la última no terminó en verde. La ventana tolera el retraso habitual del cron (24 h entre corridas más 12 h de margen) pero no una noche perdida, que a esa hora ya serían 48 h. Consulta el endpoint del workflow (`/actions/workflows/ci.yml/runs?event=schedule`), no el del repositorio, para que su propia corrida programada no tape el hueco; y no cuenta los `workflow_dispatch`, porque lo que se vigila es que dispare el cron. El segundo motivo se añadió después de que dos nocturnos seguidos (16 y 17 de noviembre de 2026) salieran rojos en el ensayo de adblock sin que nadie lo notara: sin PR al que comentar el resumen, un nocturno rojo solo se ve abriendo Actions. La anotación del check distingue las dos causas —`Sin corridas nocturnas` y `Nocturno rojo`— y en el rojo trae el enlace del run, que es donde están los pasos y el artefacto `e2e-adblock-drills`. Una corrida en curso o en cola cuenta como disparo vivo: el color lo juzga la pasada siguiente.

Si falla, la anotación del check dice el motivo y el resumen repite la ventana y el workflow. Para probarlo a mano: `node scripts/nightly-watchdog.mjs` con `GITHUB_TOKEN` y `GITHUB_REPOSITORY`, o con `--runs-file <json>` para evaluar corridas guardadas sin red.

## Disparar la ejecución

### Desde GitHub

1. Abre **Actions → CI**.
2. Pulsa **Run workflow**.
3. Selecciona la rama.
4. Marca `run_installed_e2e`.
5. Ejecuta el workflow.

Para ensayar el camino «sin red» del E2E de adblock sin cortar la red del runner, marca `adblock_offline`: `scripts/run-adblock-e2e.mjs` apunta el E2E a `TERMINUS_E2E_ADBLOCK_PROBE_URLS=http://127.0.0.1:9/`, el guion sale con código 2 y el paso tiene que quedar **verde** con el `::warning` «E2E de adblock omitido» y el resumen «Omitido (sin red) - ensayo con workflow_dispatch». Es la forma de comprobar en Actions que un fallo de red no se confunde con una regresión.

Para probar la clasificación de los dos ensayos sin esperar al nocturno, marca `adblock_drills`: el job `windows` ejecuta «Ensayo de adblock: motor sin listas» y «Ensayo de adblock: destino inalcanzable» igual que en el cron, publica sus logs en el artefacto `e2e-adblock-drills` y escribe el resultado en el resumen del job. Sirve para comprobar un cambio en esos pasos en el mismo run que lo introduce, en vez de esperar a la corrida programada. Cada ensayo es un paso de una línea: `node scripts/run-adblock-drill.mjs --kind=engine` (o `--kind=offline`) corre `npm run test:e2e:adblock` con el fallo sembrado, copia el log del E2E al nombre del ensayo y aplica el veredicto de `scripts/lib/adblock-drill-verdict.mjs`: código 2 con su motivo deja el paso en verde, y cualquier otro código —el 1 de una regresión incluido— lo pone en rojo, sin que PowerShell lea ni interprete nada. Ese cableado antes vivía en el `run:` del paso y sólo se probaba en un runner de Windows; ahora la matriz —código 1, código 0, código 2 sin motivo y código 2 con motivo— es vitest sobre `scripts/lib/adblock-drill-runner.mjs` con un runner falso, así que corre en local sin `pwsh` y sin lanzar Electron. La configuración de cada ensayo —las variables que siembran el fallo, el nombre de su log y el marcador que espera— vive en `scripts/lib/adblock-drills.mjs`, una entrada por ensayo, y es la misma tabla que lee el veredicto: añadir un ensayo es añadir esa entrada y su `--kind` en el workflow.

### Desde la CLI

```bash
gh workflow run ci.yml --ref <rama> -f run_installed_e2e=true
gh run list --workflow ci.yml --limit 1
gh run watch <run-id>
```

No lances dos ejecuciones simultáneas sobre la misma rama: la política de concurrencia del workflow cancela la anterior.

## Qué hace el workflow

Si el E2E está solicitado, antes de instalar dependencias se ejecuta un preflight que exige una sesión interactiva (`SessionId != 0` y `[Environment]::UserInteractive`). Si falla, el job termina antes de compilar o instalar nada.

El workflow se parte en cuatro jobs para que el primer veredicto llegue en minutos y el build no se gaste en código que no pasa el lint y ni siquiera en un PR sin código: `cambios` consulta los ficheros del PR (`gh api --paginate .../pulls/N/files`) y aplica el patrón de rutas de lo que se empaqueta —`src/`, `electron/`, `scripts/`, `assets/`, `index.html`, `package.json`/`package-lock.json`, `vite.config.`, `vitest.config.`, `tsconfig*.json` y `electron-builder`— para publicar `app_changed`; si la consulta falla o no devuelve ficheros responde `true`, porque un verde sin build es peor que un build de más, y deja siempre el motivo en el resumen del job. `checks` (checkout, Node.js 22, actionlint —binario con versión y SHA-256 fijados—, `npm ci`, `npm run lint`, `npm run test:coverage` con el artefacto `coverage-lcov`, `npm audit` con exclusiones fechadas y la prueba Chromium del sandbox Python) corre en todos los runs. `windows` (gate del E2E, preflight, build, instalador, suites y artefactos) declara `needs: [checks, cambios]` y se omite cuando `app_changed` no es `true`, así que un PR de solo documentación no compila nada; fuera de `pull_request` el detector responde `true` y el build corre como antes. `requerido` no ejecuta nada: espera a los tres, falla si alguno falló —un `windows` omitido se acepta a propósito— y conserva el nombre `Windows - lint, tests, cobertura y E2E opcional`, que es el contexto que exige la protección de `main`, así que el check obligatorio sigue siendo uno solo.

El patrón de rutas que decide «toca la app» vive en `scripts/lib/app-paths.mjs`, no en el YAML: el workflow le pasa los ficheros del PR por stdin y el módulo escribe `app_changed` y su motivo. Sus pruebas comparan las reglas con la lista de este documento, con el README y con el workflow, y fallan si alguna de las tres piezas se separa; si se añade o cambia una ruta, hay que tocar el módulo y los dos documentos, y la prueba lo exige.

Los pasos 1 a 7 son del job `checks`; el resto, de `windows`, que ejecuta en orden:

1. Checkout, Node.js 22 y, si corresponde, el preflight interactivo.
2. `npm ci`.
3. `npx playwright install chromium`.
4. `npm audit --json` sobre `scripts/lib/audit-gate.mjs` (incluye dependencias de desarrollo): estricto a severidad `moderate`, salvo los advisories con exclusión fechada —hoy solo `GHSA-fc5q-39xc-vjpf`, de `picomatch` 4.0.7, que es la última versión publicada—. Si la exclusión vence, el paso vuelve a fallar aunque el advisory no haya cambiado.
5. `npm run lint`.
6. `npm run test:coverage`, que publica el artefacto `coverage-lcov`.
7. `npm run test:e2e:python-sandbox`.
8. `npm run desktop:build`.
9. `npm run test:e2e:adblock`: Playwright lanza `release/win-unpacked/Terminus.exe` contra un fixture local y comprueba el proxy, el bloqueo de red y los cosméticos de EasyList, el bloqueo de la red privada en las vistas proxificada y REAL, el popup bloqueado y el contenido legítimo visible. Corre en todos los runs, no depende del gate del E2E instalado, y publica en el artefacto `e2e-adblock` su captura `artifacts/adblock-electron.png` y la salida completa del paso en `artifacts/e2e/adblock-electron.log` (UTF-8, la escribe el propio guion), también cuando el paso falla: el log lleva los `NETWORK …` del preflight, el estado del fixture y el marcador final, así que un fallo se diagnostica desde el artefacto sin abrir el log del run. Como depende de internet, el guion comprueba antes de arrancar `example.com` y las listas de EasyList con tres intentos acotados; si no responden sale con **código 2** (`E2E_ADBLOCK_UNREACHABLE`), que `scripts/run-adblock-e2e.mjs` traduce a un `::warning` y a `skipped=true` para que el job siga verde y el resumen diga «Omitido (sin red)»; el significado de cada código está en `scripts/lib/adblock-exit.mjs`, que es también el que leen los ensayos de clasificación. Un fallo del producto sigue saliendo con código 1 y pone el check en rojo. El mismo código 2 cubre una caché del motor ausente, ilegible o con menos filtros de los mínimos: `scripts/lib/adblock-engine-state.mjs` deserializa `adblock-engine.bin` con la misma librería que la app y cuenta los filtros (un motor sano trae ~120.000 de red y ~36.000 cosméticos; el mínimo es 1.000 de cada). Una lista vacía o truncada se queda muy por debajo, así que se clasifica como red en vez de como regresión de cosméticos. El guion arranca con un perfil temporal propio (`--user-data-dir` en un directorio de `os.tmpdir()`, borrado al terminar) y comprueba que `app.getPath('userData')` es ese directorio: así local y CI ejecutan el mismo escenario frío —descarga de listas incluida— sin leer ni escribir la caché del usuario, y la espera del motor es una consulta al `.bin` hasta que tiene filtros (90 s como máximo) en vez de un tiempo fijo; un `.bin` que deserializa pero no llega al mínimo se da por definitivo, porque el producto no vuelve a descargar listas si la caché se puede leer. Con el motor inservible se clasifica como red **cualquier** fallo del guion, no solo la comprobación de cosméticos: sin filtros, la comprobación de red falla antes y también daría un diagnóstico falso. Para reproducir ese caso sin cortar la red, `TERMINUS_E2E_ADBLOCK_SEED_EMPTY_ENGINE=1` siembra un motor vacío válido en el perfil temporal y el guion sale con código 2, el motivo del motor y la primera comprobación que falló. En el nocturno esos modos de fallo se vigilan solos: dos pasos ejecutan el guion con `TERMINUS_E2E_ADBLOCK_SEED_EMPTY_ENGINE=1` y con `TERMINUS_E2E_ADBLOCK_PROBE_URLS=http://127.0.0.1:9/`, exigen **código 2** y que el log lleve el motivo («motor sin listas» o `E2E_ADBLOCK_UNREACHABLE`), y dejan sus logs en el artefacto `e2e-adblock-drills`. Si una clasificación se rompe, el nocturno se pone rojo sin que nadie tenga que probarla a mano.
10. Publica el instalador NSIS como artefacto.
11. Instala el instalador más reciente con `/S`.
12. Detiene cualquier instancia de Terminus que el instalador haya abierto.
13. Define `TERMINUS_INSTALLED_EXE` apuntando a `%LOCALAPPDATA%\Programs\Terminus\Terminus.exe`.
14. Ejecuta `node scripts/e2e-run.mjs`: recorre `scripts/e2e-suites.mjs`, lanza cada suite con `npm run`, guarda su salida en `artifacts/e2e/<log>` y falla con el primer código distinto de cero. El CI lo llama sin `--only`: cuando el gate pide el E2E corre las cinco suites, así que la lista vive solo en `scripts/e2e-suites.mjs` y no se duplica en el workflow. Medido sobre la app instalada el 20 de noviembre de 2026, `ui` (15 pasos entonces, 16 hoy) y `ui-de` tardan unos 17 s cada una —35,4 s las dos— y `ctrl-f` 14 s, por eso la de alemán no se restringe a cambios de textos o i18n: sus pasos comprueban disposición, chips, pestañas e historial con cadenas alemanas, que se rompen por CSS o por estructura y no solo cuando cambian los textos. `ui-de` es la misma suite con `TERMINUS_E2E_LOCALE=de`. La última, `network`, no usa el instalador: lanza el build de `release/win-unpacked` (`TERMINUS_BUILD_DIR` para apuntar a otro) y después `electron .` sobre el árbol de trabajo, porque su segundo tramo mide lo que pasa en `desktop:dev`, donde el servidor es un proceso hijo. Tarda unos 19 s con el build ya empaquetado (medido en local el 15 de noviembre de 2026) y no necesita internet: el destino 127.0.0.1 lo sirve el propio guion. Comprueba los dos endpoints que aplican la política, `/api/view` y `/api/dns`, con el interruptor en cada posición. Con `TERMINUS_E2E_NETWORK_SKIP_DEV=1` corre solo el tramo empaquetado, 8 de los 16 pasos, para aislar un runner donde el arranque en desarrollo es inestable: el total esperado lo ajusta `expectedSteps()` en `scripts/e2e-suites.mjs` y el log escribe `OMITIDO desktop:dev`, así que el recuento cuadra y la omisión queda visible.
15. Compara el recuento: cada log tiene que cerrar con `STEPS: n/m` igual al total que declara su entrada de `scripts/e2e-suites.mjs`, la misma lista que leen los guiones, así que el esperado no se puede desincronizar. El resumen del paso queda `ctrl-f 7/7 · ui 16/16 · ui-de 16/16 · browser 6/6 · network 16/16`.
16. Publica los logs del E2E y un resumen del job, que incluye el estado del E2E de adblock (`OK`, `FAIL` u `Omitido (sin red)`) con el enlace a su captura.

El E2E se ejecuta cuando se cumple una de estas condiciones:

- un PR del propio repositorio que toque lo que se empaqueta, es decir lo que marca el patrón de rutas que evalúa el job `cambios` (corre las cinco suites, igual que las demás condiciones); si el PR no lo toca, `windows` ni siquiera arranca, así que no hay E2E ni instalador;
- el nocturno de `main` (`cron` a las 03:30 UTC), que corre las cinco suites;
- `workflow_dispatch` con `run_installed_e2e = true`;
- la variable `TERMINUS_RUN_INSTALLED_E2E = true`, que es la que activa el E2E en cada push a `main` (salvo en PRs desde forks); hoy vale `true` y se cambia en Settings → Secrets and variables → Actions → Variables.

En push no se filtra por ficheros cambiados (comparar contra `github.event.before`): el E2E añade unos 75 s al job (18 s de instalación y unos 57 s de suites, 19 de ellos de `network` con el build ya empaquetado) y es la única corrida que prueba exactamente el commit publicado, incluido el merge de un PR de solo documentación, que en el PR se saltó el build entero. Un filtro ahorraría esos 56 s en esos merges a cambio de un camino de respaldo para cuando `before` no existe (primer push o fuerza), justo donde un fallo silencioso dejaría `main` sin probar.

Un dispatch sobre una rama ya no cancela la corrida del PR: solo un push nuevo cancela la anterior de la misma referencia. Dentro de `windows`, que solo existe cuando hay algo que empaquetar, el resto de los casos omite el E2E pero genera igual el build y el instalador.

## Evidencias esperadas

Al terminar, el resumen del workflow debe indicar:

```text
E2E: PASS (código 0)
Runner del E2E: GitHub Actions 1000002614 (alojado por GitHub)
```

La línea del runner deja claro dónde corrió el E2E: el preflight solo comprueba que hay escritorio, no el tipo de runner.

El log debe contener líneas equivalentes a:

```text
[e2e-installed-ctrl-f] PASS 1/7: modo NATIVO: la página vive en el <webview> (https://example.com/) sin iframe proxied. (1,4 s)
[e2e-installed-ctrl-f] PASS 2/7: Ctrl+F busca dentro del <webview> con findInPage: «domain» da 2 coincidencias (1/2) y siguiente/anterior las recorren (2/2 → 1/2), sin pedir cambio de modo. (0,2 s)
[e2e-installed-ctrl-f] PASS 3/7: Ctrl+F abrió el buscador en la app instalada. (2,9 s)
[e2e-installed-ctrl-f] PASS 4/7: búsqueda en OSCURO (Coincidencia encontrada). (1,7 s)
[e2e-installed-ctrl-f] PASS 5/7: búsqueda en TEXTO (Coincidencia encontrada). (1,5 s)
[e2e-installed-ctrl-f] PASS 6/7: siguiente y anterior buscan otra coincidencia (1 y 1 búsquedas, Coincidencia encontrada). (1,4 s)
[e2e-installed-ctrl-f] PASS 7/7: Escape cerró el buscador y el conmutador volvió a su sitio. (0,0 s)
[e2e-installed-ctrl-f] STEPS: 7/7
```

Artefactos relevantes:

- `coverage-lcov`.
- `terminus-installer-<versión>-run-<número>-windows`.
- `e2e-installed-logs`.

## Ejecución manual equivalente

En una máquina Windows con escritorio interactivo, desde la raíz del repositorio:

```powershell
npm ci
npm run desktop:build

$installer = Get-ChildItem -LiteralPath release -Filter 'Terminus Setup *.exe' |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if (-not $installer) { throw 'No se generó el instalador NSIS.' }

Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait
Get-Process -Name Terminus -ErrorAction SilentlyContinue |
  Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2

npm run test:e2e:installed
```

Si el ejecutable está en otra ruta:

```powershell
$env:TERMINUS_INSTALLED_EXE = 'C:\ruta\Terminus.exe'
npm run test:e2e:installed
```

En Git Bash:

```bash
TERMINUS_INSTALLED_EXE="C:\ruta\Terminus.exe" npm run test:e2e:installed
```

`npm run test:e2e:installed:ui` comparte requisitos y aislamiento, y añade las comprobaciones de interfaz: cabecera única, cambio de tema persistido tras recargar y búsqueda del inicio en un paso. La búsqueda del inicio se ancla en `[data-e2e="start-search-input"]` dentro de `form[role="search"]`, sin depender de la posición del campo ni del idioma; tras enviar, la comprobación pasa a la página de resultados, que tiene su propio formulario. De vuelta al inicio con `home`, la consulta enviada se comprueba como chip reciente anclado en `[data-e2e="recent-search"]` y se exige que el campo tenga el foco: es la forma de verificar en la app empaquetada que el inicio recuerda la búsqueda y que la dibuja como chip. Después se repite `home` sin cambiar de pantalla y se exige otra vez el foco, para cubrir que el comando reenfoca el campo aunque el inicio ya estuviera abierto. El paso 6 comprueba que la pestaña de fondo sigue viva: con dos superficies abiertas exige que la inactiva conserve su nodo y se oculte con `visibility`, sin desmontarse. El paso 8 pulsa chips del inicio: una **fija** (la primera del grupo que no lleva `data-e2e`, así que vale en cualquier idioma porque se lee su propio texto) y una **reciente** (`[data-e2e="recent-search"]` con la primera consulta), y exige en cada caso la página de resultados de esa consulta, comprobada por el campo de la página y la dirección. Al volver con `home`, la consulta de la chip fija no puede aparecer duplicada como reciente: es la regla de `mergeStartChips`, y la chip fija sigue visible. El paso 9 repite el foco del campo con el sinónimo `inicio` desde la página de resultados, para cubrir la rama que comparte con `home` en el procesador de comandos. El paso 7 reduce la ventana con `Emulation.setDeviceMetricsOverride` a 432 px y exige que el cartel ASCII siga entero (no desborda su caja, cabe en el ancho, la fuente baja de 10 px y la página no gana scroll horizontal) y que las nuevas recientes se recorten a la más nueva: la etiqueta del grupo queda oculta, solo esa chip conserva rectángulos de cliente y las sugerencias fijas siguen visibles. Los pasos 10 a 12 cubren las pestañas: `tab new web` abre una segunda (se compara el `id`, que no se repita el de la primera, y que la primera conserve su URL e historial mientras la nueva navega a su propia búsqueda), volver a la primera con su tira de pestañas exige que siga intacta y que `back`/`forward` recorran solo su historial (la segunda no cambia ni una entrada), y una recarga del renderer con `Page.reload` exige que las dos pestañas vuelvan con su `id`, URL, historial e índice, y que la primera siga activa. Se comparan los datos guardados en `termbrowser.tabs` y los atributos del DOM (`aria-selected`), nunca el texto de las etiquetas, así que el paso vale igual en la suite alemana. El paso 13 lanza una búsqueda y cambia de pestaña con la petición en vuelo: exige que la pestaña que quedó activa siga mostrando su propia consulta y que la que lanzó la búsqueda resuelva la suya sin quedarse cargando, así que una regresión que aplique la respuesta a la pestaña equivocada falla aquí. La espera entre el cambio de pestaña y la comprobación no es un retardo fijo: se espera a que la petición de la búsqueda aparezca terminada en `performance.getEntriesByType('resource')` del renderer, que es cuando el payload ya viajó a su pestaña. El paso 14 sirve un fixture con `Content-Disposition`, pulsa el enlace dentro del `<webview>` y exige el archivo en disco y su fila completada en `[data-e2e="downloads"]`. El paso 15 sirve un fixture con `<a target="_blank">` y pulsa el enlace con `sendInputEvent` del invitado: un `click()` por `executeJavaScript` no lleva gesto de usuario y Chromium lo descarta como ventana emergente, así que la pestaña no llega a abrirse. Después exige tres pestañas con la nueva activa según `termbrowser.tabs` y `aria-selected`, la barra de direcciones en el destino y la pestaña de origen intacta (mismo `id`, su URL y su historial sin el destino). Ese paso depende de que el `<webview>` lleve `allowpopups`: sin el atributo Electron descarta el `target=_blank` dentro del invitado y el proceso principal no llega a decidir. El paso 16 comprueba que una pestaña de fondo sigue viva de verdad: sirve un fixture con un contador que avanza por `setInterval`, lo abre en la pestaña 1, cambia a la 2, espera y al volver exige que el contador haya avanzado y que el documento sea el mismo (`window.__createdAt`), así que falla si la página se destruye o se recarga al cambiar de pestaña. Los tres guiones numeran sus pasos (Ctrl+F `PASS 1/7` … `7/7`; UI `PASS 1/16` … `16/16`; `browser` `PASS 1/6` … `6/6`) y cierran con `STEPS: n/m`; `scripts/e2e-run.mjs` exige ese mismo recuento en cada log y falla si falta la línea o no coincide, de modo que un paso perdido no pasa por verde. El resumen muestra un recuento por suite (`ctrl-f 7/7 · ui 16/16 · ui-de 16/16 · browser 6/6 · network 16/16`). Cada `PASS` anota entre paréntesis lo que tardó, para ver un paso que empieza a rozar su espera. El guion de Ctrl+F cubre además los botones del buscador: con la palabra `cross-origin` (varias veces en el fixture) comprueba que «siguiente» y «anterior» vuelven a buscar y siguen encontrando, y cierra con `Escape`, exigiendo que el diálogo desaparezca y el conmutador quede en `aria-expanded="false"`. Como el iframe va con `sandbox` y su documento no se puede leer desde la app, la navegación se comprueba por el aviso `termbrowser-find-result` que el documento proxied devuelve, no por la selección interna. El recuento también aparece en el resumen, en «Pasos del E2E». Los tres guiones instalados comparten `scripts/lib/installed-app.mjs`: arranque del ejecutable con perfil temporal, cliente CDP, esperas y limpieza. El script crea su propio servidor de fixture, perfil temporal y puerto CDP, y limpia todo al terminar. No requiere que la app esté abierta; de hecho, conviene cerrar instancias previas. Debe ejecutarse en la misma sesión interactiva y sobre el build recién instalado: el script comprueba que `app.asar` contiene el marcador del atajo global y, cuando existe `release/win-unpacked`, que el `app.asar` instalado es idéntico al del build local; si no coincide, falla al principio diciendo que hay que reinstalar. Cuando un paso falla, el guion guarda una captura en `artifacts/e2e/failure-<guion>-<fecha>.png`, que viaja en el artefacto `e2e-installed-logs`.

`npm run test:e2e:installed:browser` corre la suite `browser`, la de permisos por origen y aislamiento de extensiones, contra un fixture local con un botón que llama a `Notification.requestPermission()`. El paso 1 arranca con `TERMINUS_E2E_PERMISSION_ANSWER=deny` y exige «denied»; el gancho guarda la respuesta en `permissions.json` igual que el diálogo nativo. El paso 2 relanza la app con el mismo perfil y **sin** gancho, recarga la página y exige que `Notification.permission` ya sea «denied» y que la petición vuelva a resolver «denied» sin cuadro nativo: si preguntara, la promesa se quedaría colgada porque CDP no puede pulsar el diálogo. El paso 3 arranca con `allow` sobre esa decisión guardada y exige «granted». El paso 6 da de alta una extensión MV3 con un content script en `<all_urls>` por el mismo IPC que usa el panel (`TERMINUS_E2E_EXTENSION_DIR` evita el diálogo nativo); exige la marca dentro del invitado y, después de recargar la UI, que el documento de Terminus no la tenga: la app vive en `session.defaultSession`, donde las extensiones no se cargan. El clic se manda con `sendInputEvent` dentro del invitado, como en el paso 15 de `ui`, y la navegación va por la barra de direcciones del panel activo. Tarda unos 10 s (medido el 20 de noviembre de 2026) y no necesita internet.

**Paso 4: geolocalización con allow**

El paso 4 aplica `Emulation.setGeolocationOverride` con coordenadas reales sobre el target del invitado (`<webview>`), no sobre la página de la app. Coordenadas configurables por variables de entorno `TERMINUS_E2E_GEO_LAT`, `TERMINUS_E2E_GEO_LON` y `TERMINUS_E2E_GEO_ACC` (con fallback a `41.3851`, `2.1734` y `100` respectivamente). Antes de pedir la posición, el script conecta al target CDP del invitado, lista `/json/list`, prioriza `type === 'webview'` y fija la override en esa sesión. El resultado confirma tanto el permiso concedido (`assert.ok(geo.state, 'granted')`) como la posición real (`assert.ok(geo.position, ...)`), entregando `41.3851,2.1734` cuando se usan los valores por defecto o los establecidos en el entorno. Este override se mantiene vivo durante todo el paso (se cierra en `finally`) para que Chromium no lo revierta a mitad de ejecución.

## Anclas del E2E de Ctrl+F

`scripts/e2e-installed-ctrl-f.mjs` no busca texto en español ni `aria-label` traducidos: se ancla en atributos del DOM y en el orden del JSX. Esta es la lista de lo que asume, para que quien toque `WebBrowserSurface.tsx` (o la barra de direcciones) sepa qué puede romper.

### Anclas por atributo

| Ancla | Selector o regla | Qué asume | Si cambia… |
| --- | --- | --- | --- |
| Barra de direcciones | `input[aria-controls="terminus-address-suggestions"]` | Que el id de la lista de sugerencias no cambia y que ese `input` es único. | Renombrar el id rompe el guion en el primer paso. |
| Conmutador del buscador | `button[aria-keyshortcuts="Control+F"]` | Que sigue siendo un `<button>` con esa cadena exacta y que `aria-expanded` refleja el estado abierto (`"true"` tras abrir). | Cambiar el atajo mostrado o el elemento rompe la apertura y la comprobación de expansión. |
| Conmutadores de vista | `button[data-e2e="view-mode-real|dark|text"]` | Que cada vista conserva su `data-e2e`. Sin ellos (build 0.3.0 instalado) se cae a los `button[aria-pressed]` fuera de diálogos, que deben ser exactamente **3** y en el orden de `PAGE_MODES`. | Quitar un `data-e2e` devuelve la prueba al camino posicional; un `aria-pressed` nuevo fuera de diálogos rompe solo el respaldo. |
| Buscador | `[data-e2e="find-bar"]` | Que el diálogo conserva ese atributo. Sin él se usa el respaldo: el **único** `[role="dialog"]` con una región `aria-live`. | Quitar el atributo devuelve la prueba al respaldo; si otro modal añade un `aria-live`, el respaldo puede coger el diálogo equivocado. |
| Campo de consulta | `[data-e2e="find-input"]` | Que el buscador sigue siendo un `<input>` controlado por React. Sin el atributo se toma el primer `input` del diálogo. | El guion escribe con el setter nativo de `HTMLInputElement` y un evento `input`; un `<textarea>` o un campo con máscara rompen la escritura. |
| Botones del buscador | `[data-e2e="find-prev"]`, `[data-e2e="find-next"]` y `[data-e2e="find-close"]` | Que cada control conserva su `data-e2e`. Sin ellos se pulsa por posición (0 anterior, 1 siguiente, 2 cerrar). | Añadir o mover botones solo afecta al respaldo posicional. |
| Estado de la búsqueda | texto de `[data-e2e="find-status"]` (o del `[aria-live="polite"]` del diálogo) | Que el texto puede estar traducido: nunca se compara con un literal. | Solo hay que mantener que el estado cambie al cambiar la consulta y se estabilice. |
| Buscador bloqueado por el modo | `[data-find-blocked="mode"]` en `[data-e2e="find-status"]` | Que la app marca el estado cuando el modo activo no deja buscar dentro de la página. Hoy solo lo pone la vista REAL directa: en NATIVO la búsqueda entra en el invitado con `findInPage`, así que el paso 2 exige justamente que el atributo **no** esté. | Sin el atributo se pierde el ancla del aviso en REAL directo; si aparece en NATIVO, el paso 2 falla. |
| Recuento de la búsqueda nativa | `[data-find-count="actual/total"]` en `[data-e2e="find-status"]` | Que la app pinta el resultado que devuelve `found-in-page` del invitado. El paso 2 lo exige con dos enteros, comprueba que el total es mayor que uno y que «siguiente» y «anterior» cambian el actual. | Sin el atributo falla el paso 2: no hay forma de leer el recuento sin entrar en el invitado. |
| Chip reciente del inicio | `[data-e2e="recent-search"]` | Que las chips de búsquedas recordadas llevan ese atributo, que la más nueva va la primera y que la chip está visible (tiene rectángulos de cliente). | Sin el atributo falla el paso 5: no hay respaldo por posición que distinga una reciente de una sugerencia fija. |
| Grupo de chips del inicio | `[data-e2e="start-chips"]` y `[data-e2e="start-chips-label"]` | Que las chips cuelgan de ese contenedor y que la etiqueta del grupo («Prueba con») es hija suya. Los pasos 7 y 8 usan ese contenedor: el 7 comprueba que la etiqueta no tiene rectángulos a 432 px y el 8 cuenta ahí recientes y fijas. | Sin el contenedor no se pueden separar recientes de fijas; sin la etiqueta no se puede comprobar su recorte. |
| Iframe proxificado | primer `iframe` del documento y el parámetro `mode` de su `src` | Que el `src` proxificado lleva `?mode=real\|dark\|text` y que no hay otro `iframe` antes en el DOM. | Sin el parámetro `mode` fallan las esperas de `OSCURO` y `TEXTO`. |

### Supuestos posicionales

Solo aplican al **respaldo**, es decir, a un build instalado anterior a los `data-e2e` (la 0.3.0 actual). En el build nuevo la prueba usa los atributos y el orden del JSX deja de importar:

1. **Orden de los conmutadores de vista.** El respaldo usa `MODE_INDEX = { real: 0, dark: 1, text: 2 }` sobre el array de `button[aria-pressed]` fuera de diálogos y exige que sean 3.
2. **Orden de los botones del buscador.** El respaldo pulsa por posición dentro del diálogo: **0 = anterior, 1 = siguiente, 2 = cerrar**.
3. **Un solo `input` en el diálogo.** El respaldo toma el primer `input`; cualquier `input` adicional anterior en el JSX desvía la escritura.
4. **Un solo diálogo con `aria-live`.** El respaldo localiza el buscador por `[role="dialog"]` más `[aria-live="polite"]`.
5. **El conmutador cambia la vista.** Tras el clic, el guion exige el `mode` esperado en el `src` del iframe y el texto proxificado; el estado `aria-pressed` lo cubre `npm test`, no este guion.
6. **Texto del fixture.** Las vistas se validan con `Fixture cross-origin` en el HTML proxificado y con las consultas `Fixture` y `buscador`, que viven en el fixture del propio guion, no en la app.
7. **El iframe proxificado va con `sandbox`.** Su documento no es accesible desde la app (`contentDocument` es `null`), así que la navegación entre coincidencias se comprueba con el mensaje `termbrowser-find-result` que el documento proxied envía a la app, no leyendo su selección.
8. **`Ctrl+F` funciona con el foco dentro del iframe cross-origin.** El paso nativo se envía a propósito con el foco en el iframe REAL. Si el atajo dejara de responder en ese escenario (por ejemplo, al mover el listener de teclado o al aislar el iframe), la prueba falla antes de buscar nada.
9. **Loopback accesible desde el proxy.** El fixture escucha en `127.0.0.1` y la app arranca con `TERMINUS_BLOCK_PRIVATE=0` y `TERMINUS_NETWORK_POLICY=local`; no depende de la configuración del usuario, pero sí de que el proxy alcance loopback.

## Diagnóstico

| Síntoma | Causa probable | Acción |
| --- | --- | --- |
| `No se encontró la app instalada` | Falta el NSIS o cambió la ruta. | Instala el build actual o define `TERMINUS_INSTALLED_EXE`. |
| `La app instalada no contiene el atajo global` | Instalación antigua o build incorrecto. | Vuelve a ejecutar `npm run desktop:build` e instala ese instalador. |
| `Ctrl+F por CDP: …` en el log | Otra ventana conserva el primer plano (o el foco de teclado no siguió a la activación) y la tecla nativa no entró. **No es un fallo**: el guion repite el atajo por CDP, que recorre el mismo `before-input-event` de Chromium y el mismo IPC de la app. El log lo deja escrito y continúa con la ruta `CDP`. | Nada. Si quieres que la corrida use la tecla nativa, deja Terminus en primer plano; el resto de comprobaciones es idéntico. |
| `Ctrl+F no abrió el buscador ni con la tecla nativa ni por CDP` | El atajo no responde en absoluto: renderer sin cargar o build que no registra `before-input-event`. | Revisa el log de la app que imprime el guion, comprueba que el `app.asar` instalado es el actual y reinstala. |
| `El buscador perdió el texto «X»: ahora tiene «X »` | Una tecla llegó al campo entre la escritura y la comprobación. La traza y la línea `Teclas no enviadas por la prueba` dicen si la envió la prueba y con qué código físico; si `sentByTest` es `false`, el campo recibió una pulsación real del sistema. | Nada que arreglar en la app mientras el diagnóstico lo atribuya a entrada externa. Si quieres una corrida limpia, no toques el teclado ni otras ventanas mientras dura la suite y deja Terminus en primer plano. |
| `CDP no respondió` | La app terminó, el puerto está bloqueado o Electron no arrancó. | Revisa la cola del log de la app que imprime el script; comprueba antivirus/firewall y que el ejecutable sea el instalado. |

### Cómo se lee la traza del buscador

Cada corrida de Ctrl+F cierra con una línea `Teclas no enviadas por la prueba (<dónde>): [...]`, y también se imprime en el fallo con `<dónde>` = `al perder el texto`. La lista está vacía en una corrida limpia: contiene solo los `keydown` que no envió la suite.

Para distinguirlos, la suite abre una marca (`window.__e2eSyntheticUntil`) justo antes de cada tecla que envía —`Ctrl+F` nativo, `Ctrl+F` por CDP, `Enter` de la barra y `Escape`— y la cierra en cuanto la tecla se procesó. Un `keydown` que llega fuera de esa ventana es ajeno a la prueba y se registra:

| Campo | Para qué sirve |
| --- | --- |
| `sentByTest` | `false` = la tecla no salió de la suite: entró por el sistema (teclado físico, `SendKeys` de otro proceso, gestor de entrada). |
| `key`, `code`, `keyCode` | Qué tecla. Un espacio ajeno aparece como `key: " "`, `code: "Space"`, `keyCode: 32`. |
| `trusted` | `true` también en las teclas que inyecta CDP, por eso no basta como discriminante: el que decide es `sentByTest`. |
| `hasFocus`, `visibility` | Foco del documento y visibilidad en el instante del evento: separan una tecla que entró con la app activa de otra que llegó con la ventana oculta. |
| `value`, `selStart`, `selEnd`, `focused` | Estado del campo en ese instante; junto al `tick` de 40 ms muestra si el carácter entró antes o después de la comprobación. |

Con `sentByTest` en `false`, `hasFocus` en `true` y `visibility` en `visible`, la pulsación llegó con la app activa y la originó algo fuera de la prueba: el teclado físico, otro proceso que inyecta teclas o un gestor de entrada. Con la ventana oculta no pudo entrar por el teclado ni por `SendKeys`, así que el registro apunta a algo que publica eventos en el renderer.

La suite `ui` aplica la misma detección a las tres cajas donde se escribe: el campo del inicio (`[data-e2e="start-search-input"]`), la barra de direcciones y el campo de la página de resultados. La marca cubre el `Enter` que envía la suite —las consultas y los comandos se escriben con `Input.insertText`, que no genera `keydown`, así que no dan falsos positivos— y lo que llega fuera de ella queda en la lista con `where` (`inicio`, `barra`, `resultados` o `documento`), `key`, `code`, `keyCode`, `visibility`, `hasFocus` y el valor de esa caja en ese instante. La línea sale una sola vez, al cerrar la corrida —también en verde y también cuando falla—; el `FAIL` de arriba dice en qué paso fue. Como solo guarda las teclas ajenas, cualquier lista que no sea `[]` es entrada de fuera de la prueba. El registro se instala al arrancar y se reinstala tras cada `Page.reload` —el renderer nuevo borra el estado—, y lo leído se guarda antes de la recarga del paso 12, así que la línea cubre la corrida entera. Cada entrada lleva `sentByTest: false`, igual que las de Ctrl+F. La marca y el formato de la línea viven en `scripts/lib/e2e-stray-keys.mjs`, que comparten las dos suites.
| `El iframe REAL no recibió el foco` | Ventana oculta, modal abierto o escritorio no interactivo. | Mantén la sesión visible, cierra diálogos y vuelve a lanzar la prueba. |
| `No se encontró «Fixture»` en OSCURO/TEXTO | El proxy no pudo acceder al fixture loopback. | Comprueba que el firewall permita loopback; el E2E ya define `TERMINUS_BLOCK_PRIVATE=0` y `TERMINUS_NETWORK_POLICY=local` para la instancia de prueba. |
| El instalador termina con código distinto de 0 | Instalación por usuario bloqueada o disco lleno. | Ejecuta el instalador en la misma cuenta del runner y revisa espacio/permisos. |
| `npm ci` falla en el runner | Node incorrecto o lockfile desactualizado. | Usa Node 22+ y no ejecutes `npm ci --force`; regenera el lockfile solo si el cambio de dependencias es intencional. |

### Cómo se lee la traza del Enter de la barra

`installEnterTrace` escucha en captura el `keydown` de la barra de direcciones y, cuando llega un `Enter`, guarda el estado en `window.__e2eEnterTrace` (los tres últimos); se reinstala antes de cada comando porque el `Page.reload` del paso 3 borra el renderer. Si la espera del paso 9 falla, el log imprime `Enter tras «inicio»: [...]` con el último estado, que es lo que clasifica el fallo sin adivinar.

| Campo | Para qué sirve |
| --- | --- |
| `value` | Lo que la barra tenía escrito al pulsar Enter. |
| `options`, `selected`, `selectedIndex` | Cuántas sugerencias había, cuál llevaba `aria-selected="true"` y su índice. Con `selectedIndex` en `-1` no había ninguna resaltada y Enter ejecutó el comando escrito. |
| `optionHovered`, `pointerOverList` | Sobre qué opción estaba el puntero y si estaba sobre la lista, leído con `:hover`. Es el estado real del puntero y no depende de que llegue un `mousemove`: con el cursor quieto ese evento no existe, que es justo el caso a diagnosticar. Antes se calculaba con la última posición del puntero y `elementFromPoint`, y en ese caso salía `false` aunque hubiera una sugerencia resaltada. |
| `isTrusted` | `true` también para las teclas que envía CDP: no distingue quién pulsó. |

**Mecanismo del fallo del paso 9.** `submit` de `WebBrowserSurface` ejecuta la sugerencia resaltada (`suggestionIndex >= 0`) antes que el comando escrito, y el índice lo fijaba `onMouseEnter`. Cuando la lista se dibuja debajo de un cursor inmóvil, el navegador dispara `mouseenter` sin que nadie mueva el ratón: la opción quedaba elegida y el `Enter` del paso 9 abría `terminus://search?q=inicio` en vez de volver al inicio. Su firma en la traza es `selectedIndex: 0` con `optionHovered` apuntando a `Buscar «inicio»`; si no hay sugerencia resaltada, el `Enter` ejecutó el comando y el paso no puede fallar por esto.

Se reprodujo a voluntad dejando el puntero sobre la opción antes del `Enter` (7 de 12 pasos, con `selectedIndex: 0` y `pointerOverList: true`), y se arregló en `src/components/WebBrowserSurface.tsx` resaltando solo con `onMouseMove` —un puntero que se mueve de verdad— y quitando la elección con `onMouseLeave` cuando el puntero sale de esa opción, con dos pruebas de regresión en `WebBrowserSurface.test.tsx`: la que aparece bajo un cursor quieto no se elige, y la que recibe un movimiento sí (y deja de estarlo al salir). Medido después del arreglo: `ui 12/12` y `ui-de 12/12` sobre el instalador recompilado, y con la lista dibujada bajo un puntero que no se mueve ninguna opción queda resaltada y `Enter` ejecuta el comando.

### Banco de inyección real para el flake de «un carácter»

`scripts/e2e-ctrl-f-inject.mjs` corre una suite de la app instalada como hijo (`--suite`; por defecto, la de Ctrl+F) y manda pulsaciones de verdad con `SendInput` desde otro proceso —no pasa por CDP ni por la marca de la prueba—, pasado un retardo desde el arranque (`--delays`) o al ver una línea de la suite (`--on`). Sirve para comprobar que la suite clasifica como ajena una tecla que no envió y para reproducir el fallo del paso 2 sin esperar a que ocurra.

```
node scripts/e2e-ctrl-f-inject.mjs                          # 3 500 ms, una corrida
node scripts/e2e-ctrl-f-inject.mjs --delays 3000,3500 --runs 3
node scripts/e2e-ctrl-f-inject.mjs --vk 84                  # la letra «t» (KeyT)
node scripts/e2e-ctrl-f-inject.mjs --suite scripts/e2e-installed-ui.mjs --on 'PASS 8/12' --vk 84
```

`--delays` acepta varios separados por coma y `--runs` repite cada uno; cada corrida deja su log en `artifacts/injection/` y el resumen trae el código de salida, el `STEPS`, el `FAIL` y la línea de teclas ajenas. `--on` y `--delays` se excluyen: o dispara el reloj o dispara una línea de la suite, y si el marcador no aparece la corrida lo dice en el resumen en vez de quedarse sin envío en silencio. El envío vive en `scripts/lib/win-send-input.ps1` (`SendInput` por P/Invoke) y manda las teclas de `--vk` en orden: `32` = espacio por defecto, `84` = `KeyT` (la variante del `…115396t`), `9` = Tab. No reenfoca nada: si `Terminus` no está en primer plano se niega a enviar, sale con código 1 y dice qué ventana tenía el foco; en el caso normal informa `sent`, `inputSize` y `error`.

**El `cbSize` importa.** La unión de `INPUT` tiene que declarar `MOUSEINPUT` además de `KEYBDINPUT`, porque `SendInput` compara el `cbSize` con el tamaño de la unión (40 bytes en x64). Declarando solo `KEYBDINPUT` mide 32 y la llamada devuelve 0 con `GetLastWin32Error` 87 (`ERROR_INVALID_PARAMETER`), sin más pista; por eso el script informa `inputSize` y `error` junto a `sent`.

Retardos medidos sobre la app instalada, un espacio real contado desde el arranque de la suite:

| retardo | corridas | fallos del paso 2 | registradas como ajenas |
| --- | --- | --- | --- |
| 2 500 ms | 1 | 0 | 0 |
| 3 000 ms | 1 | 0 | 0 |
| 3 500 ms | 6 | 6 | 6 |
| 4 000 ms | 1 | 1 | 1 |
| 4 500 ms | 1 | 1 | 1 |

Hasta 3 s la tecla llega antes de que el campo del buscador tenga el foco (`PASS 1/5` tarda 3,0 s). Desde 3,5 s el campo amanece con el espacio y el `FAIL` es el histórico (`El buscador perdió el texto «Fixture»: ahora tiene «Fixture »`), con la pulsación en `Teclas no enviadas por la prueba (al perder el texto)` como `{"code":"Space","keyCode":32,"sentByTest":false,"where":"campo"}`. Sin inyección, la misma app cerró `5/5` con lista `[]` en 2 de 2 corridas.

Con `--vk 84` (`KeyT`) el paso 2 falla igual, en 3 de 3 corridas: «Fixture» → «Fixturet», con `{"key":"t","code":"KeyT","keyCode":84,"sentByTest":false,"where":"campo"}` en la línea de teclas ajenas.

### Detección de teclas ajenas en las tres cajas

La detección de entrada del sistema de la suite `ui` (`where` de cada tecla ajena) se validó con inyección real `SendInput`, no solo con CDP:

- inicio: `--suite scripts/e2e-installed-ui.mjs --on "PASS 8/12" --vk 84 --runs 3` → 3 de 3 registran `inicio`/`KeyT`/84 con `sentByTest: false`, y la suite cierra 12/12 sin `FAIL`.
- barra: `--suite scripts/e2e-installed-ui.mjs --on "PASS 10/12" --vk 84 --runs 3`, en dos tandas → 6 de 6 registran `barra`/`KeyT`/84; la corrida acaba en 11/12 con `FAIL: Timeout esperando el inicio de la primera pestaña ant…`, que es la tecla ensuciando la navegación. Por retardo también sale (`--vk 84 --delays 2000,3000,4000` → 4 de 4), pero el marcador es estable y no depende del arranque de Electron.
- resultados: `--suite scripts/e2e-installed-ui.mjs --vk 9,84 --delays 2800,3100,3300` → 3 de 3, con el Tab previo en `documento` y la letra en `resultados`/`KeyT`/84; el campo conserva la consulta de los resultados. Ningún marcador lo alcanza: ver abajo.

La caja de resultados sigue necesitando el retardo porque ningún marcador la alcanza de forma estable. Ningún paso de la suite enfoca ese campo, así que solo se llega con un Tab desde un documento sin foco —lo que pasa mientras el paso 7 redimensiona— y esa ventana dura unos 500 ms; además el marcador llega tarde porque la salida del hijo va por un pipe y se entrega con retraso cuando Electron está ocupado. Probados `PASS 4/12` con entre dos y cuatro Tabs, `PASS 5/12` solo y con 200/400/600 ms de desplazamiento anclado al marcador, `PASS 6/12`, `PASS 7/12`, `PASS 9/12` y `PASS 11/12`, el mejor resultado fue 2 de 5 (`documento` + `resultados`) y el resto cayó en `barra`, `inicio`, `documento` o lista vacía. Por eso el inicio y la barra se disparan con `--on` y los resultados con retardo.

## Lista de comprobación

- [ ] El runner está en una sesión interactiva (`SessionId != 0`).
- [ ] La sesión está desbloqueada y sin suspensión.
- [ ] El runner tiene la etiqueta `terminus-e2e`.
- [ ] `TERMINUS_CI_RUNNER=terminus-e2e` está definido.
- [ ] `TERMINUS_RUN_INSTALLED_E2E` está sin definir salvo que se quiera ejecutar en cada push.
- [ ] El instalador se genera y se instala con `/S`.
- [ ] El log contiene los cinco `PASS` de Ctrl+F (incluidos navegación y cierre con Escape).
- [ ] Los tres logs cierran con su recuento (`STEPS: 5/5` en Ctrl+F y `STEPS: 8/8` en cada suite de UI); `scripts/e2e-run.mjs` falla si no coincide con el esperado, aunque el guion salga con 0.
- [ ] El log de Ctrl+F trae la línea `Teclas no enviadas por la prueba`; si lista entradas, se adjunta al informe con su `sentByTest`, `code` y foco.
- [ ] El paso anota la duración de cada `PASS` entre paréntesis, útil para ver un paso que empieza a rozar su espera.
- [ ] El artefacto `e2e-installed-logs` está disponible.
