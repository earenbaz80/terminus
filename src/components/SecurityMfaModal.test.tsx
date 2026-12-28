import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SecurityMfaModal } from './SecurityMfaModal';
import { THEMES } from '../utils/themes';
import { translate } from '../i18n';
import type { SecurityState } from '../types';

const encryptMock = vi.hoisted(() => vi.fn());
const generateTotpMock = vi.hoisted(() => vi.fn());
const actuals = vi.hoisted(() => ({
  encrypt: null as null | ((text: string, key: string) => Promise<string>),
  totp: null as null | ((secret: string, step?: number) => Promise<{ code: string; secondsRemaining: number }>),
}));

vi.mock('../utils/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/crypto')>();
  actuals.encrypt = actual.encryptAES256;
  actuals.totp = actual.generateTOTP;
  return {
    ...actual,
    encryptAES256: (...args: Parameters<typeof actual.encryptAES256>) => encryptMock(...args),
    generateTOTP: (...args: Parameters<typeof actual.generateTOTP>) => generateTotpMock(...args),
  };
});

const theme = THEMES['cyberpunk-obsidian'];
const MFA_SECRET = 'JBSWY3DPEHPK3PXP';

const makeSecurity = (overrides: Partial<SecurityState> = {}): SecurityState =>
  ({
    mfaEnabled: false,
    mfaVerified: false,
    mfaSecret: MFA_SECRET,
    vaultLocked: true,
    integrityChecksum: 'abc123',
    lastBackup: '',
    ...overrides,
  }) as SecurityState;

const renderModal = (overrides: {
  isOpen?: boolean;
  security?: Partial<SecurityState>;
} = {}) => {
  const onClose = vi.fn();
  const onUpdateSecurity = vi.fn();
  const onSyncPush = vi.fn(async () => ({ success: true, message: 'subido' }));
  const onSyncPull = vi.fn(async () => ({ success: true, message: 'bajado' }));
  const utils = render(
    <SecurityMfaModal
      theme={theme}
      isOpen={overrides.isOpen ?? true}
      onClose={onClose}
      security={makeSecurity(overrides.security)}
      onUpdateSecurity={onUpdateSecurity}
      onSyncPush={onSyncPush}
      onSyncPull={onSyncPull}
    />
  );
  return { ...utils, onClose, onUpdateSecurity, onSyncPush, onSyncPull };
};

beforeEach(() => {
  encryptMock.mockImplementation((text: string, key: string) => actuals.encrypt!(text, key));
  generateTotpMock.mockImplementation((secret: string, step?: number) => actuals.totp!(secret, step));
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (navigator as any).clipboard;
});

