import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isSpeechRecognitionSupported,
  normalizeSpokenCommand,
  VoiceRecognitionController,
} from './speechRecognition';

class FakeRecognition {
  continuous = false;
  interimResults = false;
  lang = '';
  maxAlternatives = 0;
  onstart: ((ev: Event) => any) | null = null;
  onend: ((ev: Event) => any) | null = null;
  onerror: ((ev: any) => any) | null = null;
  onresult: ((ev: any) => any) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  throwOnStart = false;
}

afterEach(() => {
  delete window.SpeechRecognition;
  delete window.webkitSpeechRecognition;
  vi.restoreAllMocks();
});

describe('normalizeSpokenCommand', () => {
  it.each([
    ['inicio', 'home'],
    ['ir al inicio', 'home'],
    ['limpiar pantalla', 'limpiar'],
    ['clear', 'limpiar'],
    ['mostrar comandos', 'ayuda'],
    ['help', 'ayuda'],
    ['listar archivos', 'ls'],
    ['dir', 'ls'],
    ['abrir workspace', 'fs workspace'],
    ['norton commander', 'mc'],
    ['monitor de recursos', 'top'],
    ['estado de seguridad', 'vault status'],
    ['nueva pestaña', 'pestaña nueva'],
    ['cerrar tab', 'pestaña cerrar'],
    ['pestaña 1', 'pestaña 1'],
    ['tab dos', 'pestaña 2'],
    ['pestaña tres', 'pestaña 3'],
    ['demo python', 'python -c "print(\'Comando de voz recibido: cálculo en Python listo\')"'],
    ['probar notificación', 'notify test script'],
  ])('traduce "%s" a "%s"', (spoken, expected) => {
    expect(normalizeSpokenCommand(spoken)).toBe(expected);
  });

  it('convierte navegaciones habladas en goto con https', () => {
    expect(normalizeSpokenCommand('ir a wikipedia punto org')).toBe('goto https://wikipedia.org');
    expect(normalizeSpokenCommand('visitar https://example.com')).toBe('goto https://example.com');
    expect(normalizeSpokenCommand('navegar a example dot com')).toBe('goto https://example.com');
  });

  it('conserva las búsquedas habladas y el texto libre', () => {
    expect(normalizeSpokenCommand('buscar redes neuronales')).toBe('buscar redes neuronales');
    expect(normalizeSpokenCommand('search for quic')).toBe('buscar quic');
    expect(normalizeSpokenCommand('  hola mundo  ')).toBe('hola mundo');
    expect(normalizeSpokenCommand('ir a')).toBe('ir a');
    expect(normalizeSpokenCommand('buscar')).toBe('buscar');
  });
});

