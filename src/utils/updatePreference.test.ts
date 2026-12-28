import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyUpdateMode,
  checkForUpdates,
  installUpdate,
  onUpdateProgress,
  readUpdateMode,
  readUpdateState,
  UPDATE_PREFERENCE_KEY,
  writeUpdateMode,
} from './updatePreference';

function setDesktopApi(api: any) {
  (window as any).terminusDesktop = api;
}

describe('updatePreference', () => {
  afterEach(() => {
    delete (window as any).terminusDesktop;
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('lee y escribe el modo en localStorage, con auto por defecto', () => {
    expect(readUpdateMode()).toBe('auto');

    writeUpdateMode('manual');
    expect(localStorage.getItem(UPDATE_PREFERENCE_KEY)).toBe('manual');
    expect(readUpdateMode()).toBe('manual');

    localStorage.setItem(UPDATE_PREFERENCE_KEY, 'otra-cosa');
    expect(readUpdateMode()).toBe('auto');
  });

  it('sin puente de escritorio devuelve el estado offline', async () => {
    writeUpdateMode('manual');

    await expect(readUpdateState()).resolves.toEqual({
      mode: 'manual',
      available: false,
      currentVersion: '',
      lastCheck: null,
    });
    await expect(applyUpdateMode('auto')).resolves.toMatchObject({ mode: 'auto', available: false });
    expect(readUpdateMode()).toBe('auto');
    await expect(checkForUpdates()).resolves.toMatchObject({ mode: 'auto', available: false });
    await expect(installUpdate()).resolves.toMatchObject({ status: 'error' });
    expect(onUpdateProgress(() => {})).toBeTypeOf('function');
    expect(onUpdateProgress(() => {})()).toBeUndefined();
  });

  it('applyUpdateMode guarda el modo que responde el shell', async () => {
    setDesktopApi({
      setUpdateMode: vi.fn(async (mode: string) => ({
        mode,
        available: true,
        currentVersion: '0.3.1',
        lastCheck: null,
      })),
    });

    const state = await applyUpdateMode('manual');

    expect(state).toEqual({ mode: 'manual', available: true, currentVersion: '0.3.1', lastCheck: null });
    expect(readUpdateMode()).toBe('manual');
  });

  it('normaliza el modo desconocido del shell', async () => {
    setDesktopApi({
      getUpdateState: vi.fn(async () => ({ mode: 'raro', available: false, currentVersion: '0.3.1' })),
    });

    const state = await readUpdateState();

    expect(state.mode).toBe('auto');
    expect(state.lastCheck).toBeNull();
    expect(readUpdateMode()).toBe('auto');
  });

  it('cae al estado offline si el puente lanza', async () => {
    setDesktopApi({
      getUpdateState: vi.fn(async () => { throw new Error('fallo'); }),
      setUpdateMode: vi.fn(async () => { throw new Error('fallo'); }),
      checkForUpdates: vi.fn(async () => { throw new Error('sin red'); }),
    });

    await expect(readUpdateState()).resolves.toMatchObject({ available: false });
    await expect(applyUpdateMode('manual')).resolves.toMatchObject({ mode: 'manual', available: false });
    await expect(checkForUpdates()).resolves.toMatchObject({ available: false });
  });

  it('checkForUpdates devuelve lo que responde el shell', async () => {
    const payload = {
      mode: 'auto',
      available: true,
      currentVersion: '0.3.1',
      lastCheck: {
        status: 'available',
        currentVersion: '0.3.1',
        latestVersion: '0.4.0',
        url: 'https://example.test/release',
        checkedAt: '2026-01-01T00:00:00Z',
      },
    };
    setDesktopApi({ checkForUpdates: vi.fn(async () => payload) });

    await expect(checkForUpdates()).resolves.toEqual(payload);
  });

  it('installUpdate devuelve el resultado del shell o el mensaje del error', async () => {
    setDesktopApi({ installUpdate: vi.fn(async () => ({ status: 'installing' })) });
    await expect(installUpdate()).resolves.toEqual({ status: 'installing' });

    setDesktopApi({ installUpdate: vi.fn(async () => { throw new Error('sin espacio'); }) });
    await expect(installUpdate()).resolves.toEqual({ status: 'error', message: 'sin espacio' });

    setDesktopApi({ installUpdate: vi.fn(async () => { throw 'texto plano'; }) });
    await expect(installUpdate()).resolves.toEqual({ status: 'error', message: 'texto plano' });
  });

  it('onUpdateProgress conecta y desconecta con el shell', () => {
    const unsubscribe = vi.fn();
    const onUpdateProgressMock = vi.fn(() => unsubscribe);
    setDesktopApi({ onUpdateProgress: onUpdateProgressMock });

    const listener = () => {};
    const dispose = onUpdateProgress(listener);

    expect(onUpdateProgressMock).toHaveBeenCalledWith(listener);
    dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