describe('SecurityMfaModal', () => {
  it('no pinta nada cerrado y permite cerrar desde [X] y desde el pie', () => {
    const closed = render(
      <SecurityMfaModal
        theme={theme}
        isOpen={false}
        onClose={vi.fn()}
        security={makeSecurity()}
        onUpdateSecurity={vi.fn()}
        onSyncPush={vi.fn()}
        onSyncPull={vi.fn()}
      />
    );
    expect(closed.container.innerHTML).toBe('');
    closed.unmount();

    const { onClose } = renderModal();
    fireEvent.click(screen.getByText('[X]'));
    fireEvent.click(screen.getByText(translate('es', 'common.close')));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('muestra el checksum y alterna el bloqueo de la bóveda', () => {
    const { onUpdateSecurity } = renderModal();
    expect(screen.getByText('abc123')).toBeTruthy();

    fireEvent.click(screen.getByText(translate('es', 'modal.security.unlockVault')));

    expect(onUpdateSecurity).toHaveBeenCalledWith(expect.objectContaining({ vaultLocked: false }));
  });

  it('prueba el cifrado real AES-256-GCM y muestra el texto descifrado', async () => {
    const { container } = renderModal();

    fireEvent.click(screen.getByText(translate('es', 'modal.security.encryptAction')));

    await waitFor(
      () =>
        expect(container.textContent).toContain(
          translate('es', 'modal.security.decryptedOk', {
            text: 'Mensaje ultra secreto en terminal',
          })
        ),
      { timeout: 5000 }
    );
    expect(encryptMock).toHaveBeenCalledWith(
      'Mensaje ultra secreto en terminal',
      'master-termpass-2026'
    );
    expect(container.textContent).toContain(translate('es', 'modal.security.packet'));
  });

  it('muestra el error de cifrado si el paquete no se puede descifrar', async () => {
    encryptMock.mockRejectedValueOnce(new Error('clave inválida'));
    const { container } = renderModal();

    fireEvent.click(screen.getByText(translate('es', 'modal.security.encryptAction')));

    await waitFor(() =>
      expect(container.textContent).toContain(
        translate('es', 'modal.security.encryptError', { message: 'clave inválida' })
      )
    );
  });

  it('genera el TOTP, copia el secreto y valida códigos correctos e incorrectos', async () => {
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
    const { container, onUpdateSecurity } = renderModal();

    fireEvent.click(screen.getByText(translate('es', 'modal.security.tabMfa')));
    expect(screen.getByText(MFA_SECRET)).toBeTruthy();
    await waitFor(() => expect(container.textContent).toMatch(/GENERADO:\s*\d{6}/), { timeout: 5000 });

    fireEvent.click(screen.getByTitle(translate('es', 'modal.security.copySecret')));
    expect(clipboard.writeText).toHaveBeenCalledWith(MFA_SECRET);

    const input = container.querySelector('input[placeholder="000000"]') as HTMLInputElement;
    const validate = () => screen.getByText(translate('es', 'modal.security.validate'));

    fireEvent.click(validate());
    expect(container.textContent).toContain(translate('es', 'modal.security.codeRequired'));

    fireEvent.change(input, { target: { value: '000000' } });
    fireEvent.click(validate());
    await waitFor(() =>
      expect(container.textContent).toContain(translate('es', 'modal.security.wrongToken'))
    );
    expect(onUpdateSecurity).not.toHaveBeenCalled();

    const { code } = await actuals.totp!(MFA_SECRET);
    fireEvent.change(input, { target: { value: code } });
    fireEvent.click(validate());
    await waitFor(() =>
      expect(container.textContent).toContain(translate('es', 'modal.security.verified'))
    );
    expect(onUpdateSecurity).toHaveBeenCalledWith(
      expect.objectContaining({ mfaVerified: true, mfaEnabled: true })
    );
  });

  it('registra el fallo del generador TOTP sin romper el modal', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    generateTotpMock.mockRejectedValueOnce(new Error('sin entropía'));
    renderModal();
    fireEvent.click(screen.getByText(translate('es', 'modal.security.tabMfa')));

    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(screen.getByText('------')).toBeTruthy();
  });

  it('sincroniza: subida correcta y fallida, y traída con MFA', async () => {
    const { container, onSyncPush, onSyncPull } = renderModal({
      security: { mfaEnabled: true, lastBackup: '2026-12-01' },
    });
    fireEvent.click(screen.getByText(translate('es', 'modal.security.tabSync')));
    expect(container.textContent).toContain('2026-12-01');

    fireEvent.click(screen.getByText(translate('es', 'modal.security.syncNow')));
    await waitFor(() =>
      expect(container.textContent).toContain(
        translate('es', 'modal.security.syncOk', { message: 'subido' })
      )
    );
    expect(onSyncPush).toHaveBeenCalledWith('master-termpass-2026');

    onSyncPush.mockResolvedValueOnce({ success: false, message: 'fallo de red' });
    fireEvent.click(screen.getByText(translate('es', 'modal.security.syncNow')));
    await waitFor(() =>
      expect(container.textContent).toContain(
        translate('es', 'modal.security.syncError', { message: 'fallo de red' })
      )
    );

    fireEvent.click(screen.getByText(translate('es', 'modal.security.pullAction')));
    expect(container.textContent).toContain(translate('es', 'modal.security.pullNeedsMfa'));
    expect(onSyncPull).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText(translate('es', 'modal.security.tabMfa')));
    const input = container.querySelector('input[placeholder="000000"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByText(translate('es', 'modal.security.tabSync')));

    fireEvent.click(screen.getByText(translate('es', 'modal.security.pullAction')));
    await waitFor(() =>
      expect(container.textContent).toContain(
        translate('es', 'modal.security.pullOk', { message: 'bajado' })
      )
    );
    expect(onSyncPull).toHaveBeenCalledWith('master-termpass-2026', '123456');

    onSyncPull.mockResolvedValueOnce({ success: false, message: 'clave mala' });
    fireEvent.click(screen.getByText(translate('es', 'modal.security.pullAction')));
    await waitFor(() =>
      expect(container.textContent).toContain(
        translate('es', 'modal.security.pullError', { message: 'clave mala' })
      )
    );
  });

  it('permite traer la copia sin código MFA si la cuenta no usa MFA', async () => {
    const { onSyncPull } = renderModal({ security: { mfaEnabled: false } });
    fireEvent.click(screen.getByText(translate('es', 'modal.security.tabSync')));
    fireEvent.click(screen.getByText(translate('es', 'modal.security.pullAction')));
    await waitFor(() => expect(onSyncPull).toHaveBeenCalledWith('master-termpass-2026', ''));
  });
});
