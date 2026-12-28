import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from './i18n';
import App from './App';
import { FOCUS_ADDRESS_EVENT } from './components/WebBrowserSurface';
import {
  BROWSER_HISTORY_STORAGE_KEY,
} from './utils/browserHistoryStorage';

const THEME_KEY = 'termbrowser_theme_v1';
const HISTORY_KEY = 'termbrowser_cmd_history_v1';

const mountApp = () =>
  render(
    <I18nProvider>
      <App />
    </I18nProvider>
  );

const openSettings = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Menú de configuración' }));

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window.Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  });
  window.terminusNative = { available: true };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ text: 'hola' }), { status: 200 }))
  );
});

afterEach(() => {
  cleanup();
  delete window.terminusNative;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('flujos principales de App', () => {
  it('abre los paneles diferidos desde las acciones rápidas de la cabecera', async () => {
    mountApp();

    fireEvent.click(screen.getByRole('button', { name: 'Monitor' }));
    expect(await screen.findByLabelText(/MS-DOS System Resource Monitor/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Scripts' }));
    expect(
      await screen.findByText('GESTOR DE SCRIPTS DE AUTOMATIZACIÓN Y MACROS')
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Archivos' }));
    expect(await screen.findByLabelText(/Terminus File Commander/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Atajos' }));
    expect(
      await screen.findByText('CONFIGURACIÓN DE ATAJOS DE TECLADO (KEYBINDINGS)')
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Ayuda' }));
    expect(
      await screen.findByText('PANEL DE AYUDA INTERACTIVO · MANUAL DE COMANDOS Y EJEMPLOS')
    ).toBeTruthy();
  });

  it('abre extensiones y seguridad desde el menú de configuración y aplica sus ajustes', async () => {
    const { container } = mountApp();
    expect(container.querySelector('.crt-effect')).toBeTruthy();

    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Extensiones' }));
    expect(
      await screen.findByText('ECOSISTEMA DE EXTENSIONES DE CONSOLA (CLI EXTENSIONS API)')
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '[X]' }));

    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Seguridad' }));
    expect(
      await screen.findByText('CENTRO DE SEGURIDAD AES-256, MFA & SINCRONIZACIÓN EN LA NUBE')
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '[X]' }));

    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Silenciar sonido' }));
    expect(localStorage.getItem('termbrowser_muted')).toBe('true');
    expect(screen.getByRole('button', { name: 'Activar sonido' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'CRT' }));
    expect(container.querySelector('.crt-effect')).toBeNull();
  });

  it('cambia a terminal, ejecuta comandos, importa archivos y exporta la actividad', async () => {
    const { container } = mountApp();

    fireEvent.click(screen.getByRole('button', { name: 'TERMINAL' }));
    expect(await screen.findByText('CONSOLA & NAVEGADOR WEB')).toBeTruthy();

    const input = screen.getByPlaceholderText(/Escriba cualquier búsqueda o comando/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'theme dos' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(localStorage.getItem(THEME_KEY)).toBe('ms-dos'));

    fireEvent.change(input, { target: { value: 'whoami' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() =>
      expect(localStorage.getItem(HISTORY_KEY)).toContain('whoami')
    );

    fireEvent.click(screen.getByText('[montar disco]'));
    fireEvent.click(screen.getByText('[workspace]'));
    await waitFor(() => {
      const history = localStorage.getItem(HISTORY_KEY) ?? '';
      expect(history).toContain('fs mount');
      expect(history).toContain('fs workspace');
    });

    class FakeFileReader {
      result: string | null = null;
      onload: ((event: { target: FakeFileReader }) => void) | null = null;
      readAsText() {
        this.result = 'contenido local';
        this.onload?.({ target: this });
      }
    }
    vi.stubGlobal('FileReader', FakeFileReader);
    const fileInput = container.querySelectorAll<HTMLInputElement>('input[type="file"]')[0];
    fireEvent.change(fileInput, {
      target: { files: [{ name: 'local.txt', size: 15, slice: vi.fn(() => ({})) }] },
    });
    expect(await screen.findByText(/archivos locales cargados/)).toBeTruthy();

    const createObjectURL = vi.fn(() => 'blob:activity');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: /ACCIONES/ }));
    fireEvent.click(screen.getByRole('button', { name: /Exportar Logs \(JSON\)/ }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it('gestiona pestañas y paneles con atajos globales', async () => {
    mountApp();
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    fireEvent.keyDown(window, { key: 't', ctrlKey: true });
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));
    expect(screen.getAllByRole('tab')[1].getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(window, { key: '1', ctrlKey: true });
    await waitFor(() =>
      expect(screen.getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true')
    );
    fireEvent.keyDown(window, { key: '2', ctrlKey: true });
    await waitFor(() =>
      expect(screen.getAllByRole('tab')[1].getAttribute('aria-selected')).toBe('true')
    );

    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
    await waitFor(() =>
      expect(screen.getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true')
    );
    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(screen.getAllByRole('tab')[1].getAttribute('aria-selected')).toBe('true')
    );
    fireEvent.keyDown(window, { key: 'PageUp', ctrlKey: true });
    await waitFor(() =>
      expect(screen.getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true')
    );
    fireEvent.keyDown(window, { key: 'PageDown', ctrlKey: true });
    await waitFor(() =>
      expect(screen.getAllByRole('tab')[1].getAttribute('aria-selected')).toBe('true')
    );
    fireEvent.keyDown(window, { key: '9', ctrlKey: true });
    expect(screen.getAllByRole('tab')[1].getAttribute('aria-selected')).toBe('true');

    const focusSpy = vi.fn();
    window.addEventListener(FOCUS_ADDRESS_EVENT, focusSpy);
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true });
    expect(focusSpy).toHaveBeenCalledTimes(1);
    window.removeEventListener(FOCUS_ADDRESS_EVENT, focusSpy);

    fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1));
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    fireEvent.keyDown(window, { key: 'h', ctrlKey: true });
    expect(
      await screen.findByText('PANEL DE AYUDA INTERACTIVO · MANUAL DE COMANDOS Y EJEMPLOS')
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(await screen.findByLabelText(/MS-DOS System Resource Monitor/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'e', ctrlKey: true });
    expect(
      await screen.findByText('ECOSISTEMA DE EXTENSIONES DE CONSOLA (CLI EXTENSIONS API)')
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(
      await screen.findByText('GESTOR DE SCRIPTS DE AUTOMATIZACIÓN Y MACROS')
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(
      await screen.findByText('CENTRO DE SEGURIDAD AES-256, MFA & SINCRONIZACIÓN EN LA NUBE')
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: 'g', ctrlKey: true });
    await waitFor(() => expect(localStorage.getItem(THEME_KEY)).toBe('black-and-white'));
  });

  it('busca desde la cabecera y vuelve a la superficie web', async () => {
    mountApp();

    fireEvent.click(screen.getByRole('button', { name: 'TERMINAL' }));
    expect(await screen.findByText('CONSOLA & NAVEGADOR WEB')).toBeTruthy();

    const search = screen.getByPlaceholderText('Buscar en la web…') as HTMLInputElement;
    fireEvent.change(search, { target: { value: 'prueba' } });
    fireEvent.submit(search.closest('form')!);

    await waitFor(() => {
      expect(screen.queryByText('CONSOLA & NAVEGADOR WEB')).toBeNull();
      expect(screen.getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true');
      expect(localStorage.getItem(HISTORY_KEY)).toContain('search prueba');
    });
  });

  it('limpia el historial global desde la superficie web', async () => {
    localStorage.setItem(
      'termbrowser.tabs',
      JSON.stringify({
        tabs: [
          {
            id: 'tab_a',
            kind: 'web',
            title: 'A',
            url: 'https://a.test/',
            displayUrl: 'https://a.test/',
            isLoading: false,
            history: ['https://a.test/'],
            historyIndex: 0,
          },
        ],
        activeTabId: 'tab_a',
        logs: {},
      })
    );
    mountApp();

    fireEvent.click(await screen.findByRole('button', { name: 'Abrir historial global' }));
    expect(await screen.findByTestId('web-history-menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Borrar historial' }));
    await waitFor(() => expect(localStorage.getItem(BROWSER_HISTORY_STORAGE_KEY)).toBe('[]'));
  });
});
