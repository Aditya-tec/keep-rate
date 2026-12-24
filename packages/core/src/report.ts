// Spec 6.2/6.6: the printable view of an analysis. Sanitised names and numbers only: no descriptions,
// paths, project names, repositories or fingerprints.
import type { ActiveBucket, ArchetypeKey, Band, ObservedBucket, SkillOverride } from '@keeprate/protocol';
import { SOURCE_FLAGS } from '@keeprate/protocol';
import type { DiagnosticCode } from './diagnostics';
import { byCost, byUse } from './share';
import type { Analysis, Skill, SkillScope, SkillStatus, Totals, WindowDays } from './types';
import { byString } from './util';

export interface PublicSkill {
  /** Sanitised frontmatter (or folder) name. */
  name: string;
  /** Sanitised invoke name (`plugin:skill` for plugins). */
  invokeName: string;
  scope: SkillScope;
  status: SkillStatus;
  eligible: boolean;
  shadowed: boolean;
  usesWindow: number | null;
  lifetimeCount: number | null;
  /** Epoch ms. */
  lastUsedAt: number | null;
  tokensEstimate: number;
  override: SkillOverride;
  disableModelInvocation: boolean;
}

export interface PublicSources {
  bitmask: number;
  skillUsage: boolean;
  transcripts: boolean;
  plugins: boolean;
  lock: boolean;
}

export interface PublicReport {
  schema: 1;
  windowDays: WindowDays;
  noData: boolean;
  sources: PublicSources;
  /** Days of transcript coverage inside the window; null without transcripts. */
  transcriptDays: number | null;
  pluginCount: number;
  totals: Totals;
  keep: number | null;
  tokensWasted: number;
  archetype: { key: ArchetypeKey; label: string; band: Band };
  observedDays: number;
  observedBucket: ObservedBucket;
  activeDays: number;
  activeBucket: ActiveBucket;
  /** Used (most used first), then unused (most expensive first), too new, disabled. */
  skills: PublicSkill[];
  warnings: { code: DiagnosticCode; count: number }[];
}

export function publicSources(bitmask: number): PublicSources {
  return {
    bitmask,
    skillUsage: (bitmask & SOURCE_FLAGS.skillUsage) !== 0,
    transcripts: (bitmask & SOURCE_FLAGS.transcripts) !== 0,
    plugins: (bitmask & SOURCE_FLAGS.plugins) !== 0,
    lock: (bitmask & SOURCE_FLAGS.lock) !== 0,
  };
}

const STATUS_ORDER: Record<SkillStatus, number> = { used: 0, unused: 1, 'too-new': 2, disabled: 3 };

function order(a: Skill, b: Skill): number {
  return (
    STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
    (a.status === 'used' ? byUse(a, b) : a.status === 'unused' ? byCost(a, b) : 0) ||
    byString(a.invokeName, b.invokeName)
  );
}

export function toPublicReport(analysis: Analysis): PublicReport {
  return {
    schema: 1,
    windowDays: analysis.windowDays,
    noData: analysis.noData,
    sources: publicSources(analysis.sources),
    transcriptDays: analysis.transcriptDays,
    pluginCount: analysis.pluginCount,
    totals: { ...analysis.totals },
    keep: analysis.keep,
    tokensWasted: analysis.tokensWasted,
    archetype: { key: analysis.archetype, label: analysis.archetypeLabel, band: analysis.band },
    observedDays: analysis.observedDays,
    observedBucket: analysis.observedBucket,
    activeDays: analysis.activeDays,
    activeBucket: analysis.activeBucket,
    skills: [...analysis.skills].sort(order).map((s) => ({
      name: s.sanitizedName,
      invokeName: s.sanitizedInvokeName,
      scope: s.scope,
      status: s.status,
      eligible: s.eligible,
      shadowed: s.shadowed,
      usesWindow: s.usesWindow,
      lifetimeCount: s.lifetimeCount,
      lastUsedAt: s.lastUsedAt,
      tokensEstimate: s.tokensEstimate,
      override: s.override,
      disableModelInvocation: s.disableModelInvocation,
    })),
    warnings: analysis.diagnostics.map(({ code, count }) => ({ code, count })),
  };
}
