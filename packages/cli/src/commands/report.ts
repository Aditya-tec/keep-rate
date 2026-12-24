// `keeprate` / `keeprate report`: the local report. No network (SR-01).
import path from 'node:path';
import { buildReceipt, toPublicReport } from '@keeprate/core';
import { receiptUrl } from '@keeprate/protocol';
import { analyzeHome, noDataError } from '../analysis';
import type { Args } from '../args';
import type { Context } from '../context';
import { EXIT } from '../errors';
import { receiptHtml, writeReceipt } from '../html';
import { readIdentity } from '../identity';
import { openReceipt } from '../open';
import { locations, userPath } from '../paths';
import { renderReport } from '../render';
import { displayPath } from '../terminal';

/** The contributor number from our own identity file, if this machine has shared before. */
async function contributorNumber(context: Context): Promise<number | undefined> {
  try {
    const stored = await readIdentity(locations(context.io.env, context.io.platform).identityFile);
    return stored.kind === 'ok' ? stored.identity.contributor : undefined;
  } catch {
    return undefined;
  }
}

export async function reportCommand(context: Context, args: Args): Promise<number> {
  const { io, endpoints } = context;
  const analysis = await analyzeHome(context, args, args.window);
  const report = toPublicReport(analysis);
  const link =
    args.noReceipt || analysis.noData
      ? null
      : receiptUrl(endpoints.site, buildReceipt(analysis, { contributor: await contributorNumber(context) }));
  const printJson = () =>
    context.print(JSON.stringify({ ...report, version: io.build.version, receiptUrl: link }, null, 2));

  if (analysis.noData) {
    if (args.json) printJson();
    throw noDataError(analysis);
  }

  if (args.html !== undefined) {
    const { home, configDirs, cwd } = analysis.roots;
    const file = userPath(args.html, home, io.cwd);
    await writeReceipt(file, receiptHtml(report, io.now()), [...configDirs, path.join(cwd, '.claude')]);
    // The path as typed: the resolved one would spell out the project folder.
    context.warn(`Wrote ${displayPath(args.html, home)} (private: it shows your real skill names).`);
  }

  if (args.json) printJson();
  else {
    const now = io.now().getTime();
    context.print(renderReport(report, { receiptUrl: link, now, paint: context.paint }));
  }

  if (args.open && link !== null) {
    const opened = await openReceipt({
      url: link,
      site: endpoints.site,
      platform: io.platform,
      env: io.env,
      spawn: io.spawn,
    });
    if (!opened) context.warn(`Could not open a browser. Open this link yourself:\n${link}`);
  }
  return EXIT.ok;
}
