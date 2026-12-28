import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AutomationScriptsModal } from './AutomationScriptsModal';
import { THEMES } from '../utils/themes';
import type { UserScript } from '../types';

const sounds = vi.hoisted(() => ({
  playKeyClick: vi.fn(),
  playExecute: vi.fn(),
}));

vi.mock('../utils/soundEffects', () => ({ soundEffects: sounds }));

const theme = THEMES['cyberpunk-obsidian'];

const scripts: UserScript[] = [
  {
    id: 's1',
    name: 'Demo',
    description: 'Script de demostración',
    steps: ['help', 'ls'],
    createdAt: '2026-12-01',
    lastRun: '10:00:00',
    runCount: 2,
  },
  {
    id: 's2',
    name: 'Limpieza',
    description: 'Limpia la consola',
    steps: ['clear'],
    createdAt: '2026-12-02',
    runCount: 0,
  },
];

const renderModal = (overrides: Partial<React.ComponentProps<typeof AutomationScriptsModal>> = {}) => {
  const props: React.ComponentProps<typeof AutomationScriptsModal> = {
    theme,
    isOpen: true,
    onClose: vi.fn(),
    scripts,
    onRunScript: vi.fn(),
    onSaveScript: vi.fn(),
    onDeleteScript: vi.fn(),
    ...overrides,
  };
  return { ...render(<AutomationScriptsModal {...props} />), props };
};

describe('AutomationScriptsModal', () => {
  it('does not render anything while closed', () => {
    renderModal({ isOpen: false });

    expect(screen.queryByText('GESTOR DE SCRIPTS DE AUTOMATIZACIÓN Y MACROS')).toBeNull();
  });

  it('lists the scripts and runs the selected one', () => {
    const { props } = renderModal();

    expect(screen.getByText('GESTOR DE SCRIPTS DE AUTOMATIZACIÓN Y MACROS')).toBeTruthy();
    expect(screen.getByText('SCRIPTS (2)')).toBeTruthy();
    expect(screen.getAllByText('Demo').length).toBeGreaterThan(0);
    expect(screen.getByText('Limpieza')).toBeTruthy();
    expect(screen.getByText('SECUENCIA DE COMANDOS (2 PASOS):')).toBeTruthy();
    expect(screen.getByText(/Creado: 2026-12-01 · Última ejecución: 10:00:00/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'EJECUTAR SCRIPT EN TERMINAL' }));

    expect(props.onRunScript).toHaveBeenCalledWith(scripts[0]);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(sounds.playKeyClick).toHaveBeenCalled();
  });

  it('selects another script from the list', () => {
    renderModal();

    fireEvent.click(screen.getByText('Limpieza'));

    expect(screen.getByText('SECUENCIA DE COMANDOS (1 PASOS):')).toBeTruthy();
    expect(screen.getByText(/Creado: 2026-12-02 · Última ejecución: Nunca/)).toBeTruthy();
  });

  it('creates a script from the editor, trimming fields and skipping comments and blank lines', () => {
    const { props } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'NUEVO' }));

    const form = screen.getByRole('button', { name: 'Guardar Script' }).closest('form')!;
    const name = form.querySelectorAll<HTMLInputElement>('input[type="text"]')[0];
    const description = form.querySelectorAll<HTMLInputElement>('input[type="text"]')[1];
    const steps = form.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(name.value).toBe('Nuevo Script de Automatización');
    expect(description.value).toBe('Descripción de la tarea automatizada');

    fireEvent.change(name, { target: { value: '  Mi script  ' } });
    fireEvent.change(description, { target: { value: '  Hace cosas  ' } });
    fireEvent.change(steps, { target: { value: '# comentario\n  ls  \n\n  clear\n# otro\n' } });
    fireEvent.submit(form);

    expect(props.onSaveScript).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(props.onSaveScript).mock.calls[0][0] as UserScript;
    expect(saved.id).toMatch(/^script_\d+$/);
    expect(saved.name).toBe('Mi script');
    expect(saved.description).toBe('Hace cosas');
    expect(saved.steps).toEqual(['ls', 'clear']);
    expect(saved.runCount).toBe(0);
    expect(saved.custom).toBeUndefined();
    expect(sounds.playExecute).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Guardar Script' })).toBeNull();
  });

  it('does not save a script without a name', () => {
    const { props } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'NUEVO' }));
    const form = screen.getByRole('button', { name: 'Guardar Script' }).closest('form')!;
    const name = form.querySelector<HTMLInputElement>('input[type="text"]')!;
    fireEvent.change(name, { target: { value: '   ' } });
    fireEvent.submit(form);

    expect(props.onSaveScript).not.toHaveBeenCalled();
  });

  it('edits an existing script and keeps its identity while marking it as custom', () => {
    const { props } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const form = screen.getByRole('button', { name: 'Guardar Script' }).closest('form')!;
    const name = form.querySelectorAll<HTMLInputElement>('input[type="text"]')[0];
    const description = form.querySelectorAll<HTMLInputElement>('input[type="text"]')[1];
    const steps = form.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(name.value).toBe('Demo');
    expect(description.value).toBe('Script de demostración');
    expect(steps.value).toBe('help\nls');

    fireEvent.change(name, { target: { value: 'Demo editado' } });
    fireEvent.change(description, { target: { value: 'Nueva descripción' } });
    fireEvent.change(steps, { target: { value: 'whoami\n# no ejecutar\nls' } });
    fireEvent.submit(form);

    expect(props.onSaveScript).toHaveBeenCalledWith({
      id: 's1',
      name: 'Demo editado',
      description: 'Nueva descripción',
      steps: ['whoami', 'ls'],
      createdAt: '2026-12-01',
      runCount: 2,
      custom: true,
    });
  });

  it('cancels an edit and keeps the selected script details', () => {
    const { props } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    expect(screen.queryByRole('button', { name: 'Guardar Script' })).toBeNull();
    expect(screen.getByText('SECUENCIA DE COMANDOS (2 PASOS):')).toBeTruthy();
    expect(props.onSaveScript).not.toHaveBeenCalled();
  });

  it('deletes a script only after the confirmation and resets the selection', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { props } = renderModal();

    fireEvent.click(screen.getByTitle('Eliminar script'));
    expect(confirmSpy).toHaveBeenCalledWith('¿Eliminar script "Demo"?');
    expect(props.onDeleteScript).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(true);
    fireEvent.click(screen.getByTitle('Eliminar script'));

    expect(props.onDeleteScript).toHaveBeenCalledWith('s1');
    expect(screen.getAllByText('Demo').length).toBeGreaterThan(0);
  });

  it('shows the empty hint when there are no scripts', () => {
    renderModal({ scripts: [] });

    expect(screen.getByText('SCRIPTS (0)')).toBeTruthy();
    expect(screen.getByText('Seleccione un script de la lista o cree uno nuevo.')).toBeTruthy();
  });
});
