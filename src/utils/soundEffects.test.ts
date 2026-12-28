import { afterEach, describe, expect, it, vi } from 'vitest';

type FakeOscillator = {
  type: OscillatorType;
  frequency: {
    setValueAtTime: ReturnType<typeof vi.fn>;
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
    linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
};

type FakeGain = {
  gain: {
    setValueAtTime: ReturnType<typeof vi.fn>;
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
};

class FakeAudioContext {
  state: AudioContextState = 'suspended';
  currentTime = 1;
  destination = {};
  oscillators: FakeOscillator[] = [];
  gains: FakeGain[] = [];
  sources: { buffer: AudioBuffer | null; connect: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn> }[] = [];
  resume = vi.fn(async () => {});
  decodeAudioData = vi.fn(async () => ({ duration: 1 }) as AudioBuffer);

  createOscillator = vi.fn(() => {
    const osc: FakeOscillator = {
      type: 'sine',
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    this.oscillators.push(osc);
    return osc;
  });

  createGain = vi.fn(() => {
    const gain: FakeGain = {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
    this.gains.push(gain);
    return gain;
  });

  createBufferSource = vi.fn(() => {
    const source = { buffer: null as AudioBuffer | null, connect: vi.fn(), start: vi.fn() };
    this.sources.push(source);
    return source;
  });
}

const loadModule = async () => {
  vi.resetModules();
  return import('./soundEffects');
};

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const makeAudioFile = (options: Partial<{ name: string; type: string; size: number; content: ArrayBuffer; fail: boolean }> = {}) => {
  const file = {
    name: options.name ?? 'notification.wav',
    type: options.type ?? 'audio/wav',
    size: options.size ?? 8,
    arrayBuffer: vi.fn(async () => {
      if (options.fail) throw new Error('lectura fallida');
      return options.content ?? new ArrayBuffer(8);
    }),
  };
  return file as unknown as File;
};

const installAudio = () => {
  const instances: FakeAudioContext[] = [];
  class TrackedFakeAudioContext extends FakeAudioContext {
    constructor() {
      super();
      instances.push(this);
    }
  }
  vi.stubGlobal('AudioContext', TrackedFakeAudioContext);
  return instances;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SoundSynthesizer', () => {
  it('restores mute, theme and custom WAV settings from localStorage', async () => {
    const instances = installAudio();
    localStorage.setItem('termbrowser_muted', 'true');
    localStorage.setItem('termbrowser_sound_theme', 'c64-synth');
    localStorage.setItem('termbrowser_custom_wav_data', 'data:audio/wav;base64,AAAA');
    localStorage.setItem('termbrowser_custom_wav_name', 'alerta.wav');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(8) }))
    );

    const { soundEffects } = await loadModule();
    await flushPromises();

    expect(soundEffects.getMuted()).toBe(true);
    expect(soundEffects.getSoundTheme()).toBe('c64-synth');
    expect(soundEffects.getCustomSoundName()).toBe('alerta.wav');
    expect(instances).toHaveLength(1);
    expect(instances[0].decodeAudioData).toHaveBeenCalled();

    soundEffects.setMuted(false);
    expect(soundEffects.getMuted()).toBe(false);
    expect(localStorage.getItem('termbrowser_muted')).toBe('false');

    soundEffects.playCustomSound();
    expect(instances[0].sources).toHaveLength(1);
    expect(instances[0].sources[0].buffer).toBeTruthy();
    expect(instances[0].sources[0].start).toHaveBeenCalled();

    soundEffects.playNotification();
    soundEffects.playAnomalyAlert();
    expect(instances[0].sources).toHaveLength(3);
    expect(instances[0].oscillators).toHaveLength(0);
  });

  it('falls back to defaults for invalid stored values and clears a WAV that cannot be decoded', async () => {
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          throw new Error('sin audio');
        }
      }
    );
    localStorage.setItem('termbrowser_muted', 'false');
    localStorage.setItem('termbrowser_sound_theme', 'inventado');
    localStorage.setItem('termbrowser_custom_wav_data', 'data:audio/wav;base64,AAAA');
    localStorage.setItem('termbrowser_custom_wav_name', 'roto.wav');

    const { soundEffects } = await loadModule();
    await flushPromises();

    expect(soundEffects.getMuted()).toBe(false);
    expect(soundEffects.getSoundTheme()).toBe('ibm-pc');
    expect(soundEffects.getCustomSoundName()).toBeNull();
  });

  it('silences every playback method when muted and works without AudioContext', async () => {
    const instances = installAudio();
    const { soundEffects } = await loadModule();

    soundEffects.toggleMute();
    expect(soundEffects.getMuted()).toBe(true);
    expect(localStorage.getItem('termbrowser_muted')).toBe('true');
    soundEffects.playKeyClick();
    soundEffects.playExecute();
    soundEffects.playError();
    soundEffects.playTabSwitch();
    soundEffects.playNotification();
    soundEffects.playAnomalyAlert();
    soundEffects.playBoot();
    soundEffects.playVoiceStart();
    soundEffects.playVoiceRecognized();
    soundEffects.playVoiceError();
    soundEffects.playBeep();
    soundEffects.playCustomSound();
    expect(instances).toHaveLength(0);

    expect(soundEffects.toggleMute()).toBe(false);
    expect(instances).toHaveLength(1);

    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    vi.resetModules();
    const muted = await import('./soundEffects');
    muted.soundEffects.setMuted(false);
    expect(() => {
      muted.soundEffects.playKeyClick();
      muted.soundEffects.playExecute();
      muted.soundEffects.playError();
      muted.soundEffects.playTabSwitch();
      muted.soundEffects.playNotification();
      muted.soundEffects.playAnomalyAlert();
      muted.soundEffects.playBoot();
      muted.soundEffects.playVoiceStart();
      muted.soundEffects.playVoiceRecognized();
      muted.soundEffects.playVoiceError();
      muted.soundEffects.playBeep();
      muted.soundEffects.playCustomSound();
    }).not.toThrow();
  });

  it('plays every synthesized sound across the three sound themes', async () => {
    const instances = installAudio();
    const { soundEffects } = await loadModule();
    const ctx = () => instances[0];

    soundEffects.setSoundTheme('modern-ui');
    expect(soundEffects.getSoundTheme()).toBe('modern-ui');
    expect(localStorage.getItem('termbrowser_sound_theme')).toBe('modern-ui');
    expect(ctx().oscillators[0].type).toBe('sine');

    soundEffects.playKeyClick();
    soundEffects.playExecute();
    soundEffects.playError();
    soundEffects.playTabSwitch();
    soundEffects.playNotification();
    soundEffects.playAnomalyAlert();
    soundEffects.playBoot();
    soundEffects.playVoiceStart();
    soundEffects.playVoiceRecognized();
    soundEffects.playVoiceError();
    soundEffects.playBeep(440, 0.05);

    expect(ctx().oscillators.length).toBeGreaterThan(10);
    expect(ctx().oscillators.some((osc) => osc.type === 'triangle')).toBe(true);
    expect(ctx().oscillators.some((osc) => osc.type === 'sine')).toBe(true);
    expect(ctx().resume).toHaveBeenCalled();

    soundEffects.setSoundTheme('ibm-pc');
    const before = ctx().oscillators.length;
    soundEffects.playKeyClick();
    expect(ctx().oscillators[before].type).toBe('square');

    soundEffects.setSoundTheme('c64-synth');
    const beforeC64 = ctx().oscillators.length;
    soundEffects.playKeyClick();
    expect(ctx().oscillators[beforeC64].type).toBe('sawtooth');

    soundEffects.playNotification();
    expect(ctx().oscillators.length).toBeGreaterThan(beforeC64 + 1);
  });

  it('swallows synthesis failures and handles a rejected resume', async () => {
    const instances = installAudio();
    instances.length = 0;
    const failing = new FakeAudioContext();
    failing.resume = vi.fn(async () => {
      throw new Error('sin audio');
    });
    failing.createOscillator = vi.fn(() => {
      throw new Error('fallo');
    });
    failing.createGain = vi.fn(() => {
      throw new Error('fallo');
    });
    failing.createBufferSource = vi.fn(() => {
      throw new Error('fallo');
    });
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          return failing;
        }
      }
    );

    const { soundEffects } = await loadModule();
    expect(() => {
      soundEffects.playKeyClick();
      soundEffects.playExecute();
      soundEffects.playError();
      soundEffects.playTabSwitch();
      soundEffects.playNotification();
      soundEffects.playAnomalyAlert();
      soundEffects.playBoot();
      soundEffects.playVoiceStart();
      soundEffects.playVoiceRecognized();
      soundEffects.playVoiceError();
      soundEffects.playBeep();
      soundEffects.playCustomSound();
    }).not.toThrow();
    expect(failing.resume).toHaveBeenCalled();
  });

  it('rejects invalid custom WAV files before reading them', async () => {
    installAudio();
    const { soundEffects } = await loadModule();

    const badType = await soundEffects.loadCustomWavFile(makeAudioFile({ type: 'text/plain', name: 'nota.txt' }));
    expect(badType).toEqual({
      success: false,
      message: 'El archivo seleccionado no es un audio WAV válido.',
    });

    const tooBig = await soundEffects.loadCustomWavFile(makeAudioFile({ size: 2 * 1024 * 1024 }));
    expect(tooBig).toEqual({
      success: false,
      message: 'El archivo WAV es demasiado grande (máximo 1MB recomendado para notificaciones).',
    });

    const byExtension = await soundEffects.loadCustomWavFile(
      makeAudioFile({ type: 'application/octet-stream', name: 'alerta.WAV' })
    );
    expect(byExtension.success).toBe(false);
  });

  it('loads a valid WAV, persists its data URL, plays it and clears it', async () => {
    const instances = installAudio();
    class FakeFileReader {
      result: string | null = null;
      onload: ((event: { target: FakeFileReader }) => void) | null = null;
      readAsDataURL() {
        this.result = 'data:audio/wav;base64,AAAA';
        this.onload?.({ target: this });
      }
    }
    vi.stubGlobal('FileReader', FakeFileReader);
    const { soundEffects } = await loadModule();

    const result = await soundEffects.loadCustomWavFile(
      makeAudioFile({ name: 'alerta.wav', content: new ArrayBuffer(8) })
    );

    expect(result).toEqual({
      success: true,
      message: 'Sonido personalizado "alerta.wav" cargado y establecido como notificación.',
    });
    expect(soundEffects.getCustomSoundName()).toBe('alerta.wav');
    expect(localStorage.getItem('termbrowser_custom_wav_data')).toBe('data:audio/wav;base64,AAAA');
    expect(localStorage.getItem('termbrowser_custom_wav_name')).toBe('alerta.wav');
    expect(instances[0].sources).toHaveLength(1);

    soundEffects.clearCustomSound();
    expect(soundEffects.getCustomSoundName()).toBeNull();
    expect(localStorage.getItem('termbrowser_custom_wav_data')).toBeNull();
    expect(localStorage.getItem('termbrowser_custom_wav_name')).toBeNull();
    expect(() => soundEffects.playCustomSound()).not.toThrow();
  });

  it('ignores failures while persisting the custom WAV and when no AudioContext exists', async () => {
    installAudio();
    class FakeFileReader {
      result: string | null = null;
      onload: ((event: { target: FakeFileReader }) => void) | null = null;
      readAsDataURL() {
        this.result = 'data:audio/wav;base64,AAAA';
        this.onload?.({ target: this });
      }
    }
    vi.stubGlobal('FileReader', FakeFileReader);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('cuota llena');
    });
    const { soundEffects } = await loadModule();

    const result = await soundEffects.loadCustomWavFile(makeAudioFile());
    expect(result.success).toBe(true);
    expect(localStorage.getItem('termbrowser_custom_wav_name')).toBeNull();

    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    vi.resetModules();
    const noAudio = await import('./soundEffects');
    const noContext = await noAudio.soundEffects.loadCustomWavFile(makeAudioFile());
    expect(noContext).toEqual({ success: false, message: 'AudioContext no disponible.' });
  });

  it('reports decoding and file reading errors', async () => {
    const instances = installAudio();
    class FakeFileReader {
      result: string | null = null;
      onload: ((event: { target: FakeFileReader }) => void) | null = null;
      readAsDataURL() {
        this.result = 'data:audio/wav;base64,AAAA';
        this.onload?.({ target: this });
      }
    }
    vi.stubGlobal('FileReader', FakeFileReader);
    const { soundEffects } = await loadModule();

    const working = await soundEffects.loadCustomWavFile(makeAudioFile());
    expect(working.success).toBe(true);
    expect(instances).toHaveLength(1);

    const broken = await soundEffects.loadCustomWavFile(makeAudioFile({ fail: true }));
    expect(broken).toEqual({
      success: false,
      message: 'Error al decodificar WAV: lectura fallida',
    });

    instances[0].decodeAudioData.mockRejectedValueOnce(new Error('WAV corrupto'));
    const corrupt = await soundEffects.loadCustomWavFile(makeAudioFile());
    expect(corrupt).toEqual({
      success: false,
      message: 'Error al decodificar WAV: WAV corrupto',
    });

    instances[0].decodeAudioData.mockRejectedValueOnce({});
    const unknown = await soundEffects.loadCustomWavFile(makeAudioFile());
    expect(unknown).toEqual({
      success: false,
      message: 'Error al decodificar WAV: Formato no soportado',
    });
  });
});
