// `keeprate privacy`: the promise (spec 12.1, verbatim) and the data inventory (12.2). No network.
import type { Context } from '../context';
import {
  COMMAND_NOTE,
  DATA_INVENTORY,
  DATA_READ,
  FOOTER_DISCLAIMER,
  PRIVACY_NOTES,
  PRIVACY_PROMISE,
} from '../copy';
import { EXIT } from '../errors';
import { locations } from '../paths';
import { displayPath } from '../terminal';

export function privacyCommand(context: Context): number {
  const { identityFile, cacheDir, home } = locations(context.io.env, context.io.platform);
  const heading = (title: string) => context.print(`\n${context.paint.bold(title)}`);

  context.print(context.paint.bold('The KeepRate privacy promise'));
  for (const paragraph of PRIVACY_PROMISE) context.print(`\n${paragraph}`);
  context.print(`\n${context.paint.dim(COMMAND_NOTE)}`);

  heading('Also worth knowing');
  for (const note of PRIVACY_NOTES) context.print(`\n  ${note}`);

  heading('What is read on your machine (read only)');
  for (const [source, use] of DATA_READ) context.print(`\n  ${source}\n    ${use}`);

  heading('What is kept, where and for how long');
  for (const [data, where, retention, purpose] of DATA_INVENTORY) {
    context.print(`\n  ${data}\n    where: ${where}\n    kept: ${retention}\n    why: ${purpose}`);
  }

  heading('Files this tool writes');
  context.print(`  ${displayPath(identityFile, home)}  (only after "share")`);
  context.print(`  ${displayPath(cacheDir, home)}/  (signed public data, only for "share")`);
  context.print('  a file you name with --html');
  context.print(`\n${FOOTER_DISCLAIMER}`);
  return EXIT.ok;
}
