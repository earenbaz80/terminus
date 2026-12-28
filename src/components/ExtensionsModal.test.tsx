import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ExtensionsModal } from './ExtensionsModal';
import { THEMES } from '../utils/themes';
import type { ExtensionManifest } from '../types';

const sounds = vi.hoisted(() => ({
  playKeyClick: vi.fn(),
  playExecute: vi.fn(),
}));

vi.mock('../utils/soundEffects', () => ({ soundEffects: sounds }));

const theme = THEMES['cyberpunk-obsidian'];

const extensions: ExtensionManifest[] = [
  {
    id: 'json-pretty',
    name: 'JSON Pretty',
    version: '1.0.0',
    description: 'Original description',
    author: 'Terminus',
    installed: true,
    commands: [
      {
        name: 'json-pretty',
        description: 'Original command',
        usage: 'json-pretty <archivo>',
      },
    ],
  },
  {
    id: 'custom-tool',
    name: 'Custom Tool',
    version: '2.1.0',
    description: 'Herramienta propia',
    author: 'Dev',
    installed: false,
    commands: [
      {
        name: 'mytool',
        description: 'Ejecuta analisis',
        usage: 'mytool <target>',
      },
      {
        name: 'mytool-extra',
        description: 'Otra orden',
        usage: 'mytool-extra',
      },
    ],
  },
];

const renderModal = (overrides: Partial<React.ComponentProps<typeof ExtensionsModal>> = {}) => {
  const props: React.ComponentProps<typeof ExtensionsModal> = {
    theme,
    isOpen: true,
    onClose: vi.fn(),
    extensions,
    onToggleExtension: vi.fn(),
    onRunCommandInTerminal: vi.fn(),
    ...overrides,
  };
  return { ...render(<ExtensionsModal {...props} />), props };
};

describe('ExtensionsModal', () => {
  it('does not render anything while closed', () => {
    renderModal({ isOpen: false });

    expect(screen.queryByText('ECOSISTEMA DE EXTENSIONES DE CONSOLA (CLI EXTENSIONS API)')).toBeNull();
  });

  it('shows the extension list, the enabled count and the selected extension details', () => {
    renderModal();

    expect(screen.getByText('ECOSISTEMA DE EXTENSIONES DE CONSOLA (CLI EXTENSIONS API)')).toBeTruthy();
    expect(screen.getByText('1 de 2 extensiones habilitadas')).toBeTruthy();
    expect(screen.getAllByText('JSON Pretty').length).toBeGreaterThan(0);
    expect(screen.getByText('Custom Tool')).toBeTruthy();
    expect(screen.getByText('ACTIVA')).toBeTruthy();
    expect(screen.getByText('INACTIVA')).toBeTruthy();
    expect(screen.getByText(/Versión 1\.0\.0 · Autor: Terminus/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Deshabilitar Extensión' })).toBeTruthy();
    expect(screen.getByText('json-pretty')).toBeTruthy();
  });

  it('selects another extension, toggles it and runs its commands', () => {
    const { props } = renderModal();

    fireEvent.click(screen.getByText('Custom Tool'));

    expect(screen.getByText(/Versión 2\.1\.0 · Autor: Dev/)).toBeTruthy();
    const enable = screen.getByRole('button', { name: 'Habilitar Extensión' });
    expect(enable).toBeTruthy();

    fireEvent.click(enable);
    expect(props.onToggleExtension).toHaveBeenCalledWith('custom-tool');

    const tryButtons = screen.getAllByRole('button', { name: 'PROBAR EN CONSOLA' });
    expect(tryButtons).toHaveLength(2);
    fireEvent.click(tryButtons[0]);

    expect(props.onRunCommandInTerminal).toHaveBeenCalledWith('mytool <target>');
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(sounds.playKeyClick).toHaveBeenCalled();
  });

  it('switches between the catalog and the developer API documentation', () => {
    renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Ver API para Desarrolladores' }));

    expect(screen.getByText('ESPECIFICACIÓN DE API PARA EXTENSIONES DE TERCEROS')).toBeTruthy();
    expect(screen.getByText(/ext install/)).toBeTruthy();
    expect(screen.queryByText('Custom Tool')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Ver Catálogo de Extensiones' }));

    expect(screen.getByText('Custom Tool')).toBeTruthy();
    expect(screen.queryByText('ESPECIFICACIÓN DE API PARA EXTENSIONES DE TERCEROS')).toBeNull();
  });

  it('closes from the title bar and from the footer', () => {
    const { props } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: '[X]' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Listo' }));
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  it('shows the empty-selection hint when there are no extensions', () => {
    renderModal({ extensions: [] });

    expect(screen.getByText('0 de 0 extensiones habilitadas')).toBeTruthy();
    expect(screen.getByText('Seleccione una extensión.')).toBeTruthy();
  });
});
