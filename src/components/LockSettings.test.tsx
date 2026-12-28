import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LockSettings } from './LockSettings';
import { THEMES } from '../utils/themes';
import { translate } from '../i18n';

const storage = vi.hoisted(() => ({
  hasLockPassword: vi.fn(),
  verifyLockPassword: vi.fn(),
  setLockPassword: vi.fn(),
  clearLockPassword: vi.fn(),
  MIN_LOCK_PASSWORD_LENGTH: 8,
}));

vi.mock('../utils/lockStorage', () => storage);

const theme = THEMES['cyberpunk-obsidian'];

const renderSettings = (configured = false) => {
  storage.hasLockPassword.mockReturnValue(configured);
  const onLockNow = vi.fn();
  const utils = render(<LockSettings theme={theme} onLockNow={onLockNow} />);
  return { ...utils, onLockNow };
};

const submitForm = (container: HTMLElement) => {
  fireEvent.submit(container.querySelector('form') as HTMLFormElement);
};

beforeEach(() => {
  storage.hasLockPassword.mockReturnValue(false);
  storage.verifyLockPassword.mockResolvedValue(true);
  storage.setLockPassword.mockResolvedValue({
    salt: 's',
    hash: 'h',
    iterations: 1,
    updatedAt: 1,
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('LockSettings', () => {
  it('crea una contraseña local válida y muestra el aviso de guardada', async () => {
    const { container } = renderSettings(false);
    expect(screen.queryByLabelText(translate('es', 'settings.passwordCurrent'))).toBeNull();
    expect(container.textContent).toContain(translate('es', 'settings.passwordNone'));

    const next = container.querySelector('#lock-new') as HTMLInputElement;
    const confirm = container.querySelector('#lock-confirm') as HTMLInputElement;

    fireEvent.change(next, { target: { value: 'corta' } });
    submitForm(container);
    expect(container.textContent).toContain(translate('es', 'settings.passwordTooShort'));
    expect(storage.setLockPassword).not.toHaveBeenCalled();

    fireEvent.change(next, { target: { value: 'clave-segura' } });
    fireEvent.change(confirm, { target: { value: 'otra-clave' } });
    submitForm(container);
    expect(container.textContent).toContain(translate('es', 'settings.passwordMismatch'));
    expect(storage.setLockPassword).not.toHaveBeenCalled();

    fireEvent.change(confirm, { target: { value: 'clave-segura' } });
    submitForm(container);
    await waitFor(() =>
      expect(container.textContent).toContain(translate('es', 'settings.passwordSaved'))
    );
    expect(storage.setLockPassword).toHaveBeenCalledWith('clave-segura');
    expect(next.value).toBe('');
    expect(confirm.value).toBe('');
    expect(container.textContent).toContain(translate('es', 'settings.passwordSet'));
  });

  it('exige la contraseña actual correcta para cambiarla', async () => {
    storage.verifyLockPassword.mockResolvedValue(false);
    const { container } = renderSettings(true);
    const current = container.querySelector('#lock-current') as HTMLInputElement;
    fireEvent.change(current, { target: { value: 'incorrecta' } });
    fireEvent.change(container.querySelector('#lock-new') as HTMLInputElement, {
      target: { value: 'clave-segura' },
    });
    fireEvent.change(container.querySelector('#lock-confirm') as HTMLInputElement, {
      target: { value: 'clave-segura' },
    });

    submitForm(container);

    await waitFor(() =>
      expect(container.textContent).toContain(translate('es', 'settings.passwordWrong'))
    );
    expect(storage.verifyLockPassword).toHaveBeenCalledWith('incorrecta');
    expect(storage.setLockPassword).not.toHaveBeenCalled();
  });

  it('elimina la contraseña solo con la actual correcta', async () => {
    storage.verifyLockPassword.mockResolvedValue(false);
    const { container } = renderSettings(true);
    const remove = () => screen.getByText(translate('es', 'settings.passwordRemove'));
    fireEvent.change(container.querySelector('#lock-current') as HTMLInputElement, {
      target: { value: 'mala' },
    });
    fireEvent.click(remove());
    await waitFor(() =>
      expect(container.textContent).toContain(translate('es', 'settings.passwordWrong'))
    );
    expect(storage.clearLockPassword).not.toHaveBeenCalled();

    storage.verifyLockPassword.mockResolvedValue(true);
    fireEvent.change(container.querySelector('#lock-current') as HTMLInputElement, {
      target: { value: 'buena' },
    });
    fireEvent.click(remove());
    await waitFor(() =>
      expect(container.textContent).toContain(translate('es', 'settings.passwordRemoved'))
    );
    expect(storage.clearLockPassword).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain(translate('es', 'settings.passwordNone'));
  });

  it('bloquea ahora desde el botón de la cabecera', () => {
    const { container, onLockNow } = renderSettings(true);
    const button = container.querySelector(`[title="${translate('es', 'settings.lockNow')}"]`);
    fireEvent.click(button as HTMLElement);
    expect(onLockNow).toHaveBeenCalledTimes(1);
  });
});
