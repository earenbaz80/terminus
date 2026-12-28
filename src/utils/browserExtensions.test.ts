import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addBrowserExtension,
  readBrowserExtensions,
  removeBrowserExtension,
} from './browserExtensions';

function setDesktopApi(api: any) {
  (window as any).terminusDesktop = api;
}

describe('browserExtensions', () => {
  afterEach(() => {
    delete (window as any).terminusDesktop;
  });

  it('sin puente de escritorio degrada a catálogo vacío y resultado unavailable', async () => {
    await expect(readBrowserExtensions()).resolves.toEqual([]);
    await expect(addBrowserExtension()).resolves.toEqual({ ok: false, error: 'unavailable' });
    await expect(removeBrowserExtension('ext-1')).resolves.toEqual({ ok: false, error: 'unavailable' });
  });

  it('lee el catálogo del shell y cae a vacío si falla', async () => {
    setDesktopApi({ listBrowserExtensions: vi.fn(async () => [{ id: 'ext-1', name: 'Demo' }]) });
    await expect(readBrowserExtensions()).resolves.toEqual([{ id: 'ext-1', name: 'Demo' }]);

    setDesktopApi({ listBrowserExtensions: vi.fn(async () => { throw new Error('fallo'); }) });
    await expect(readBrowserExtensions()).resolves.toEqual([]);
  });

  it('agrega una extensión y traduce los fallos', async () => {
    setDesktopApi({ addBrowserExtension: vi.fn(async () => ({ ok: true, id: 'ext-2' })) });
    await expect(addBrowserExtension()).resolves.toEqual({ ok: true, id: 'ext-2' });

    setDesktopApi({ addBrowserExtension: vi.fn(async () => { throw new Error('cancelado'); }) });
    await expect(addBrowserExtension()).resolves.toEqual({ ok: false, error: 'failed' });
  });

  it('quita una extensión por su identificador y traduce los fallos', async () => {
    const remove = vi.fn(async () => ({ ok: true }));
    setDesktopApi({ removeBrowserExtension: remove });
    await expect(removeBrowserExtension('ext-1')).resolves.toEqual({ ok: true });
    expect(remove).toHaveBeenCalledWith('ext-1');

    setDesktopApi({ removeBrowserExtension: vi.fn(async () => { throw new Error('fallo'); }) });
    await expect(removeBrowserExtension('ext-1')).resolves.toEqual({ ok: false, error: 'failed' });
  });
});
