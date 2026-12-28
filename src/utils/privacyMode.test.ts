import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isPrivateMode,
  PRIVATE_MODE_EVENT,
  PRIVATE_MODE_STORAGE_KEY,
  setPrivateMode,
  togglePrivateMode,
} from './privacyMode';

afterEach(() => {
  vi.restoreAllMocks();
  setPrivateMode(false);
  localStorage.clear();
});

describe('modo privado', () => {
  it('arranca desactivado y recuerda la elección en localStorage', () => {
    expect(isPrivateMode()).toBe(false);

    setPrivateMode(true);

    expect(isPrivateMode()).toBe(true);
    expect(localStorage.getItem(PRIVATE_MODE_STORAGE_KEY)).toBe('1');

    setPrivateMode(false);

    expect(isPrivateMode()).toBe(false);
    expect(localStorage.getItem(PRIVATE_MODE_STORAGE_KEY)).toBeNull();
  });

  it('alterna el estado y avisa al resto de la interfaz con el valor nuevo', () => {
    const listener = vi.fn();
    window.addEventListener(PRIVATE_MODE_EVENT, listener);

    expect(togglePrivateMode()).toBe(true);
    expect(togglePrivateMode()).toBe(false);

    window.removeEventListener(PRIVATE_MODE_EVENT, listener);
    expect(listener).toHaveBeenCalledTimes(2);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toBe(true);
    expect((listener.mock.calls[1][0] as CustomEvent).detail).toBe(false);
  });

  it('sigue funcionando para la sesión si localStorage lanza al guardar', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('cuota llena');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('sin almacenamiento');
    });

    expect(setPrivateMode(true)).toBe(true);
    expect(isPrivateMode()).toBe(true);
    expect(setPrivateMode(false)).toBe(false);
  });

  it('tolera que el evento no se pueda despachar', () => {
    vi.spyOn(window, 'dispatchEvent').mockImplementation(() => {
      throw new Error('sin ventana');
    });

    expect(setPrivateMode(true)).toBe(true);
  });

  it('lee el valor guardado al cargar el módulo y trata un error de lectura como apagado', async () => {
    localStorage.setItem(PRIVATE_MODE_STORAGE_KEY, '1');
    vi.resetModules();
    const stored = await import('./privacyMode');
    expect(stored.isPrivateMode()).toBe(true);

    localStorage.removeItem(PRIVATE_MODE_STORAGE_KEY);
    vi.resetModules();
    const fresh = await import('./privacyMode');
    expect(fresh.isPrivateMode()).toBe(false);

    vi.resetModules();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    const broken = await import('./privacyMode');
    expect(broken.isPrivateMode()).toBe(false);
  });
});
