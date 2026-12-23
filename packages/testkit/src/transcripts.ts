/** Synthetic transcript lines (Claude Code v2.1.355 structure) and the large-file generator. */
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, utimes } from 'node:fs/promises';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { CANARY } from './canaries';
import { hex, makeRng, pick, type Rng, randInt, uuid } from './prng';
import { DAY_MS, DEFAULT_NOW_ISO, timeAt, WINDOW_DAYS } from './rules';

const CC_VERSION = '2.1.355';

export interface LineContext {
  rng: Rng;
  sessionId: string;
  cwd: string;
  parent: string | null;
  agentId: string | null;
}

export type Line = Record<string, unknown>;

export function lineContext(
  rng: Rng,
  cwd: string,
  sessionId = uuid(rng),
  agentId: string | null = null,
): LineContext {
  return { rng, sessionId, cwd, parent: null, agentId };
}

/** Claude Code encodes the cwd into the project folder name by replacing non-alphanumerics with '-'. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

function envelope(ctx: LineContext, type: string, ts: number, extra: Line): Line {
  const id = uuid(ctx.rng);
  const line: Line = {
    parentUuid: ctx.parent,
    isSidechain: ctx.agentId !== null,
    ...(ctx.agentId === null ? {} : { agentId: ctx.agentId }),
    userType: 'external',
    cwd: ctx.cwd,
    sessionId: ctx.sessionId,
    version: CC_VERSION,
    gitBranch: 'main',
    type,
    ...extra,
    uuid: id,
    timestamp: new Date(ts).toISOString(),
  };
  ctx.parent = id;
  return line;
}

const userLine = (ctx: LineContext, ts: number, content: unknown, extra: Line = {}): Line =>
  envelope(ctx, 'user', ts, { ...extra, message: { role: 'user', content } });

function assistantLine(ctx: LineContext, ts: number, content: unknown[], extra: Line = {}): Line {
  return envelope(ctx, 'assistant', ts, {
    ...extra,
    requestId: `req_${hex(ctx.rng, 20)}`,
    message: {
      id: `msg_${hex(ctx.rng, 24)}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-synthetic-1',
      content,
      usage: { input_tokens: randInt(ctx.rng, 10, 900), output_tokens: randInt(ctx.rng, 10, 900) },
    },
  });
}

const text = (t: string) => ({ type: 'text', text: t });

const CANARY_PROMPTS: readonly string[] = [
  `deploy it with AWS key ${CANARY.awsKey} and tell ${CANARY.email}`,
  `the api key is ${CANARY.anthropicKey}, read ${CANARY.unixHomePath}`,
  `push with ${CANARY.githubToken} from ${CANARY.windowsHomePath}`,
  `summarise ${CANARY.macHomePath} and mail it to ${CANARY.email}`,
  'tidy up the dashboard spacing please',
  'why does the build fail on the second run?',
];

export function canaryPrompt(rng: Rng): string {
  return pick(rng, CANARY_PROMPTS);
}

/** Canaries contained in `canaryPrompt` texts and command arguments. */
export const TRANSCRIPT_CANARIES: readonly string[] = [
  CANARY.awsKey,
  CANARY.anthropicKey,
  CANARY.githubToken,
  CANARY.email,
  CANARY.unixHomePath,
  CANARY.macHomePath,
  CANARY.windowsHomePath,
];

/** Lines at the top of a session. `attachment` and `tools-used` mention "Skill" but are not invocations. */
export function preambleLines(ctx: LineContext, ts: number, skillNames: readonly string[]): Line[] {
  return [
    { type: 'ai-title', aiTitle: 'Polish the orchard dashboard', sessionId: ctx.sessionId },
    envelope(ctx, 'system', ts - 5000, {
      subtype: 'informational',
      content: 'Session started',
      level: 'info',
    }),
    envelope(ctx, 'attachment', ts - 4000, {
      attachment: { type: 'skill_listing', content: skillNames.map((n) => `- ${n}: synthetic`).join('\n') },
    }),
    { type: 'tools-used', toolNames: ['Skill', 'Read', 'Bash'], sessionId: ctx.sessionId },
  ];
}

export function promptLines(ctx: LineContext, ts: number): Line[] {
  return [
    userLine(ctx, ts, canaryPrompt(ctx.rng)),
    assistantLine(ctx, ts + 1000, [text('Sure, looking at it now.')]),
  ];
}

