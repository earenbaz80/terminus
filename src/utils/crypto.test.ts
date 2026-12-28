import { describe, expect, it, vi } from 'vitest';
import {
  computeSHA256,
  decryptAES256,
  encryptAES256,
  generateMfaSecret,
  generateTOTP,
  verifyTOTP,
} from './crypto';

describe('crypto', () => {
  it('cifra y descifra un texto con AES-256-GCM', async () => {
    const encrypted = await encryptAES256('secreto de la bóveda', 'clave-maestra');

    expect(encrypted.split('.')).toHaveLength(3);
    expect(encrypted).not.toContain('secreto');
    await expect(decryptAES256(encrypted, 'clave-maestra')).resolves.toBe('secreto de la bóveda');
  });

  it('rechaza paquetes mal formados y claves incorrectas', async () => {
    await expect(decryptAES256('sin-puntos', 'clave')).rejects.toThrow();
    await expect(decryptAES256('a.b.c', 'clave')).rejects.toThrow();

    const encrypted = await encryptAES256('mensaje', 'clave-correcta');
    await expect(decryptAES256(encrypted, 'clave-incorrecta')).rejects.toThrow();
  });

  it('calcula el SHA-256 en hexadecimal', async () => {
    await expect(computeSHA256('abc')).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('genera secretos MFA base32 de 20 caracteres', () => {
    const secret = generateMfaSecret();

    expect(secret).toHaveLength(20);
    expect(secret).toMatch(/^[A-Z2-7]{20}$/);
    expect(generateMfaSecret()).not.toBe(secret);
  });

  it('genera un TOTP de 6 dígitos con segundos restantes y lo verifica', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const secret = 'JBSWY3DPEHPK3PXP';

      const result = await generateTOTP(secret);
      expect(result.code).toMatch(/^\d{6}$/);
      expect(result.secondsRemaining).toBeGreaterThan(0);
      expect(result.secondsRemaining).toBeLessThanOrEqual(30);

      await expect(verifyTOTP(result.code, secret)).resolves.toBe(true);
      await expect(verifyTOTP(` ${result.code} `, secret)).resolves.toBe(true);
      await expect(verifyTOTP('000000', secret)).resolves.toBe(false);

      // Un código del paso anterior sigue siendo válido dentro de la ventana de +/- 1.
      const previous = await generateTOTP(secret);
      vi.setSystemTime(new Date('2026-01-01T00:00:31Z'));
      await expect(verifyTOTP(previous.code, secret)).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
