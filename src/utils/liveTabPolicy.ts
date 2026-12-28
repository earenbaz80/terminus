/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * Terminus - Command-Line Web Browser & Dev Console
 */

import type { BrowserTab } from '../types';

/**
 * Tope de pestañas web vivas: la activa más las de fondo que conservan su
 * superficie montada. Medido el 28 de diciembre de 2026 sobre la app empaquetada
 * (`release/win-unpacked/Terminus.exe`): cada pestaña viva extra suma unos
 * 37 MB privados y un proceso renderer; con 6 el peor caso queda bajo ~0,7 GB
 * privados en el escenario medido.
 */
export const MAX_LIVE_WEB_TABS = 6;

export interface DiscardedTabsInput {
  tabs: BrowserTab[];
  activeTabId: string;
  discarded: ReadonlySet<string>;
  /** Último instante (contador creciente) en que cada pestaña estuvo activa. */
  lastUsed: ReadonlyMap<string, number>;
  maxLive?: number;
}

/**
 * Calcula el conjunto de pestañas web descartadas tras un cambio de pestañas.
 *
 * Reglas:
 * - La pestaña activa nunca se descarta; si estaba descartada, vuelve a la vida.
 * - Las pestañas cerradas o que no son web salen del conjunto.
 * - Si las pestañas web vivas superan `maxLive`, se descartan las inactivas
 *   menos usadas (las de `lastUsed` más bajo; sin registro, la más antigua de
 *   la tira manda). El descarte solo desmonta la superficie: la pestaña conserva
 *   su URL, su título y su historial, y se recarga al activarla.
 */
export function reconcileDiscardedTabs({
  tabs,
  activeTabId,
  discarded,
  lastUsed,
  maxLive = MAX_LIVE_WEB_TABS,
}: DiscardedTabsInput): Set<string> {
  const webTabs = tabs.filter((tab) => tab.kind === 'web');
  const webIds = new Set(webTabs.map((tab) => tab.id));

  const next = new Set<string>();
  for (const id of discarded) {
    if (id !== activeTabId && webIds.has(id)) next.add(id);
  }

  const live = webTabs.filter((tab) => tab.id === activeTabId || !next.has(tab.id));
  const overflow = live.length - Math.max(1, maxLive);
  if (overflow <= 0) return next;

  const stripOrder = new Map(webTabs.map((tab, index) => [tab.id, index]));
  const candidates = live
    .filter((tab) => tab.id !== activeTabId)
    .sort((a, b) => {
      const usedA = lastUsed.get(a.id) ?? -1;
      const usedB = lastUsed.get(b.id) ?? -1;
      if (usedA !== usedB) return usedA - usedB;
      return (stripOrder.get(a.id) ?? 0) - (stripOrder.get(b.id) ?? 0);
    });

  for (const tab of candidates.slice(0, overflow)) next.add(tab.id);
  return next;
}

/** True si la superficie de la pestaña está desmontada a propósito. */
export function isTabDiscarded(
  tab: BrowserTab,
  activeTabId: string,
  discarded: ReadonlySet<string>
): boolean {
  return tab.kind === 'web' && tab.id !== activeTabId && discarded.has(tab.id);
}