/** Model invocation. The counted line is the assistant `tool_use` line, stamped exactly `ts`. */
export function skillLines(ctx: LineContext, ts: number, skill: string): Line[] {
  const toolId = `toolu_${hex(ctx.rng, 24)}`;
  return [
    userLine(ctx, ts - 2000, canaryPrompt(ctx.rng)),
    assistantLine(ctx, ts, [
      text('Using a skill for this.'),
      {
        type: 'tool_use',
        id: toolId,
        name: 'Skill',
        input: { skill, args: `--token ${CANARY.githubToken}` },
        caller: { type: 'direct' },
      },
    ]),
    userLine(ctx, ts + 1000, [{ type: 'tool_result', tool_use_id: toolId, content: 'Launching skill' }]),
    // attributionSkill is real Claude Code data that must not be counted again.
    assistantLine(ctx, ts + 2000, [text('Done.')], { attributionSkill: skill }),
    envelope(ctx, 'system', ts + 3000, { subtype: 'turn_duration', durationMs: 4200 }),
  ];
}

export function commandContent(command: string, args: string): string {
  return `<command-message>${command}</command-message>\n<command-name>/${command}</command-name>\n<command-args>${args}</command-args>`;
}

/** User invocation. The counted line is the user line, stamped exactly `ts`. */
export function slashLines(ctx: LineContext, ts: number, command: string, blocks = false): Line[] {
  const content = commandContent(command, `notes for ${CANARY.email}`);
  return [
    userLine(ctx, ts, blocks ? [text(content)] : content),
    assistantLine(ctx, ts + 1000, [text('Working on it.')]),
  ];
}

/** Lines that mention a command or skill without invoking it. */
export function decoyLines(
  ctx: LineContext,
  ts: number,
  skill: string,
  where: 'assistant-text' | 'tool-result',
): Line[] {
  const mention = `To run it, type <command-name>/${skill}</command-name> or use the "Skill" tool.`;
  if (where === 'assistant-text') return [assistantLine(ctx, ts, [text(mention)])];
  const toolId = `toolu_${hex(ctx.rng, 24)}`;
  return [
    assistantLine(ctx, ts - 1000, [
      { type: 'tool_use', id: toolId, name: 'Read', input: { file_path: 'docs.md' } },
    ]),
    userLine(ctx, ts, [{ type: 'tool_result', tool_use_id: toolId, content: mention }]),
  ];
}

/** An incomplete final line, cut right after the skill name (as if Claude is still writing). */
export function truncatedSkillLine(ctx: LineContext, ts: number, skill: string): string {
  const line = JSON.stringify(skillLines(ctx, ts, skill)[1]);
  const marker = `"skill":${JSON.stringify(skill)}`;
  return line.slice(0, line.indexOf(marker) + marker.length);
}

// ---------------------------------------------------------------------------------------------------------
// Large-file generator (spec 5.6 benchmark)

export interface SkillMixEntry {
  name: string;
  weight: number;
  /** Default: model invocation. */
  via?: 'skill' | 'slash';
}

export interface TranscriptFileOptions {
  /** The file ends at the first line boundary at or after this size. */
  sizeBytes: number;
  now?: Date;
  /** invokeName to weight, or a list. */
  skillMix: Record<string, number> | SkillMixEntry[];
  seed?: string | number;
  cwd?: string;
  /** Events are spread over this many days before `now` (default 28, must be < 30). */
  days?: number;
}

export interface TranscriptFileResult {
  path: string;
  bytes: number;
  lines: number;
  /** Invocations per invokeName, all inside the 30-day window. */
  usesByName: Record<string, number>;
  totalUses: number;
  activeDays: number;
  oldest: number;
  newest: number;
}

const WORDS = [
  'orchard',
  'ledger',
  'widget',
  'lantern',
  'harbor',
  'module',
  'render',
  'cache',
  'schema',
  'token',
  'queue',
  'parser',
  'bridge',
  'meadow',
  'signal',
  'vector',
  'pixel',
  'branch',
  'merge',
  'buffer',
];

function fillerPool(rng: Rng): string[] {
  const sizes = [120, 200, 300, 450, 600, 900, 1200, 1800, 2500, 3500, 5000, 8000, 16000, 40000];
  return sizes.map((size) => {
    let out = '';
    while (out.length < size) out += `${pick(rng, WORDS)}${rng() < 0.08 ? '.\n' : ' '}`;
    return out.slice(0, size);
  });
}

