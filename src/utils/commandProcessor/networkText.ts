import { APP_VERSION } from '../version';
import { detectLanguage, extractMainContent, summarizeText } from '../reading';
import { chunkText, MAX_TRANSLATE_CHUNKS } from '../translation';
import type { CommandContext, CommandHandlerDeps, CommandHandlerResult } from './types';

/**
 * Comandos de red y texto: curl/fetch, resumir, idioma y traducir.
 * Devuelve null si el comando no es de este grupo.
 */
export async function runNetworkTextCommand(
  primaryCmd: string,
  args: string[],
  ctx: CommandContext,
  { timestamp, logActivity }: CommandHandlerDeps
): Promise<CommandHandlerResult> {
  // 4. CURL / FETCH (REAL HTTP VIA PROXY)
  if (primaryCmd === 'curl' || primaryCmd === 'fetch') {
    let method = 'GET';
    let target = '';
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-X' && args[i + 1]) {
        method = args[i + 1].toUpperCase();
        i++;
      } else if (!target && !args[i].startsWith('-')) {
        target = args[i];
      }
    }

    if (!target) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.curlUsage'),
      };
    }

    if (!target.startsWith('http://') && !target.startsWith('https://')) {
      target = `https://${target}`;
    }

    logActivity('HTTP', 'CURL', `${method} ${target}`);

    try {
      const startTime = Date.now();
      const res = await fetch(`/api/proxy?url=${encodeURIComponent(target)}`);
      const latency = Date.now() - startTime;

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'stderr',
          output: ctx.tc('out.curlRequestError', { target, message: errJson.message || res.statusText }),
        };
      }

      const data = await res.json();
      let formattedBody = data.body;
      if (data.contentType && data.contentType.includes('application/json')) {
        try {
          formattedBody = JSON.stringify(JSON.parse(data.body), null, 2);
        } catch {}
      }

      const headerDump = Object.entries(data.headers || {})
        .slice(0, 10)
        .map(([k, v]) => `  < ${k}: ${v}`)
        .join('\n');

      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        output: ctx
          .tc('out.curlConnected', {
            host: new URL(target).hostname,
            method,
            path: new URL(target).pathname || '/',
            version: APP_VERSION,
            status: data.status,
            statusText: data.statusText,
            headers: headerDump,
            size: data.sizeBytes,
            ms: latency,
            latency: data.latencyMs,
            body: formattedBody.slice(0, 3000),
            truncated: formattedBody.length > 3000 ? ctx.tc('out.curlTruncated') : '',
          })
          .trim(),
      };
    } catch (err: any) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.curlConnectionError', { target, message: err.message }),
      };
    }
  }

  // 4b. RESUMIR / SUMMARY (extractivo y local, sin enviar la página a nadie)
  if (
    primaryCmd === 'resumir' ||
    primaryCmd === 'resumen' ||
    primaryCmd === 'summarize' ||
    primaryCmd === 'summary'
  ) {
    const currentTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
    const raw = currentTab?.readerText || currentTab?.content || '';
    const sourceText = /<[a-z][\s\S]*>/i.test(raw) ? extractMainContent(raw) : raw;

    if (!currentTab || sourceText.trim().length < 120) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.noTextForSummary'),
      };
    }

    const summary = summarizeText(sourceText, 5);
    const sentenceCount = summary.split(/(?<=[.!?…])\s+/).filter(Boolean).length;

    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.summaryHeader', { count: sentenceCount, summary }),
    };
  }

  // 4c. IDIOMA / LANGUAGE DETECTION
  if (primaryCmd === 'idioma' || primaryCmd === 'lang' || primaryCmd === 'language') {
    const currentTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
    const raw = currentTab?.readerText || currentTab?.content || '';
    const sourceText = /<[a-z][\s\S]*>/i.test(raw) ? extractMainContent(raw) : raw;
    const guess = detectLanguage(sourceText);

    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.languageHeader', {
        language: guess.name,
        code: guess.code.toUpperCase(),
        confidence: Math.round(guess.confidence * 100),
      }),
    };
  }

  // 4d. TRADUCIR / TRANSLATE (el proveedor y la clave viven en el servidor)
  if (primaryCmd === 'traducir' || primaryCmd === 'translate') {
    const currentTab = ctx.tabs.find((t) => t.id === ctx.activeTabId);
    const raw = currentTab?.readerText || currentTab?.content || '';
    const sourceText = /<[a-z][\s\S]*>/i.test(raw) ? extractMainContent(raw) : raw;

    if (!currentTab || sourceText.trim().length < 40) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.translateNoText'),
      };
    }

    const guess = detectLanguage(sourceText);
    const requested = (args[0] || '').toLowerCase();
    const target = /^[a-z]{2}$/.test(requested)
      ? requested
      : guess.code === 'en'
        ? 'es'
        : 'en';
    const chunks = chunkText(sourceText, 4000).slice(0, MAX_TRANSLATE_CHUNKS);

    try {
      const parts: string[] = [];
      for (const chunk of chunks) {
        const response = await fetch('/api/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: chunk,
            source: guess.code !== 'und' ? guess.code : undefined,
            target,
          }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          text?: unknown;
          message?: string;
        };

        if (response.status === 503) {
          return {
            id: `cmd_${Date.now()}`,
            timestamp,
            type: 'stderr',
            output: ctx.tc('out.translateNotConfigured'),
          };
        }
        if (!response.ok || typeof data.text !== 'string') {
          return {
            id: `cmd_${Date.now()}`,
            timestamp,
            type: 'stderr',
            output: ctx.tc('out.translateError', {
              message: data.message || `HTTP ${response.status}`,
            }),
          };
        }
        parts.push(data.text);
      }

      const translated = parts.join(' ');
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'system',
        notice: true,
        output: ctx.tc('out.translateHeader', {
          target: target.toUpperCase(),
          chunks: parts.length,
          text: translated.slice(0, 1500),
          truncated: translated.length > 1500 ? ctx.tc('out.translateTruncated') : '',
        }),
      };
    } catch (error) {
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stderr',
        output: ctx.tc('out.translateError', {
          message: error instanceof Error ? error.message : String(error),
        }),
      };
    }
  }

  return null;
}
