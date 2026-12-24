// `--html`: an offline receipt with your real local skill names (spec 6.1). It is self-contained: no
// scripts, no links, no external requests, and every string is escaped.
import { lstat, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PublicReport, PublicSkill } from '@keeprate/core';
import { FOOTER_DISCLAIMER, tokensLine } from './copy';
import { CliError, EXIT } from './errors';
import { scopeLabel, tokenCost } from './render';
import { count } from './terminal';

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char] as string);
}

export const HTML_WARNING =
  'Private file: it shows your real local skill names, including private ones. Do not share or publish it.';

const STYLE = `body{margin:0;padding:24px;background:#e9e6df;color:#111;font:14px/1.5 ui-monospace,Menlo,Consolas,monospace}
.warning{max-width:40rem;margin:0 auto 16px;padding:12px;border:2px solid #8a2500;background:#fff3cd;color:#8a2500;font-weight:700}
main{max-width:40rem;margin:0 auto;padding:24px;background:#fffdf8;box-shadow:0 2px 12px #0003}
h1{margin:0;font-size:18px;text-align:center;letter-spacing:.1em}
p{margin:8px 0}
.center{text-align:center}
table{width:100%;border-collapse:collapse;margin:16px 0}
caption{text-align:left;font-weight:700;border-bottom:1px dashed #111}
th,td{text-align:left;padding:2px 0;font-weight:400;overflow-wrap:anywhere}
td.n{text-align:right;white-space:nowrap;padding-left:12px}
tr.void th{text-decoration:line-through;color:#555}
.total{border-top:1px dashed #111;padding-top:8px}
footer{margin-top:16px;font-size:11px;color:#555}`;

const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

function table(
  title: string,
  skills: readonly PublicSkill[],
  value: (skill: PublicSkill) => string,
  voided = false,
): string {
  if (skills.length === 0) return '';
  const rows = skills.map((skill) => {
    const cells = [
      `<th scope="row">${escapeHtml(skill.invokeName)}</th>`,
      `<td>${escapeHtml(scopeLabel(skill))}</td>`,
      `<td class="n">${escapeHtml(value(skill))}</td>`,
    ];
    return `<tr${voided ? ' class="void"' : ''}>${cells.join('')}</tr>`;
  });
  return `<table>\n<caption>${escapeHtml(title)}</caption>\n<tbody>\n${rows.join('\n')}\n</tbody>\n</table>`;
}

export function receiptHtml(report: PublicReport, now: Date): string {
  const { totals, skills, windowDays } = report;
  const by = (status: PublicSkill['status']) => skills.filter((s) => s.status === status);
  const uses = (skill: PublicSkill) => {
    if (report.sources.transcripts) {
      return skill.usesWindow ? `${count(skill.usesWindow)} uses` : 'used';
    }
    return skill.lifetimeCount === null ? 'used' : `${count(skill.lifetimeCount)} uses, all time`;
  };
  const keep = report.keep === null ? '' : ` · keep rate ${Math.round(report.keep * 100)}%`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>KeepRate receipt (private)</title>
<style>
${STYLE}
</style>
</head>
<body>
<p class="warning" role="note">${escapeHtml(HTML_WARNING)}</p>
<main>
<h1>KEEPRATE · SKILL RECEIPT</h1>
<p class="center">last ${windowDays} days · ${now.toISOString().slice(0, 10)}</p>
${table('USED', by('used'), uses)}
${table('VOID · unused, installed ≥14 days (≈tokens per turn)', by('unused'), (s) => `≈${count(tokenCost(s))}`, true)}
${table('TOO NEW TO JUDGE', by('too-new'), () => '')}
${table('DISABLED', by('disabled'), () => '')}
<p class="total">Installed ${count(totals.installed)} · Used ${count(totals.used)} · Unused ${count(totals.unused)} · Too new ${count(totals.tooNew)}</p>
<p>${escapeHtml(tokensLine(count(report.tokensWasted)))}</p>
<p><strong>You are: ${escapeHtml(report.archetype.label.toUpperCase())}${keep}</strong></p>
<footer>${escapeHtml(FOOTER_DISCLAIMER)}</footer>
</main>
</body>
</html>
`;
}

function isInside(file: string, dir: string): boolean {
  const relative = path.relative(dir, file);
  if (relative === '') return true;
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

const refuse = (why: string) => new CliError(EXIT.usage, `Not writing the HTML file: ${why}.`);

/**
 * Writes the receipt where the user asked, but never over Claude Code's own files (spec N3): not inside a
 * config folder or the project's .claude folder, and only over an existing file if it is an HTML file.
 */
export async function writeReceipt(
  file: string,
  html: string,
  protectedDirs: readonly string[],
): Promise<void> {
  const real = (target: string) => realpath(target).catch(() => target);
  const resolved = path.join(await real(path.dirname(file)), path.basename(file));
  for (const dir of protectedDirs) {
    if (isInside(resolved, await real(dir))) throw refuse('that is inside a Claude Code folder');
  }
  if (path.basename(file).toLowerCase() === '.claude.json') throw refuse('that is a Claude Code file');
  const existing = await lstat(resolved).catch(() => undefined);
  if (existing && (!existing.isFile() || !/\.html?$/i.test(resolved))) {
    throw refuse('something other than an .html file already exists there');
  }
  try {
    await writeFile(resolved, html, { mode: 0o600 });
  } catch (error) {
    throw refuse(`the file could not be written (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
  }
}
