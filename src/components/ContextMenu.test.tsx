import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { THEMES } from '../utils/themes';

const theme = THEMES['cyberpunk-obsidian'];

const makeItems = (): ContextMenuItem[] => [
  { id: 'copy', label: 'Copiar', hint: 'Ctrl+C', checked: true, onSelect: vi.fn() },
  { id: 'disabled', label: 'Deshabilitado', disabled: true, onSelect: vi.fn() },
  { id: 'danger', label: 'Borrar', danger: true, separatorBefore: true, onSelect: vi.fn() },
];

const renderMenu = (items = makeItems(), overrides: Partial<React.ComponentProps<typeof ContextMenu>> = {}) => {
  const props: React.ComponentProps<typeof ContextMenu> = {
    theme,
    x: 100,
    y: 80,
    title: 'Menú de prueba',
    items,
    onClose: vi.fn(),
    ...overrides,
  };
  return { ...render(<ContextMenu {...props} />), props, items };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ContextMenu', () => {
  it('renders the title, items, hints, checked mark and separator', () => {
    const { container } = renderMenu();

    const menu = screen.getByRole('menu', { name: 'Menú de prueba' });
    expect(menu).toBeTruthy();
    expect(screen.getByText('Menú de prueba')).toBeTruthy();
    expect(screen.getByText('ESC')).toBeTruthy();
    expect(screen.getByText('Copiar')).toBeTruthy();
    expect(screen.getByText('Ctrl+C')).toBeTruthy();
    expect(screen.getByText('●')).toBeTruthy();
    expect(screen.getAllByRole('menuitem')).toHaveLength(3);
    expect((screen.getByRole('menuitem', { name: 'Deshabilitado' }) as HTMLButtonElement).disabled).toBe(true);
    expect(container.querySelector('.border-t')).toBeTruthy();
    expect(screen.getByText('Borrar').closest('button')?.style.color).toBe('rgb(248, 113, 113)');
  });

  it('selects an enabled item and closes, but ignores a disabled one', () => {
    const { items, props } = renderMenu();

    fireEvent.click(screen.getByRole('menuitem', { name: /Copiar/ }));
    expect(items[0].onSelect).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Deshabilitado' }));
    expect(items[1].onSelect).not.toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape, resize, blur, scroll and backdrop interaction', () => {
    const { props } = renderMenu();
    const onClose = vi.mocked(props.onClose);
    const backdrop = document.querySelector<HTMLElement>('.fixed.inset-0.z-\\[100\\]')!;

    fireEvent.keyDown(window, { key: 'Escape' });
    const firstCloseCalls = onClose.mock.calls.length;
    expect(firstCloseCalls).toBeGreaterThan(0);

    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onClose).toHaveBeenCalledTimes(firstCloseCalls);

    const countAfterEscape = onClose.mock.calls.length;
    fireEvent(window, new Event('resize'));
    expect(onClose).toHaveBeenCalledTimes(countAfterEscape + 1);

    const countAfterResize = onClose.mock.calls.length;
    fireEvent(window, new Event('blur'));
    expect(onClose).toHaveBeenCalledTimes(countAfterResize + 1);

    const countAfterBlur = onClose.mock.calls.length;
    fireEvent.scroll(window);
    expect(onClose).toHaveBeenCalledTimes(countAfterBlur + 1);

    const countBeforeBackdrop = onClose.mock.calls.length;
    fireEvent.pointerDown(backdrop);
    expect(onClose).toHaveBeenCalledTimes(countBeforeBackdrop + 1);

    fireEvent.contextMenu(backdrop);
    expect(onClose).toHaveBeenCalledTimes(countBeforeBackdrop + 2);
  });

  it('prevents the browser context menu on the menu itself without closing it', () => {
    const { props } = renderMenu();
    const menu = screen.getByRole('menu');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });

    menu.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('clamps the position inside the viewport and cleans up window listeners on unmount', () => {
    const innerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const innerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 });

    const { props, unmount } = renderMenu(makeItems(), { x: 900, y: 480 });
    const menu = screen.getByRole('menu');
    expect(menu.style.left).toBe('744px');
    expect(menu.style.top).toBe('360px');

    const { unmount: unmountSmall, props: smallProps } = renderMenu(makeItems(), { x: 2, y: 3 });
    const smallMenu = screen.getAllByRole('menu')[1];
    expect(smallMenu.style.left).toBe('8px');
    expect(smallMenu.style.top).toBe('8px');
    unmountSmall();

    unmount();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();
    expect(smallProps.onClose).not.toHaveBeenCalled();

    if (innerWidth) Object.defineProperty(window, 'innerWidth', innerWidth);
    if (innerHeight) Object.defineProperty(window, 'innerHeight', innerHeight);
  });
});
