import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TerminalView } from './TerminalView';
import { THEMES } from '../utils/themes';
import type { ComponentProps } from 'react';
import type { TerminalLogEntry } from '../types';
import type { VirtualFile } from '../utils/interpreter';
import {
  appendCommandToHistory,
  HISTORY_STORAGE_KEY,
  HISTORY_SYNC_EVENT,
} from '../utils/commandHistoryStorage';

vi.mock('../utils/soundEffects', () => ({
  soundEffects: new Proxy({}, { get: () => vi.fn() }),
}));

const theme = THEMES['cyberpunk-obsidian'];
const logs: TerminalLogEntry[] = [
  {
    id: 'command-1',
    timestamp: '07-11-2026 10:00:00',
    command: 'help',
    output: '',
    type: 'command',
  },
  {
    id: 'output-1',
    timestamp: '07-11-2026 10:00:01',
    output: 'Visita https://example.com/docs para más información.',
    type: 'stdout',
  },
  {
    id: 'system-1',
    timestamp: '07-11-2026 10:00:02',
    output: 'Sistema listo',
    type: 'system',
  },
];

const files: Record<string, VirtualFile[]> = {
  '/home/user': [
    { name: 'script.py', type: 'file', content: 'print(1)', size: 8 },
    { name: 'notas.txt', type: 'file', content: 'hola', size: 4 },
  ],
};

const renderTerminal = (
  overrides: Partial<ComponentProps<typeof TerminalView>> = {},
) => {
  const onExecuteCommand = vi.fn();
  const onClearLogs = vi.fn();
  const onExportLogs = vi.fn();
  const props: ComponentProps<typeof TerminalView> = {
    theme,
    logs,
    onExecuteCommand,
    onClearLogs,
    onExportLogs,
    currentPath: '/home/user',
    fileSystem: files,
    tabSummary: '2/3',
    latencyMs: 23,
    ...overrides,
  };

  return {
    ...render(<TerminalView {...props} />),
    props,
    onExecuteCommand,
    onClearLogs,
    onExportLogs,
  };
};

