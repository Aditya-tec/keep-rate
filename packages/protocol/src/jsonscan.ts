// Spec 5.1: pulls the raw text of ONE top-level key out of a JSON document without building objects for
// anything else (~/.claude.json and settings files hold secrets that must never be materialised).
import { SKILL_OVERRIDES, type SkillOverride } from './tokens';

function skipSpace(text: string, from: number): number {
  let i = from;
  for (;;) {
    const ch = text[i];
    if (ch !== ' ' && ch !== '\n' && ch !== '\r' && ch !== '\t') return i;
    i++;
  }
}

/** `from` is the opening quote. Returns the index after the closing quote, or -1. */
function endOfString(text: string, from: number): number {
  for (let at = text.indexOf('"', from + 1); at >= 0; at = text.indexOf('"', at + 1)) {
    let slashes = 0;
    while (text[at - 1 - slashes] === '\\') slashes++;
    if (slashes % 2 === 0) return at + 1;
  }
  return -1;
}

/** Index after the object or array starting at `from`, or -1. */
function endOfContainer(text: string, from: number): number {
  const structural = /["{}[\]]/g;
  structural.lastIndex = from;
  const closers: string[] = [];
  for (let match = structural.exec(text); match; match = structural.exec(text)) {
    const ch = match[0];
    if (ch === '"') {
      const end = endOfString(text, match.index);
      if (end < 0) return -1;
      structural.lastIndex = end;
    } else if (ch === '{') closers.push('}');
    else if (ch === '[') closers.push(']');
    else {
      if (closers.pop() !== ch) return -1;
      if (closers.length === 0) return match.index + 1;
    }
  }
  return -1;
}

function endOfValue(text: string, from: number): number {
  const ch = text[from];
  if (ch === '"') return endOfString(text, from);
  if (ch === '{' || ch === '[') return endOfContainer(text, from);
  const primitive = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  primitive.lastIndex = from;
  return primitive.test(text) ? primitive.lastIndex : -1;
}

function keyEquals(raw: string, key: string): boolean {
  if (!raw.includes('\\')) return raw.slice(1, -1) === key;
  try {
    return JSON.parse(raw) === key;
  } catch {
    return false;
  }
}

/**
 * The raw JSON text of the value of top-level `key`, or undefined when the key is absent or the document
 * is malformed. A BOM is tolerated and, as with JSON.parse, the last duplicate wins. Never throws.
 */
export function extractTopLevelKey(text: string, key: string): string | undefined {
  let i = skipSpace(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
  if (text[i] !== '{') return undefined;
  i = skipSpace(text, i + 1);
  let found: string | undefined;
  while (text[i] !== '}') {
    if (text[i] !== '"') return undefined;
    const keyEnd = endOfString(text, i);
    if (keyEnd < 0) return undefined;
    const rawKey = text.slice(i, keyEnd);
    i = skipSpace(text, keyEnd);
    if (text[i] !== ':') return undefined;
    i = skipSpace(text, i + 1);
    const valueEnd = endOfValue(text, i);
    if (valueEnd < 0) return undefined;
    if (keyEquals(rawKey, key)) found = text.slice(i, valueEnd);
    i = skipSpace(text, valueEnd);
    if (text[i] === ',') {
      i = skipSpace(text, i + 1);
      if (text[i] === '}') return undefined;
    } else if (text[i] !== '}') return undefined;
  }
  return skipSpace(text, i + 1) === text.length ? found : undefined;
}

export interface SkillUsageEntry {
  usageCount: number;
  lastUsedAt: number;
}

function parseEntries(raw: string | undefined): [string, unknown][] | undefined {
  if (raw === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    return Object.entries(value);
  } catch {
    return undefined;
  }
}

/**
 * Validates the `skillUsage` slice. Invalid entries are dropped. Returns undefined when `raw` is missing
 * or is not a JSON object. A Map, so that hostile names such as "__proto__" are ordinary keys.
 */
export function parseSkillUsage(raw: string | undefined): Map<string, SkillUsageEntry> | undefined {
  const entries = parseEntries(raw);
  if (!entries) return undefined;
  const out = new Map<string, SkillUsageEntry>();
  for (const [name, value] of entries) {
    if (typeof value !== 'object' || value === null) continue;
    const { usageCount, lastUsedAt } = value as Record<string, unknown>;
    if (!Number.isSafeInteger(usageCount) || (usageCount as number) < 0) continue;
    if (!Number.isFinite(lastUsedAt) || (lastUsedAt as number) < 0) continue;
    out.set(name, { usageCount: usageCount as number, lastUsedAt: lastUsedAt as number });
  }
  return out;
}

/** Validates the `skillOverrides` slice; entries with unknown values are dropped. */
export function parseSkillOverrides(raw: string | undefined): Map<string, SkillOverride> | undefined {
  const entries = parseEntries(raw);
  if (!entries) return undefined;
  const out = new Map<string, SkillOverride>();
  for (const [name, value] of entries) {
    if ((SKILL_OVERRIDES as readonly unknown[]).includes(value)) out.set(name, value as SkillOverride);
  }
  return out;
}
