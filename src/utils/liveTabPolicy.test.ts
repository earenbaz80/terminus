import { describe, expect, it } from 'vitest';
import type { BrowserTab } from '../types';
import {
  MAX_LIVE_WEB_TABS,
  isTabDiscarded,
  reconcileDiscardedTabs,
} from './liveTabPolicy';

const tab = (id: string, kind: BrowserTab['kind'] = 'web'): BrowserTab => ({
  id,
  kind,
  title: id,
  url: `https://${id}.test/`,
  displayUrl: `https://${id}.test/`,
  isLoading: false,
  content: '',
  history: [`https://${id}.test/`],
  historyIndex: 0,
});

const tabsOf = (...ids: string[]) => ids.map((id) => tab(id));

describe('política de pestañas vivas', () => {
  it('no descarta nada mientras no se supera el tope', () => {
    const tabs = tabsOf('a', 'b', 'c', 'd', 'e', 'f');
    const next = reconcileDiscardedTabs({
      tabs,
      activeTabId: 'a',
      discarded: new Set(),
      lastUsed: new Map(),
    });
    expect(MAX_LIVE_WEB_TABS).toBe(6);
    expect([...next]).toEqual([]);
  });

  it('descarta las inactivas menos usadas hasta dejar el tope, sin tocar la activa', () => {
    const tabs = tabsOf('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h');
    const lastUsed = new Map(tabs.map((entry, index) => [entry.id, index + 1]));
    const next = reconcileDiscardedTabs({
      tabs,
      activeTabId: 'h',
      discarded: new Set(),
      lastUsed,
    });
    expect([...next].sort()).toEqual(['a', 'b']);
  });

  it('elige por último uso aunque el orden de la tira sea otro', () => {
    const tabs = tabsOf('a', 'b', 'c', 'd');
    const lastUsed = new Map([
      ['a', 5],
      ['b', 7],
      ['c', 10],
      ['d', 20],
    ]);
    const next = reconcileDiscardedTabs({
      tabs,
      activeTabId: 'd',
      discarded: new Set(),
      lastUsed,
      maxLive: 3,
    });
    expect([...next]).toEqual(['a']);
  });

  it('revive la pestaña descartada cuando vuelve a estar activa', () => {
    const tabs = tabsOf('a', 'b', 'c');
    const next = reconcileDiscardedTabs({
      tabs,
      activeTabId: 'b',
      discarded: new Set(['a', 'b']),
      lastUsed: new Map([
        ['a', 1],
        ['b', 2],
        ['c', 3],
      ]),
    });
    expect([...next]).toEqual(['a']);
  });

  it('quita del conjunto las pestañas cerradas y las de terminal', () => {
    const tabs = [tab('a'), tab('b'), tab('term', 'terminal')];
    const next = reconcileDiscardedTabs({
      tabs,
      activeTabId: 'a',
      discarded: new Set(['b', 'term', 'cerrada']),
      lastUsed: new Map(),
    });
    expect([...next]).toEqual(['b']);
  });

  it('una pestaña ya descartada no cuenta como viva y vuelve a descontar si hace falta', () => {
    const tabs = tabsOf('a', 'b', 'c', 'd', 'e', 'f', 'g');
    const lastUsed = new Map(tabs.map((entry, index) => [entry.id, index + 1]));
    const withOne = reconcileDiscardedTabs({
      tabs,
      activeTabId: 'g',
      discarded: new Set(['a']),
      lastUsed,
    });
    expect([...withOne]).toEqual(['a']);

    const tabsEight = tabsOf('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h');
    const lastUsedEight = new Map(tabsEight.map((entry, index) => [entry.id, index + 1]));
    const withTwo = reconcileDiscardedTabs({
      tabs: tabsEight,
      activeTabId: 'h',
      discarded: new Set(['a']),
      lastUsed: lastUsedEight,
    });
    expect([...withTwo].sort()).toEqual(['a', 'b']);
  });

  it('sin registro de uso desempata por el orden de la tira (la más antigua primero)', () => {
    const tabs = tabsOf('a', 'b', 'c', 'd');
    const next = reconcileDiscardedTabs({
      tabs,
      activeTabId: 'd',
      discarded: new Set(),
      lastUsed: new Map([['b', 9]]),
      maxLive: 2,
    });
    // a y c no tienen registro y b sí: cae primero a y luego c.
    expect([...next].sort()).toEqual(['a', 'c']);
  });

  it('isTabDiscarded solo marca superficies web de fondo descartadas', () => {
    const discarded = new Set(['a', 'term']);
    expect(isTabDiscarded(tab('a'), 'b', discarded)).toBe(true);
    expect(isTabDiscarded(tab('a'), 'a', discarded)).toBe(false);
    expect(isTabDiscarded(tab('term', 'terminal'), 'b', discarded)).toBe(false);
    expect(isTabDiscarded(tab('b'), 'b', discarded)).toBe(false);
  });
});