beforeEach(() => {
  Object.defineProperty(window.Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TerminalView', () => {
  it('renders logs, navigable URLs and command echoes', () => {
    const { onExecuteCommand } = renderTerminal();

    expect(screen.getByText('CONSOLA & NAVEGADOR WEB')).toBeTruthy();
    expect(screen.getByText('https://example.com/docs')).toBeTruthy();
    expect(screen.getByText('Sistema listo')).toBeTruthy();

    fireEvent.click(screen.getByText('https://example.com/docs'));
    expect(onExecuteCommand).toHaveBeenCalledWith('goto https://example.com/docs');

    fireEvent.click(screen.getByText('help'));
    expect((screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement).value).toBe(
      'help',
    );
  });

  it('submits a command, clears the prompt and recalls the persisted history', () => {
    const { onExecuteCommand } = renderTerminal();
    const input = screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'whoami' } });
    fireEvent.submit(input.closest('form')!);

    expect(onExecuteCommand).toHaveBeenCalledWith('whoami');
    expect(input.value).toBe('');

    fireEvent.keyDown(input, { key: 'ArrowUp' });

    expect(input.value).toBe('whoami');
    expect(screen.getByTitle(/Navegando el historial persistente/)).toBeTruthy();
  });

  it('autocompletes a script from the current virtual directory with Tab', () => {
    renderTerminal();
    const input = screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'script.' } });
    expect(screen.getByRole('button', { name: /script\.py/ })).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Tab' });

    expect(input.value).toBe('python script.py');
  });

  it('routes submissions to the native shell executor in native shell mode', () => {
    const onSelectShellMode = vi.fn();
    const onExecuteShellCommand = vi.fn();
    const { onExecuteCommand } = renderTerminal({
      shellMode: 'bash',
      nativeShellAvailable: true,
      onSelectShellMode,
      onExecuteShellCommand,
    });

    const selector = screen.getByLabelText('Seleccionar intérprete de la terminal');
    fireEvent.change(selector, { target: { value: 'powershell' } });
    expect(onSelectShellMode).toHaveBeenCalledWith('powershell');

    const input = screen.getByPlaceholderText(/Comando para BASH/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'pwd' } });
    fireEvent.submit(input.closest('form')!);

    expect(onExecuteShellCommand).toHaveBeenCalledWith('pwd');
    expect(onExecuteCommand).not.toHaveBeenCalled();
  });

  it('exports logs from the quick actions menu and clears them from the header', () => {
    const { onExportLogs, onClearLogs } = renderTerminal();

    fireEvent.click(screen.getByRole('button', { name: /ACCIONES/ }));
    fireEvent.click(screen.getByRole('button', { name: /Exportar Logs \(TXT\)/ }));

    expect(onExportLogs).toHaveBeenCalledWith('txt');

    fireEvent.click(screen.getByTitle('Limpiar terminal (Comando: clear)'));
    expect(onClearLogs).toHaveBeenCalledTimes(1);
  });

  it('runs every quick action and closes the menu when clicking outside', () => {
    const onMountWorkspace = vi.fn();
    const onOpenFileExplorer = vi.fn();
    const onOpenMonitor = vi.fn();
    const onOpenSecurity = vi.fn();
    const { onExecuteCommand, onExportLogs } = renderTerminal({
      onMountWorkspace,
      onOpenFileExplorer,
      onOpenMonitor,
      onOpenSecurity,
    });
    const openQuick = () => fireEvent.click(screen.getByRole('button', { name: /ACCIONES/ }));
    const clickQuick = (label: RegExp) => {
      openQuick();
      fireEvent.click(screen.getByRole('button', { name: label }));
    };

    openQuick();
    expect(screen.getByRole('button', { name: /Listar Archivos \(ls\)/ })).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('button', { name: /Listar Archivos \(ls\)/ })).toBeNull();

    clickQuick(/Listar Archivos \(ls\)/);
    expect(onExecuteCommand).toHaveBeenLastCalledWith('ls');

    clickQuick(/Workspace Local/);
    expect(onMountWorkspace).toHaveBeenCalledTimes(1);

    clickQuick(/Web: Hacker News/);
    expect(onExecuteCommand).toHaveBeenLastCalledWith('goto https://news.ycombinator.com');

    clickQuick(/Ejecutar Python/);
    expect(onExecuteCommand).toHaveBeenLastCalledWith(expect.stringContaining('python -c'));

    clickQuick(/Norton Commander/);
    expect(onOpenFileExplorer).toHaveBeenCalledTimes(1);

    clickQuick(/Monitor del Sistema/);
    expect(onOpenMonitor).toHaveBeenCalledTimes(1);

    clickQuick(/Bóveda & MFA/);
    expect(onOpenSecurity).toHaveBeenCalledTimes(1);

    clickQuick(/Dictar por Voz/);
    expect(screen.getByText(/\[VOZ\]:/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '[CERRAR]' }));
    expect(screen.queryByText(/\[VOZ\]:/)).toBeNull();

    clickQuick(/Exportar Logs \(JSON\)/);
    expect(onExportLogs).toHaveBeenLastCalledWith('json');

    clickQuick(/Exportar Logs \(TXT\)/);
    expect(onExportLogs).toHaveBeenLastCalledWith('txt');

    clickQuick(/Probar Notificación/);
    expect(onExecuteCommand).toHaveBeenLastCalledWith('notify test script');
  });

  it('falls back to commands when workspace and mount callbacks are absent', () => {
    const { onExecuteCommand } = renderTerminal();

    fireEvent.click(screen.getByRole('button', { name: /ACCIONES/ }));
    fireEvent.click(screen.getByRole('button', { name: /Workspace Local/ }));
    expect(onExecuteCommand).toHaveBeenLastCalledWith('fs workspace');

    fireEvent.click(screen.getByText('[montar disco]'));
    expect(onExecuteCommand).toHaveBeenLastCalledWith('fs mount');

    fireEvent.click(screen.getByText('[workspace]'));
    expect(onExecuteCommand).toHaveBeenLastCalledWith('fs workspace');
  });

  it('opens the persistent history popover, loads runs clears and syncs entries', () => {
    appendCommandToHistory('ls');
    appendCommandToHistory('pwd');
    const { onExecuteCommand } = renderTerminal();
    const input = screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement;
    const openHistory = () => fireEvent.click(screen.getByTitle(/Historial persistente en localStorage/));

    openHistory();
    expect(screen.getByText('HISTORIAL LOCALSTORAGE (8)')).toBeTruthy();
    fireEvent.click(screen.getAllByTitle('Clic para cargar en el prompt')[0]);
    expect(input.value).toBe('pwd');
    expect(screen.queryByText('HISTORIAL LOCALSTORAGE (8)')).toBeNull();

    openHistory();
    fireEvent.click(screen.getAllByTitle('Ejecutar inmediatamente')[0]);
    expect(onExecuteCommand).toHaveBeenLastCalledWith('pwd');

    openHistory();
    fireEvent.click(screen.getByTitle('Vaciar historial persistente de localStorage'));
    expect(screen.getByText('HISTORIAL LOCALSTORAGE (0)')).toBeTruthy();
    expect(screen.getByText('Sin comandos en localStorage.')).toBeTruthy();

    fireEvent(window, new CustomEvent(HISTORY_SYNC_EVENT, { detail: ['desde-sync'] }));
    expect(screen.getByText('HISTORIAL LOCALSTORAGE (1)')).toBeTruthy();
    expect(screen.getByText('desde-sync')).toBeTruthy();

    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(['desde-storage']));
    fireEvent(window, new StorageEvent('storage', { key: HISTORY_STORAGE_KEY }));
    expect(screen.getByText('desde-storage')).toBeTruthy();

    fireEvent(window, new CustomEvent(HISTORY_SYNC_EVENT));
    expect(screen.getByText('HISTORIAL LOCALSTORAGE (1)')).toBeTruthy();
    fireEvent(window, new StorageEvent('storage', { key: 'otra-clave' }));
  });

  it('cycles Tab suggestions, completes arguments and navigates history with arrows', () => {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify([]));
    renderTerminal();
    const input = screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement;

    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('python script.py');
    expect(screen.getByText('TAB AUTOCOMPLETAR:')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ls' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'ls' }));
    expect(input.value).toBe('ls');
    expect(screen.queryByText('TAB AUTOCOMPLETAR:')).toBeNull();

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('python script.py');
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('cat notas.txt');
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    expect(input.value).toBe('python script.py');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByText('TAB AUTOCOMPLETAR:')).toBeNull();

    fireEvent.change(input, { target: { value: 'who' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('whoami');
    expect(screen.queryByText('TAB AUTOCOMPLETAR:')).toBeNull();

    fireEvent.change(input, { target: { value: 'cd ' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('cd notas.txt');
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('cd script.py');

    fireEvent.change(input, { target: { value: 'pwd' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.change(input, { target: { value: 'ls' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.change(input, { target: { value: 'borrador' } });

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('ls');
    expect(screen.getByTitle(/Navegando el historial persistente/)).toBeTruthy();
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('pwd');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('pwd');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('ls');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('borrador');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('borrador');
  });

  it('completes directory arguments, relative paths and absolute paths', () => {
    const tree: Record<string, VirtualFile[]> = {
      '/home/user': [
        { name: 'app.ts', type: 'file', content: 'x', size: 1 },
        { name: 'home.txt', type: 'file', content: 'x', size: 1 },
        { name: 'proyectos', type: 'dir' },
      ],
      '/home/user/proyectos': [
        { name: 'main.py', type: 'file', content: 'print(1)', size: 8 },
      ],
    };
    const first = renderTerminal({ currentPath: '/home/user', fileSystem: tree });
    let input = screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'cd ' } });
    expect(screen.getByRole('button', { name: /proyectos\// })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('cd proyectos');

    fireEvent.change(input, { target: { value: 'cat proyectos/ma' } });
    expect(screen.getByRole('button', { name: /main\.py/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('cat proyectos/main.py');

    fireEvent.change(input, { target: { value: 'cat /home/user/ap' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('cat /home/user/app.ts');

    first.unmount();
    renderTerminal({ currentPath: '/home/user/proyectos', fileSystem: tree });
    input = screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'cat ../ho' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('cat ../home.txt');
  });

  it('renders every log type and executes actions from cards and interactive files', () => {
    const richLogs: TerminalLogEntry[] = [
      {
        id: 'cmd',
        timestamp: 't',
        command: 'ls',
        output: '',
        type: 'command',
        cwd: '/home/user',
      },
      { id: 'err', timestamp: 't', output: 'fallo grave', type: 'stderr' },
      {
        id: 'sys',
        timestamp: 't',
        output: 'Archivos disponibles',
        type: 'system',
        interactiveFiles: [
          { name: 'docs', type: 'dir', action: 'cd docs' },
          { name: 'run.py', type: 'file', action: 'python run.py' },
        ],
      },
      {
        id: 'out',
        timestamp: 't',
        output: 'Salida con archivo',
        type: 'stdout',
        interactiveFiles: [{ name: 'nota.txt', type: 'file', action: 'cat nota.txt' }],
      },
      {
        id: 'boot',
        timestamp: 't',
        output: 'NAVEGADOR WEB BASADO EN LÍNEA DE COMANDOS',
        type: 'ascii',
      },
      {
        id: 'manual',
        timestamp: 't',
        output: 'MANUAL DE COMANDOS\n• tema : cambia el tema',
        type: 'ascii',
      },
      { id: 'art', timestamp: 't', output: 'ARTE ASCII', type: 'ascii' },
      {
        id: 'notif',
        timestamp: 't',
        output: '',
        type: 'notification',
        notification: {
          id: 'n1',
          title: 'Aviso de script',
          body: 'Script terminado',
          timestamp: '10:00',
          category: 'script',
          severity: 'info',
          actionCommand: 'script list',
          actionText: 'Ver scripts',
        },
      },
    ];
    const onDismissNotification = vi.fn();
    const { onExecuteCommand } = renderTerminal({ logs: richLogs, onDismissNotification });

    expect(screen.getByText('fallo grave')).toBeTruthy();
    expect(screen.getByText(/LATENCIA 23 ms/)).toBeTruthy();
    expect(screen.getByLabelText('Manual de comandos')).toBeTruthy();
    expect(screen.getByText('ARTE ASCII')).toBeTruthy();
    expect(screen.getByText('Aviso de script')).toBeTruthy();

    fireEvent.click(screen.getByText('Ver scripts'));
    expect(onExecuteCommand).toHaveBeenLastCalledWith('script list');

    fireEvent.click(screen.getByRole('button', { name: /docs/ }));
    expect(onExecuteCommand).toHaveBeenLastCalledWith('cd docs');
    fireEvent.click(screen.getByRole('button', { name: /run\.py/ }));
    expect(onExecuteCommand).toHaveBeenLastCalledWith('python run.py');
    fireEvent.click(screen.getByRole('button', { name: /nota\.txt/ }));
    expect(onExecuteCommand).toHaveBeenLastCalledWith('cat nota.txt');
  });

  it('uses the context menu to copy, extract, paste, clear and open help or files', async () => {
    const writeText = vi.fn(async () => {});
    const readText = vi.fn(async () => 'pegado');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText, readText },
    });
    const selection = {
      toString: () => 'texto seleccionado',
      removeAllRanges: vi.fn(),
      addRange: vi.fn(),
    };
    vi.spyOn(window, 'getSelection').mockReturnValue(selection as unknown as Selection);
    const createObjectURL = vi.fn(() => 'blob:test');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    const onOpenHelp = vi.fn();
    const onOpenFileExplorer = vi.fn();
    const { onExecuteCommand, onClearLogs } = renderTerminal({ onOpenHelp, onOpenFileExplorer });
    const openMenu = () => fireEvent.contextMenu(screen.getByText('Sistema listo'));
    const input = screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement;

    openMenu();
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Copiar selección/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('texto seleccionado'));

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Copiar salida/ }));
    expect(screen.queryByRole('menu')).toBeNull();

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Extraer salida a \.txt/ }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Copiar ruta actual/ }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('/home/user'));

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Seleccionar salida/ }));
    expect(selection.removeAllRanges).toHaveBeenCalled();
    expect(selection.addRange).toHaveBeenCalled();

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Pegar en el prompt/ }));
    await waitFor(() => expect(input.value).toBe('pegado'));

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Limpiar terminal/ }));
    expect(onClearLogs).toHaveBeenCalledTimes(1);

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Abrir ayuda/ }));
    expect(onOpenHelp).toHaveBeenCalledTimes(1);

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Abrir explorador/ }));
    expect(onOpenFileExplorer).toHaveBeenCalledTimes(1);

    const extract = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, archivePath: 'datos.zip', destination: '/tmp/datos' })
      .mockResolvedValueOnce({ canceled: true })
      .mockRejectedValueOnce('caida');
    const create = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'sin permiso' })
      .mockResolvedValueOnce({ ok: true, sourcePath: 'carpeta', destination: 'carpeta.zip' })
      .mockRejectedValueOnce(new Error('fallo compresion'));
    vi.stubGlobal('terminusArchive', { available: true, extract, create });

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Extraer \.zip/ }));
    await waitFor(() => expect(onExecuteCommand).toHaveBeenLastCalledWith(expect.stringContaining('datos.zip')));

    let callsBefore = onExecuteCommand.mock.calls.length;
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Extraer \.zip/ }));
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(onExecuteCommand.mock.calls.length).toBe(callsBefore);

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Extraer \.zip/ }));
    await waitFor(() => expect(onExecuteCommand).toHaveBeenLastCalledWith(expect.stringContaining('caida')));

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Comprimir \.zip/ }));
    await waitFor(() => expect(onExecuteCommand).toHaveBeenLastCalledWith(expect.stringContaining('sin permiso')));

    callsBefore = onExecuteCommand.mock.calls.length;
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Comprimir \.zip/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(onExecuteCommand.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(onExecuteCommand).toHaveBeenLastCalledWith(expect.stringContaining('carpeta.zip'));

    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Comprimir \.zip/ }));
    await waitFor(() => expect(onExecuteCommand).toHaveBeenLastCalledWith(expect.stringContaining('fallo compresion')));
  });

  it('navigates breadcrumbs, mounts folders, restores access and imports local files', async () => {
    const onMountLocalFolder = vi.fn();
    const onMountWorkspace = vi.fn();
    const onRestoreLocalMount = vi.fn();
    const onImportLocalFiles = vi.fn();
    class FakeFileReader {
      result: string | null = null;
      onload: ((event: { target: FakeFileReader }) => void) | null = null;
      readAsText() {
        this.result = 'contenido';
        this.onload?.({ target: this });
      }
    }
    vi.stubGlobal('FileReader', FakeFileReader);
    const { container, onExecuteCommand } = renderTerminal({
      onMountLocalFolder,
      onMountWorkspace,
      onRestoreLocalMount,
      onImportLocalFiles,
      localMountToRestore: { name: 'Docs', permission: 'prompt', restoring: false },
    });

    const clickableRoot = screen
      .getAllByText('/')
      .find((el) => el.className.includes('cursor-pointer'))!;
    fireEvent.click(clickableRoot);
    expect(onExecuteCommand).toHaveBeenLastCalledWith('cd /');
    fireEvent.click(screen.getByText('home'));
    expect(onExecuteCommand).toHaveBeenLastCalledWith('cd /home');
    fireEvent.click(screen.getByText('user'));
    expect(onExecuteCommand).toHaveBeenLastCalledWith('cd /home/user');

    fireEvent.click(screen.getByText('[montar disco]'));
    expect(onMountLocalFolder).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('[workspace]'));
    expect(onMountWorkspace).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /\[restaurar Docs\]/ }));
    expect(onRestoreLocalMount).toHaveBeenCalledTimes(1);

    const fileInput = container.querySelectorAll<HTMLInputElement>('input[type="file"]')[0];
    const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByText('[cargar archivos]'));
    expect(clickSpy).toHaveBeenCalled();

    const fakeFile = { name: 'a.txt', size: 7, slice: vi.fn(() => ({})) };
    fireEvent.change(fileInput, { target: { files: [fakeFile] } });
    await waitFor(() =>
      expect(onImportLocalFiles).toHaveBeenCalledWith(
        [{ name: 'a.txt', content: 'contenido', size: 7 }],
        'disco_local'
      )
    );

    fireEvent.change(fileInput, { target: { files: [] } });
    expect(onImportLocalFiles).toHaveBeenCalledTimes(1);
  });

  it('shows the local file fallback command when no import callback exists', () => {
    class FakeFileReader {
      result: string | null = null;
      onload: ((event: { target: FakeFileReader }) => void) | null = null;
      readAsText() {
        this.result = 'abc';
        this.onload?.({ target: this });
      }
    }
    vi.stubGlobal('FileReader', FakeFileReader);
    const { container, onExecuteCommand } = renderTerminal();
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;

    fireEvent.change(fileInput, {
      target: { files: [{ name: 'b.txt', size: 3, slice: vi.fn(() => ({})) }] },
    });

    expect(onExecuteCommand).toHaveBeenCalledWith(expect.stringContaining('echo'));
    expect(onExecuteCommand).toHaveBeenCalledWith(expect.stringContaining('1'));
  });

  it('renders restore states as disabled when denied or already restoring', () => {
    const denied = renderTerminal({
      localMountToRestore: { name: 'Negada', permission: 'denied', restoring: false },
      onRestoreLocalMount: vi.fn(),
    });
    const deniedButton = denied.getByRole('button', { name: /\[permiso denegado: Negada\]/ }) as HTMLButtonElement;
    expect(deniedButton.disabled).toBe(true);
    denied.unmount();

    const restoring = renderTerminal({
      localMountToRestore: { name: 'Docs', permission: 'prompt', restoring: true },
      onRestoreLocalMount: vi.fn(),
    });
    const restoringButton = restoring.getByTitle(/Renovar el permiso de "Docs"/) as HTMLButtonElement;
    expect(restoringButton.disabled).toBe(true);
    restoring.unmount();

    renderTerminal({
      localMountToRestore: { name: 'Lista', permission: 'granted', restoring: false },
      onRestoreLocalMount: vi.fn(),
    });
    expect(screen.queryByTitle(/Renovar el permiso/)).toBeNull();
  });

  it('drives voice recognition states, interim text, errors and final commands', () => {
    vi.useFakeTimers();
    class FakeSpeechRecognition {
      static last: FakeSpeechRecognition | null = null;
      continuous = false;
      interimResults = false;
      lang = '';
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((event: { error: string }) => void) | null = null;
      onresult:
        | ((event: {
            resultIndex: number;
            results: Array<{ isFinal: boolean; 0: { transcript: string } }>;
          }) => void)
        | null = null;
      start = vi.fn(() => {
        FakeSpeechRecognition.last = this;
        this.onstart?.();
      });
      stop = vi.fn(() => {
        this.onend?.();
      });
      abort = vi.fn();
    }
    vi.stubGlobal('SpeechRecognition', FakeSpeechRecognition);
    const { onExecuteCommand } = renderTerminal();

    fireEvent.click(screen.getByTitle(/Activar dictado por voz/));
    expect(screen.getByText('[GRABANDO VOZ · WEB SPEECH API]')).toBeTruthy();
    const first = FakeSpeechRecognition.last!;
    expect(first.start).toHaveBeenCalled();

    act(() => {
      first.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: false, 0: { transcript: 'listar' } }],
      });
    });
    expect(screen.getByText('listar')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '[CANCELAR]' }));
    expect(first.stop).toHaveBeenCalled();
    expect(screen.queryByText('[GRABANDO VOZ · WEB SPEECH API]')).toBeNull();

    fireEvent.click(screen.getByTitle(/Activar dictado por voz/));
    const second = FakeSpeechRecognition.last!;
    act(() => {
      second.onerror?.({ error: 'no-speech' });
    });
    expect(screen.getByText(/No se detectó voz/)).toBeTruthy();
    act(() => {
      second.onend?.();
    });

    act(() => {
      vi.advanceTimersByTime(4600);
    });
    expect(screen.queryByText(/No se detectó voz/)).toBeNull();

    fireEvent.click(screen.getByTitle(/Activar dictado por voz/));
    const third = FakeSpeechRecognition.last!;
    act(() => {
      third.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: 'listar archivos' } }],
      });
    });
    const input = screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement;
    expect(input.value).toBe('ls');
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(onExecuteCommand).toHaveBeenCalledWith('ls');

    act(() => {
      third.onerror?.({ error: 'not-allowed' });
    });
    expect(screen.getByText(/Permiso de micrófono denegado/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'm', ctrlKey: true });
    act(() => {
      vi.advanceTimersByTime(4600);
    });
    expect(screen.getByTitle(/Activar dictado por voz/)).toBeTruthy();
  });
});
