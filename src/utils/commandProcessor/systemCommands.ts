import { computeSHA256 } from '../crypto';
import type { CommandContext, CommandHandlerDeps, CommandHandlerResult } from './types';

/**
 * Comandos de sistema y utilidades: monitor, red simulada, extensiones y
 * utilidades integradas (json, base64, hash, dns, speedtest, scrape).
 * Devuelve null si el comando no es de este grupo.
 */
export async function runSystemCommand(
  primaryCmd: string,
  args: string[],
  ctx: CommandContext,
  { timestamp, logActivity }: CommandHandlerDeps
): Promise<CommandHandlerResult> {
  // 13. TOP / PS / GET-PROCESS (MS-DOS RESOURCE MONITOR)
  if (primaryCmd === 'top' || primaryCmd === 'ps' || primaryCmd === 'get-process' || primaryCmd === 'tasklist') {
    ctx.openMonitor();
    logActivity('SYS', 'MONITOR', ctx.tc('out.monitorLaunched'));
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'system',
      output: ctx.tc('out.monitorDeployed'),
    };
  }

  // 14. IPCONFIG / IFCONFIG / PING
  if (primaryCmd === 'ipconfig' || primaryCmd === 'ifconfig') {
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: `
Configuración IP de Terminus:

Adaptador Ethernet eth0 [Túnel AES-256]:
   Sufijo DNS específico para la conexión: local.lan
   Vínculo: dirección IPv6 . . . . . : fe80::50c3:41ff:fe1e:8a12%12
   Dirección IPv4. . . . . . . . . . : 192.168.1.105
   Máscara de subred . . . . . . . . : 255.255.255.0
   Puerta de enlace predeterminada . : 192.168.1.1
   Cifrado de túnel: AES-256-GCM Hardware Accelerated
   Servidores DNS. . . . . . . . . . : 1.1.1.1, 8.8.8.8
      `.trim(),
    };
  }

  if (primaryCmd === 'ping' || primaryCmd === 'test-connection') {
    const host = args[0] || '1.1.1.1';
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: `
Haciendo ping a ${host} con 32 bytes de datos:
Respuesta desde ${host}: bytes=32 tiempo=18ms TTL=58
Respuesta desde ${host}: bytes=32 tiempo=16ms TTL=58
Respuesta desde ${host}: bytes=32 tiempo=21ms TTL=58
Respuesta desde ${host}: bytes=32 tiempo=17ms TTL=58

Estadísticas de ping para ${host}:
    Paquetes: enviados = 4, recibidos = 4, perdidos = 0 (0% perdidos),
Tiempos aproximados de ida y vuelta en milisegundos:
    Mínimo = 16ms, Máximo = 21ms, Media = 18ms
      `.trim(),
    };
  }

  // 15. EXTENSIONS RUNNER: ext list, ext install, json-pretty, scrape, dns, base64, hash, speedtest
  if (primaryCmd === 'ext') {
    const sub = (args[0] || 'list').toLowerCase();
    if (sub === 'list') {
      ctx.openExtensions();
      const list = ctx.extensions
        .map(
          (e) =>
            `  [${e.installed ? ctx.tc('out.extActive') : ctx.tc('out.extInactive')}] ${e.name} v${e.version} (${e.author})`
        )
        .join('\n');
      return {
        id: `cmd_${Date.now()}`,
        timestamp,
        type: 'stdout',
        output: ctx.tc('out.extList', { list }),
      };
    }
    if (sub === 'install') {
      const name = args[1];
      if (!name) return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.extInstallUsage') };
      ctx.setExtensions((prev) =>
        prev.map((e) => (e.id === name || e.name.toLowerCase().includes(name.toLowerCase()) ? { ...e, installed: true } : e))
      );
      return { id: `cmd_${Date.now()}`, timestamp, type: 'system', output: `${ctx.tc('out.extActivated', { name })}` };
    }
  }

  // Built-in extension: JSON PRETTY
  if (primaryCmd === 'json-pretty' || primaryCmd === 'jq') {
    const raw = args.join(' ');
    if (!raw) return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.jsonPrettyUsage') };
    try {
      const parsed = JSON.parse(raw);
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stdout', output: JSON.stringify(parsed, null, 2) };
    } catch (err: any) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.jsonSyntaxError', { message: err.message }) };
    }
  }

  // Built-in extension: BASE64
  if (primaryCmd === 'base64') {
    if (args[0] === '-e' && args[1]) {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stdout', output: btoa(args.slice(1).join(' ')) };
    }
    if (args[0] === '-d' && args[1]) {
      try {
        return { id: `cmd_${Date.now()}`, timestamp, type: 'stdout', output: atob(args[1]) };
      } catch {
        return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.base64Invalid') };
      }
    }
    return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.base64Usage') };
  }

  // Built-in extension: HASH (SHA-256)
  if (primaryCmd === 'hash' || primaryCmd === 'sha256') {
    const text = args.join(' ');
    if (!text) return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.hashUsage') };
    const hashVal = await computeSHA256(text);
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: `SHA-256("${text}") =\n${hashVal}`,
    };
  }

  // Built-in extension: DNS
  if (primaryCmd === 'dns') {
    const host = args[0];
    if (!host) return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.dnsUsage') };
    try {
      const res = await fetch(`/api/dns?host=${encodeURIComponent(host)}`);
      if (res.ok) {
        const data = await res.json();
        const records = (data.records || []).map((r: any) => `  A/AAAA: ${r.address} (Familia IPv${r.family})`).join('\n');
        return {
          id: `cmd_${Date.now()}`,
          timestamp,
          type: 'stdout',
          output: ctx.tc('out.dnsHeader', {
            host: data.host,
            ms: data.latencyMs,
            records: records || ctx.tc('out.dnsNoRecords'),
            timestamp: data.timestamp,
          }),
        };
      }
    } catch {}
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: ctx.tc('out.dnsFallback', { host }),
    };
  }

  // Built-in extension: SPEEDTEST
  if (primaryCmd === 'speedtest') {
    logActivity('HTTP', 'NETWORK', ctx.tc('out.speedtestLog'));
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: ctx.tc('out.speedtest').trim(),
    };
  }

  // Built-in extension: SCRAPE
  if (primaryCmd === 'scrape') {
    const target = args[0] || ctx.tabs.find((t) => t.id === ctx.activeTabId)?.url;
    if (!target || target === 'about:blank') {
      return { id: `cmd_${Date.now()}`, timestamp, type: 'stderr', output: ctx.tc('out.scrapeUsage') };
    }
    return {
      id: `cmd_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: ctx.tc('out.scrape', { url: target }).trim(),
    };
  }

  return null;
}
