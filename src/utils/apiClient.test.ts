import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, ensureApiSession, resetApiSession } from './apiClient';

const okToken = (token = 'token-de-sesion') => ({
  ok: true,
  status: 200,
  json: async () => ({ token }),
});

describe('apiClient', () => {
  beforeEach(() => {
    resetApiSession();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetApiSession();
  });

  it('pide el token una sola vez y lo comparte entre llamadas concurrentes', async () => {
    const fetchMock = vi.fn(async () => okToken());
    vi.stubGlobal('fetch', fetchMock);

    const [a, b] = await Promise.all([ensureApiSession(), ensureApiSession()]);

    expect(a).toBe('token-de-sesion');
    expect(b).toBe('token-de-sesion');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/session');
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
  });

  it('rechaza una sesión sin token y permite reintentar después', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) })
      .mockResolvedValueOnce(okToken('bueno'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(ensureApiSession()).rejects.toThrow();
    await expect(ensureApiSession()).resolves.toBe('bueno');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('propaga el estado HTTP cuando /api/session falla', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(ensureApiSession()).rejects.toThrow(/403/);
    await expect(ensureApiSession()).rejects.toThrow(/403/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('apiFetch agrega el token y conserva cabeceras del llamador', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okToken())
      .mockResolvedValueOnce({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    await apiFetch('/api/local-fs/list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/plain' },
      body: '{}',
    });

    const [, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.get('X-Terminus-Token')).toBe('token-de-sesion');
    expect(headers.get('Accept')).toBe('text/plain');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(init.credentials).toBe('same-origin');
    expect(init.method).toBe('POST');
  });

  it('apiFetch usa Accept application/json por defecto', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okToken())
      .mockResolvedValueOnce({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    await apiFetch('/api/vault');

    const [, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect((init.headers as Headers).get('Accept')).toBe('application/json');
  });
});