/** Small lines are far more common than large ones. */
function filler(rng: Rng, pool: string[]): string {
  const i = Math.floor(rng() ** 2 * pool.length);
  return pool[i] ?? '';
}

/** Streams a deterministic synthetic transcript to `file` and returns what a correct scan should count. */
export async function makeTranscriptFile(
  file: string,
  options: TranscriptFileOptions,
): Promise<TranscriptFileResult> {
  const now = (options.now ?? new Date(DEFAULT_NOW_ISO)).getTime();
  const days = options.days ?? 28;
  if (days < 1 || days >= WINDOW_DAYS) throw new RangeError('days must be between 1 and 29');
  const mix: SkillMixEntry[] = Array.isArray(options.skillMix)
    ? options.skillMix
    : Object.entries(options.skillMix).map(([name, weight]) => ({ name, weight }));
  const totalWeight = mix.reduce((sum, m) => sum + m.weight, 0);
  const rng = makeRng(options.seed ?? 'transcript');
  const ctx = lineContext(rng, options.cwd ?? '/home/synthetic/code/orchard-app');
  const pool = fillerPool(rng);
  const start = timeAt(now, days);
  const end = now - 120_000;

  const usesByName: Record<string, number> = {};
  for (const m of mix) usesByName[m.name] = 0;
  const activeDays = new Set<number>();
  let bytes = 0;
  let lines = 0;
  let totalUses = 0;
  let oldest = Number.POSITIVE_INFINITY;
  let newest = 0;
  let chunk = '';

  await mkdir(path.dirname(file), { recursive: true });
  const stream = createWriteStream(file);
  // Resolves once the file is closed, rejects on write errors.
  const done = finished(stream);
  done.catch(() => {});

  const push = (line: Line) => {
    const s = `${JSON.stringify(line)}\n`;
    chunk += s;
    bytes += Buffer.byteLength(s);
    lines++;
    if (typeof line.timestamp === 'string') {
      const ts = Date.parse(line.timestamp);
      activeDays.add(Math.floor(ts / DAY_MS));
      if (ts < oldest) oldest = ts;
      if (ts > newest) newest = ts;
    }
  };

  for (const line of preambleLines(
    ctx,
    start + 5000,
    mix.map((m) => m.name),
  ))
    push(line);
  let turn = 0;
  while (bytes < options.sizeBytes) {
    const progress = Math.min(1, bytes / options.sizeBytes);
    const ts = Math.min(end, Math.floor(start + 5000 + progress * (end - start)));
    turn++;
    if (mix.length > 0 && turn % 12 === 1) {
      let roll = rng() * totalWeight;
      const entry =
        mix.find((m) => {
          roll -= m.weight;
          return roll < 0;
        }) ?? (mix[mix.length - 1] as SkillMixEntry);
      const turnLines =
        entry.via === 'slash' ? slashLines(ctx, ts, entry.name) : skillLines(ctx, ts, entry.name);
      for (const line of turnLines) push(line);
      usesByName[entry.name] = (usesByName[entry.name] ?? 0) + 1;
      totalUses++;
    } else if (turn % 97 === 0) {
      for (const line of slashLines(ctx, ts, pick(rng, ['model', 'clear', 'compact']))) push(line);
    } else {
      const toolId = `toolu_${hex(rng, 24)}`;
      push(
        assistantLine(ctx, ts, [
          { type: 'tool_use', id: toolId, name: 'Read', input: { file_path: 'a.ts' } },
        ]),
      );
      push(
        userLine(ctx, ts + 500, [{ type: 'tool_result', tool_use_id: toolId, content: filler(rng, pool) }]),
      );
      push(assistantLine(ctx, ts + 900, [text(filler(rng, pool).slice(0, 2000))]));
    }
    if (chunk.length >= 1 << 20) {
      const ok = stream.write(chunk);
      chunk = '';
      if (!ok) await once(stream, 'drain');
    }
  }
  stream.end(chunk);
  await done;
  await utimes(file, new Date(newest), new Date(newest));

  return { path: file, bytes, lines, usesByName, totalUses, activeDays: activeDays.size, oldest, newest };
}
