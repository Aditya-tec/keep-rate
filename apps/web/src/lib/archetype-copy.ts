// Share page wording: about the setup, never about a skill's quality (spec 4.11, "Tone").
import type { ArchetypeKey } from '@keeprate/protocol';

export const ARCHETYPE_LINES: Record<ArchetypeKey, string> = {
  fresh: 'A young setup. Too early to judge anything.',
  ghost: 'Plenty of room, nobody home: none of the eligible skills ran in the window.',
  minimalist: 'A few skills, and they earn their place.',
  power: 'A big toolbox that actually gets used.',
  curator: 'Most of what is installed gets used. Nicely pruned.',
  hoarder: 'Installed with enthusiasm, waiting for their moment.',
  collector: 'A healthy mix of daily drivers and someday skills.',
};
