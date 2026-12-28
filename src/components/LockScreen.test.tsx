import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { LockScreen } from './LockScreen';
import { THEMES } from '../utils/themes';
import { LOCK_STORAGE_KEY } from '../utils/lockStorage';
import { computeSHA256 } from '../utils/crypto';
import { translate } from '../i18n';

const theme = THEMES['cyberpunk-obsidian'];
const PASSWORD = 'clave-segura-1';

/** Registro válido con una sola iteración: misma comprobación real, sin 5000 hashes por clic. */
const seedLockRecord = async () => {
  const salt = 'sal-de-prueba';
  localStorage.setItem(
    LOCK_STORAGE_KEY,
    JSON.stringify({
      salt,
      hash: await computeSHA256(`${salt}:${PASSWORD}`),
      iterations: 1,
      updatedAt: Date.now(),
    })
  );
};

describe('LockScreen', () => {
  it('rechaza una contraseña incorrecta y desbloquea con la correcta', async () => {
    await seedLockRecord();
    const onUnlock = vi.fn();
    const { container } = render(<LockScreen theme={theme} onUnlock={onUnlock} />);
    const input = container.querySelector('#terminus-lock-password') as HTMLInputElement;
    const form = container.querySelector('form') as HTMLFormElement;
    const submit = container.querySelector('button[type="submit"]') as HTMLButtonElement;

    expect(submit.disabled).toBe(true);

    fireEvent.change(input, { target: { value: 'incorrecta' } });
    fireEvent.submit(form);
    await waitFor(() =>
      expect(container.textContent).toContain(translate('es', 'lock.error'))
    );
    expect(onUnlock).not.toHaveBeenCalled();
    expect(submit.disabled).toBe(false);

    fireEvent.change(input, { target: { value: PASSWORD } });
    fireEvent.submit(form);
    await waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
    expect(input.value).toBe('');
  });

  it('ignora envíos vacíos y muestra el estado ocupado mientras verifica', async () => {
    await seedLockRecord();
    const onUnlock = vi.fn();
    const { container } = render(<LockScreen theme={theme} onUnlock={onUnlock} />);
    const input = container.querySelector('#terminus-lock-password') as HTMLInputElement;
    const form = container.querySelector('form') as HTMLFormElement;
    const submit = container.querySelector('button[type="submit"]') as HTMLButtonElement;

    fireEvent.submit(form);
    expect(onUnlock).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: PASSWORD } });
    fireEvent.submit(form);
    expect(submit.disabled).toBe(true);
    expect(submit.textContent).toContain('…');
    await waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
  });
});
