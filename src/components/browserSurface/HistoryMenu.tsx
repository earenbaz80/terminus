/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * Terminus - Command-Line Web Browser & Dev Console
 */

import React from 'react';
import type { ThemeConfig } from '../../types';
import { useI18n } from '../../i18n';
import { hostLabel } from './surfaceModel';

interface HistoryMenuProps {
  theme: ThemeConfig;
  history: string[];
  onSelect: (url: string) => void;
  onClear: () => void;
  onClose: () => void;
}

/** Menú de historial global del navegador: backdrop, cabecera, lista y limpiar. */
export const HistoryMenu: React.FC<HistoryMenuProps> = ({
  theme,
  history,
  onSelect,
  onClear,
  onClose,
}) => {
  const { t } = useI18n();
  return (
    <>
      <button
        type="button"
        aria-label={t('browser.historyClose')}
        onClick={onClose}
        className="fixed inset-0 z-40 cursor-default"
      />
      <div
        className="absolute bottom-full left-0 z-50 mb-1 w-80 max-w-[85vw] border rounded-xs font-mono text-[10px] shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
        style={{ backgroundColor: theme.cardBg, borderColor: theme.border, color: theme.text }}
        role="dialog"
        aria-label={t('browser.historyTitle')}
        data-testid="web-history-menu"
      >
        <div
          className="flex items-center justify-between border-b px-2 py-1 text-[9px] uppercase tracking-wide opacity-55"
          style={{ borderColor: theme.border }}
        >
          <span>{t('browser.historyHeading')}</span>
          <span>{t('browser.historyPages', { n: history.length })}</span>
        </div>
        {history.length === 0 ? (
          <div className="px-2 py-2 opacity-50">{t('browser.historyEmpty')}</div>
        ) : (
          <div className="max-h-56 overflow-y-auto">
            {history.slice(0, 12).map((url) => (
              <button
                key={url}
                type="button"
                onClick={() => onSelect(url)}
                className="block w-full border-b px-2 py-1.5 text-left last:border-b-0 hover:bg-white/10"
                style={{ borderColor: theme.border }}
                title={url}
              >
                <span className="block truncate font-bold">{hostLabel(url)}</span>
                <span className="block truncate text-[9px] opacity-50">{url}</span>
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={onClear}
          disabled={history.length === 0}
          className="w-full border-t px-2 py-1 text-left hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-30"
          style={{ borderColor: theme.border, color: theme.accent }}
        >
          {t('browser.historyClear')}
        </button>
      </div>
    </>
  );
};
