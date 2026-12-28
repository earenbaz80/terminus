import { COMMAND_DOCS } from '../../components/HelpModal';
import { localizeCommandDocs } from '../../i18n/commandDocs';
import type { CommandContext, TerminalLogEntry } from './types';

export function getCategoryHelp(rawCategory: string, ctx: CommandContext): TerminalLogEntry | null {
  const timestamp = new Date().toLocaleTimeString();
  const cat = rawCategory.toLowerCase().trim();

  let targetCategory: string | null = null;
  if (['red', 'net', 'network', 'redes'].includes(cat)) targetCategory = 'red';
  else if (['sistema', 'sys', 'system', 'os', 'shell'].includes(cat)) targetCategory = 'sistema';
  else if (['navegacion', 'navegación', 'nav', 'web', 'browser'].includes(cat)) targetCategory = 'navegación';
  else if (['seguridad', 'sec', 'security', 'crypto'].includes(cat)) targetCategory = 'seguridad';
  else if (['automatizacion', 'automatización', 'auto', 'scripts', 'scripting'].includes(cat)) targetCategory = 'automatización';

  if (!targetCategory) return null;

  const docs = localizeCommandDocs(ctx.locale, COMMAND_DOCS).filter(
    (d) => d.category === targetCategory
  );
  if (docs.length === 0) return null;

  const header = ctx.tc('out.helpCategoryHeader', {
    category: targetCategory.toUpperCase(),
    count: docs.length,
  });
  const body = docs
    .map((d) => {
      const examplesStr = d.examples.map((ex) => ctx.tc('out.helpExample', { code: ex.code, description: ex.description })).join('\n');
      return ctx.tc('out.helpDocEntry', {
        command: d.command,
        summary: d.summary,
        syntax: d.syntax,
        description: d.description,
        examples: examplesStr,
      });
    })
    .join('\n\n');

  return {
    id: `help_cat_${Date.now()}`,
    timestamp,
    type: 'stdout',
    output: `${header}\n\n${body}\n\n${ctx.tc('out.helpCategoryHint')}`,
  };
}

export function getSpecificHelp(cmd: string, ctx: CommandContext): TerminalLogEntry {
  const timestamp = new Date().toLocaleTimeString();
  const c = cmd.toLowerCase().trim();

  const found = localizeCommandDocs(ctx.locale, COMMAND_DOCS).find(
    (d) => d.command.toLowerCase().split(/[\s/]+/)[0] === c || d.command.toLowerCase().includes(c)
  );

  if (found) {
    const examplesStr = found.examples.map((ex) => ctx.tc('out.helpExampleShort', { code: ex.code, description: ex.description })).join('\n');
    return {
      id: `help_${Date.now()}`,
      timestamp,
      type: 'stdout',
      output: [
        ctx.tc('out.helpCommandHeader', {
          command: found.command.toUpperCase(),
          category: found.category.toUpperCase(),
        }),
        ctx.tc('out.helpSyntaxLine', { value: found.syntax }),
        ctx.tc('out.helpSummaryLine', { value: found.summary }),
        ctx.tc('out.helpDetailLine', { value: found.description }),
        '',
        ctx.tc('out.helpExamplesTitle'),
        examplesStr,
      ].join('\n'),
    };
  }

  return {
    id: `help_${Date.now()}`,
    timestamp,
    type: 'stdout',
    output: ctx.tc('out.helpNotFound', { cmd }),
  };
}
