// `whoami` and `forget` (spec 6.1): what is stored about this machine, and how to erase it.
import { RETENTION_DAYS } from '@keeprate/protocol';
import { callApi, rejection } from '../api';
import type { Args } from '../args';
import type { Context } from '../context';
import { CliError, EXIT } from '../errors';
import { deleteIdentity, readIdentity } from '../identity';
import { requireApi } from '../origins';
import { locations } from '../paths';
import { displayPath, terminalJson } from '../terminal';

const DAMAGED =
  'The KeepRate identity file is damaged. To remove it run: npx keeprate-cli forget --local-only';
const UNREACHABLE = 'Could not reach the server. Try again later.';

export async function whoamiCommand(context: Context, args: Args): Promise<number> {
  const { identityFile, home } = locations(context.io.env, context.io.platform);
  const stored = await readIdentity(identityFile);
  if (stored.kind === 'damaged') throw new CliError(EXIT.unexpected, DAMAGED);
  if (stored.kind === 'none') {
    context.print(
      'No KeepRate identity on this machine: nothing has been shared from here (or you ran "forget").',
    );
    if (args.remote) context.print('There is nothing to look up, so nothing was sent.');
    return EXIT.ok;
  }
  const { identity } = stored;
  if (!args.remote) {
    context.print(`KeepRate identity created ${identity.createdAt.slice(0, 10)}.`);
    if (identity.contributor !== undefined) context.print(`Contributor #${identity.contributor}.`);
    context.print(`Stored in ${displayPath(identityFile, home)}. Nothing was contacted.`);
    context.print('To see what the server stores: npx keeprate-cli whoami --remote');
    return EXIT.ok;
  }

  requireApi(context.endpoints);
  const reply = await callApi(context, 'GET', identity.secret);
  if (reply.kind === 'not_found') {
    context.print('The server has nothing stored for this identity.');
    return EXIT.ok;
  }
  if (reply.kind === 'rejected') throw new CliError(EXIT.rejected, rejection(reply));
  if (reply.kind === 'busy' || !reply.body?.snapshot) throw new CliError(EXIT.unavailable, UNREACHABLE);
  context.print('This is exactly what the server stores for you:');
  context.print(terminalJson(reply.body.snapshot));
  return EXIT.ok;
}

export async function forgetCommand(context: Context, args: Args): Promise<number> {
  const { identityFile } = locations(context.io.env, context.io.platform);
  const stored = await readIdentity(identityFile);
  if (stored.kind === 'none') {
    context.print('Nothing to forget: there is no KeepRate identity on this machine.');
    return EXIT.ok;
  }
  const remove = async () => {
    try {
      await deleteIdentity(identityFile);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? 'error';
      throw new CliError(EXIT.unexpected, `Could not delete the local identity file (${code}).`);
    }
  };

  if (args.localOnly) {
    await remove();
    context.print('The local identity was deleted.');
    context.warn(
      `WARNING: nothing was deleted on the server. You can no longer change or delete a copy there; it expires after ${RETENTION_DAYS} days.`,
    );
    return EXIT.ok;
  }
  if (stored.kind === 'damaged') throw new CliError(EXIT.unexpected, DAMAGED);

  // SR-35: the local identity goes only after the server has confirmed.
  requireApi(context.endpoints);
  const reply = await callApi(context, 'DELETE', stored.identity.secret);
  const kept = 'Your local identity was kept, so you can try again.';
  if (reply.kind === 'rejected') throw new CliError(EXIT.rejected, `${rejection(reply)} ${kept}`);
  if (reply.kind === 'busy') {
    throw new CliError(EXIT.unavailable, `Could not confirm that the server deleted your data. ${kept}`);
  }
  await remove();
  context.print(
    reply.kind === 'ok'
      ? 'Deleted: your snapshot on the server and the local identity.'
      : 'The server had nothing stored for you. The local identity was deleted.',
  );
  return EXIT.ok;
}
