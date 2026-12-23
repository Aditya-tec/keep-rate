// A JSON Schema for payload v1, derived from the same constants as the validator. A golden copy in
// test/golden/ is the contract: changing it requires bumping PAYLOAD_VERSION.
import { MAX_SKILLS_IN_PAYLOAD, PAYLOAD_VERSION, SKILL_ID_REGEX, WINDOW_DAYS } from './constants';
import {
  ACTIVE_BUCKETS,
  MATCH_METHODS,
  MAX_SOURCES,
  MAX_TOTAL,
  OBSERVED_BUCKETS,
  UNMATCHED_BUCKETS,
  USE_COUNT_BUCKETS,
} from './payload';
import { CLIENT_ID_MAX_CHARS, CLIENT_ID_REGEX } from './version';

function integer(maximum: number) {
  return { type: 'integer', minimum: 0, maximum };
}

function closedObject(properties: Record<string, unknown>) {
  return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
}

export function payloadJsonSchema(): Record<string, unknown> {
  const flag = { enum: [0, 1] };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `KeepRate submission payload v${PAYLOAD_VERSION}`,
    ...closedObject({
      v: { const: PAYLOAD_VERSION },
      client: { type: 'string', pattern: CLIENT_ID_REGEX.source, maxLength: CLIENT_ID_MAX_CHARS },
      window: { const: WINDOW_DAYS },
      observed: { enum: [...OBSERVED_BUCKETS] },
      active: { enum: [...ACTIVE_BUCKETS] },
      sources: integer(MAX_SOURCES),
      totals: closedObject({
        installed: integer(MAX_TOTAL),
        eligible: integer(MAX_TOTAL),
        used: integer(MAX_TOTAL),
      }),
      unmatched: { enum: [...UNMATCHED_BUCKETS] },
      skills: {
        type: 'array',
        maxItems: MAX_SKILLS_IN_PAYLOAD,
        items: closedObject({
          id: { type: 'string', pattern: SKILL_ID_REGEX.source },
          u: flag,
          c: { enum: [...USE_COUNT_BUCKETS] },
          e: flag,
          m: { enum: [...MATCH_METHODS] },
        }),
      },
    }),
    // Rules JSON Schema cannot express; validatePayload() enforces them.
    'x-invariants': [
      'totals.used <= totals.eligible <= totals.installed',
      'count(skills where u = 1 and e = 1) <= totals.used',
      'skills[].id is unique and has no ".." segment, leading "/" or "//" in its path',
      'client equals the X-KeepRate-Client header',
    ],
  };
}
