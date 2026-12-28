import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const playNotification = vi.fn();
const playAnomalyAlert = vi.fn();
vi.mock('./soundEffects', () => ({
  soundEffects: { playNotification, playAnomalyAlert },
}));

const nativeInstances: any[] = [];
class FakeNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
  static throwOnConstruct = false;
  close = vi.fn();
  constructor(public title: string, public options: NotificationOptions) {
    nativeInstances.push(this);
    if (FakeNotification.throwOnConstruct) throw new Error('bloqueado');
  }
}

const loadManager = async () => {
  vi.resetModules();
  const mod = await import('./notificationManager');
  return mod.notificationManager;
};

beforeEach(() => {
  playNotification.mockClear();
  playAnomalyAlert.mockClear();
  nativeInstances.length = 0;
  FakeNotification.requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
  FakeNotification.throwOnConstruct = false;
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-28T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as any).Notification;
  vi.restoreAllMocks();
});

describe('notificationManager', () => {
  it('sin soporte nativo informa denegado y no deja pedir permiso', async () => {
    delete (window as any).Notification;
    const manager = await loadManager();

    expect(manager.getPermission()).toBe('denied');
    await expect(manager.requestPermission()).rejects.toThrow(
      'La API de Notificaciones del navegador no está soportada en este entorno.'
    );
  });

  it('consulta el permiso real del navegador', async () => {
    FakeNotification.permission = 'granted';
    vi.stubGlobal('Notification', FakeNotification);
    const manager = await loadManager();
    expect(manager.getPermission()).toBe('granted');

    FakeNotification.permission = 'default';
    expect(manager.getPermission()).toBe('default');
  });

  it('pide permiso y suena al concederlo', async () => {
    FakeNotification.permission = 'default';
    vi.stubGlobal('Notification', FakeNotification);
    const manager = await loadManager();

    await expect(manager.requestPermission()).resolves.toBe('granted');
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(playNotification).toHaveBeenCalledTimes(1);
  });

  it('no suena si el permiso se queda en default o denied', async () => {
    vi.stubGlobal('Notification', FakeNotification);
    FakeNotification.requestPermission = vi.fn(async () => 'denied' as NotificationPermission);
    const manager = await loadManager();

    await expect(manager.requestPermission()).resolves.toBe('denied');
    expect(playNotification).not.toHaveBeenCalled();
  });

  it('envuelve el fallo al pedir permiso con su causa', async () => {
    vi.stubGlobal('Notification', FakeNotification);
    FakeNotification.requestPermission = vi.fn(async () => {
      throw new Error('sin gesto');
    });
    const manager = await loadManager();

    await expect(manager.requestPermission()).rejects.toThrow(
      'Error al solicitar permisos: sin gesto'
    );
  });

  it('dispatch construye la notificación y elige el sonido de anomalía para fallos críticos', async () => {
    FakeNotification.permission = 'default';
    vi.stubGlobal('Notification', FakeNotification);
    const manager = await loadManager();

    const notification = manager.dispatch({
      title: 'Fallo',
      body: 'CPU al 100 %',
      category: 'anomaly',
      severity: 'critical',
    });

    expect(notification).toMatchObject({
      title: 'Fallo',
      body: 'CPU al 100 %',
      category: 'anomaly',
      severity: 'critical',
      resolved: false,
    });
    expect(notification.id).toMatch(/^notif_/);
    expect(notification.timestamp).toBeTruthy();
    expect(playAnomalyAlert).toHaveBeenCalledTimes(1);
    expect(playNotification).not.toHaveBeenCalled();
    expect(nativeInstances).toHaveLength(0);
  });

  it('dispatch usa el sonido normal para scripts y permite silenciarlo', async () => {
    vi.stubGlobal('Notification', FakeNotification);
    const manager = await loadManager();

    manager.dispatch({ title: 'Script', body: 'Listo', category: 'script', severity: 'success' });
    expect(playNotification).toHaveBeenCalledTimes(1);

    manager.dispatch(
      { title: 'Script', body: 'Listo', category: 'script', severity: 'success' },
      { playSound: false }
    );
    expect(playNotification).toHaveBeenCalledTimes(1);
  });

  it('dispatch crea la notificación nativa si hay permiso y la cierra a los 7 segundos', async () => {
    FakeNotification.permission = 'granted';
    vi.stubGlobal('Notification', FakeNotification);
    const manager = await loadManager();

    manager.dispatch({ title: 'Aviso', body: 'Cuerpo', category: 'system', severity: 'info' });

    expect(nativeInstances).toHaveLength(1);
    expect(nativeInstances[0].title).toBe('Aviso');
    expect(nativeInstances[0].options.body).toBe('Cuerpo');
    expect(nativeInstances[0].options.icon).toBe('/favicon.ico');

    vi.advanceTimersByTime(6999);
    expect(nativeInstances[0].close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(nativeInstances[0].close).toHaveBeenCalledTimes(1);
  });

  it('dispatch no rompe si el navegador bloquea el constructor de la notificación', async () => {
    FakeNotification.permission = 'granted';
    FakeNotification.throwOnConstruct = true;
    vi.stubGlobal('Notification', FakeNotification);
    const manager = await loadManager();

    const notification = manager.dispatch({
      title: 'Aviso',
      body: 'Cuerpo',
      category: 'system',
      severity: 'info',
    });

    expect(notification.title).toBe('Aviso');
    expect(playNotification).toHaveBeenCalledTimes(1);
  });
});