describe('VoiceRecognitionController', () => {
  it('detecta soporte por SpeechRecognition o webkitSpeechRecognition', () => {
    expect(isSpeechRecognitionSupported()).toBe(false);
    window.SpeechRecognition = FakeRecognition as any;
    expect(isSpeechRecognitionSupported()).toBe(true);
    delete window.SpeechRecognition;
    window.webkitSpeechRecognition = FakeRecognition as any;
    expect(isSpeechRecognitionSupported()).toBe(true);
  });

  it('avisa cuando la API no está disponible', () => {
    const onError = vi.fn();
    const controller = new VoiceRecognitionController();
    controller.setCallbacks({ onError });

    expect(controller.start()).toBe(false);
    expect(onError).toHaveBeenCalledWith('La API de Web Speech no está disponible en este navegador.');
    expect(controller.getIsListening()).toBe(false);
  });

  it('arranca, entrega texto provisional y final, y termina limpiamente', () => {
    window.SpeechRecognition = FakeRecognition as any;
    const onStart = vi.fn();
    const onInterim = vi.fn();
    const onFinal = vi.fn();
    const onEnd = vi.fn();
    const controller = new VoiceRecognitionController('es-ES');
    controller.setCallbacks({ onStart, onInterim, onFinal, onEnd });

    expect(controller.start()).toBe(true);
    const recognition = (controller as any).recognition as FakeRecognition;
    expect(recognition.lang).toBe('es-ES');
    expect(recognition.interimResults).toBe(true);
    expect(recognition.maxAlternatives).toBe(1);
    expect(recognition.start).toHaveBeenCalledTimes(1);

    recognition.onstart?.(new Event('start'));
    expect(controller.getIsListening()).toBe(true);
    expect(onStart).toHaveBeenCalledTimes(1);

    recognition.onresult?.({
      resultIndex: 0,
      results: [
        { isFinal: false, 0: { transcript: 'abrir ' } },
        { isFinal: true, 0: { transcript: 'inicio' } },
      ],
    } as any);
    expect(onInterim).toHaveBeenCalledWith('abrir ');
    expect(onFinal).toHaveBeenCalledWith('inicio', 'home');

    recognition.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: 'ir a example punto com' } }],
    } as any);
    expect(onFinal).toHaveBeenLastCalledWith('ir a example punto com', 'goto https://example.com');

    recognition.onend?.(new Event('end'));
    expect(controller.getIsListening()).toBe(false);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('detiene la escucha y evita dos sesiones simultáneas', () => {
    window.SpeechRecognition = FakeRecognition as any;
    const controller = new VoiceRecognitionController();
    controller.start();
    const recognition = (controller as any).recognition as FakeRecognition;
    recognition.onstart?.(new Event('start'));

    expect(controller.start()).toBe(false);
    expect(recognition.stop).toHaveBeenCalledTimes(1);
    expect(controller.getIsListening()).toBe(false);

    controller.stop();
    expect(recognition.stop).toHaveBeenCalledTimes(2);
    controller.stop();
    expect(recognition.stop).toHaveBeenCalledTimes(3);
  });

  it('traduce los errores de reconocimiento a mensajes útiles', () => {
    window.SpeechRecognition = FakeRecognition as any;
    const onError = vi.fn();
    const controller = new VoiceRecognitionController();
    controller.setCallbacks({ onError });
    controller.start();
    const recognition = (controller as any).recognition as FakeRecognition;

    recognition.onerror?.({ error: 'not-allowed' });
    expect(onError).toHaveBeenLastCalledWith(
      'Permiso de micrófono denegado. Permita el acceso al micrófono en el navegador.'
    );
    recognition.onerror?.({ error: 'no-speech' });
    expect(onError).toHaveBeenLastCalledWith(
      'No se detectó voz. Hable claramente hacia el micrófono.'
    );
    recognition.onerror?.({ error: 'network' });
    expect(onError).toHaveBeenLastCalledWith('Error de conexión en el motor de voz.');
    recognition.onerror?.({ error: 'aborted' });
    expect(onError).toHaveBeenLastCalledWith('Aviso Web Speech: aborted');
    recognition.onerror?.({ error: '' });
    expect(onError).toHaveBeenLastCalledWith('Error en el reconocimiento de voz');
  });

  it('informa y se recupera si el constructor lanza al arrancar', () => {
    window.SpeechRecognition = class {
      constructor() {
        throw new Error('micrófono ocupado');
      }
    } as any;
    const onError = vi.fn();
    const controller = new VoiceRecognitionController();
    controller.setCallbacks({ onError });

    expect(controller.start()).toBe(false);
    expect(onError).toHaveBeenCalledWith('Fallo al iniciar micrófono: micrófono ocupado');
    expect(controller.getIsListening()).toBe(false);

    window.SpeechRecognition = class {
      constructor() {
        throw '';
      }
    } as any;
    expect(controller.start()).toBe(false);
    expect(onError).toHaveBeenLastCalledWith('Fallo al iniciar micrófono: Error desconocido');
  });

  it('tolera que stop() lance dentro del motor', () => {
    window.SpeechRecognition = FakeRecognition as any;
    const controller = new VoiceRecognitionController();
    controller.start();
    const recognition = (controller as any).recognition as FakeRecognition;
    recognition.stop.mockImplementation(() => {
      throw new Error('ya detenido');
    });
    recognition.onstart?.(new Event('start'));

    expect(() => controller.stop()).not.toThrow();
    expect(controller.getIsListening()).toBe(false);
  });

  it('devuelve false si no hay clase de voz tras comprobar el soporte', () => {
    const controller = new VoiceRecognitionController();
    // Condición de carrera: el soporte existe al consultar pero no al instanciar.
    let reads = 0;
    Object.defineProperty(window, 'SpeechRecognition', {
      configurable: true,
      get: () => (reads++ === 0 ? FakeRecognition : undefined),
    });

    expect(controller.start()).toBe(false);
    expect(controller.getIsListening()).toBe(false);
  });
});
