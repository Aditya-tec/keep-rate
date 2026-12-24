// Static badges and shields.io endpoints (spec 9.1). Colours never judge a skill: green for "half of
// installs or more keep it", slate for the rest.
import { PUBLISH_MIN_N, type ShieldsEndpoint, type SkillStatus } from '@keeprate/protocol';
import { escapeXml } from './text';

export interface BadgeValue {
  message: string;
  color: string;
}

const LABEL = 'keep rate';

export function badgeValue(skill: { status: SkillStatus; keep?: number; n?: number }): BadgeValue {
  switch (skill.status) {
    case 'published': {
      const keep = skill.keep ?? 0;
      return { message: `${Math.round(keep * 100)}%`, color: keep >= 0.5 ? '#0f7b3e' : '#46607a' };
    }
    case 'unlocking':
      return { message: `unlocking ${skill.n ?? 0}/${PUBLISH_MIN_N}`, color: '#8a5a00' };
    case 'under_review':
      return { message: 'under review', color: '#5f6368' };
    default:
      return { message: 'collecting data', color: '#5f6368' };
  }
}

export function shieldsEndpoint(value: BadgeValue): ShieldsEndpoint {
  return { schemaVersion: 1, label: LABEL, message: value.message, color: value.color };
}

/** Approximate Verdana 11px advance widths; textLength then makes the text fit exactly. */
function textWidth(text: string): number {
  let width = 0;
  for (const c of text) {
    if ("il.,:;|!'I".includes(c)) width += 3.5;
    else if (' fjrt()/'.includes(c)) width += 4.3;
    else if ('mwMW%'.includes(c)) width += 10.5;
    else width += 6.8;
  }
  return Math.round(width);
}

export function badgeSvg(skillName: string, value: BadgeValue): string {
  const labelText = textWidth(LABEL);
  const valueText = textWidth(value.message);
  const left = labelText + 10;
  const right = valueText + 10;
  const total = left + right;
  const title = escapeXml(`${LABEL}: ${value.message} (${skillName})`);
  const message = escapeXml(value.message);
  const text = (x: number, length: number, content: string) =>
    `<text aria-hidden="true" x="${x}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${length}">${content}</text>` +
    `<text x="${x}" y="140" transform="scale(.1)" textLength="${length}">${content}</text>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="20" role="img" aria-label="${title}">` +
    `<title>${title}</title>` +
    '<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/>' +
    '<stop offset="1" stop-opacity=".1"/></linearGradient>' +
    `<clipPath id="r"><rect width="${total}" height="20" rx="3" fill="#fff"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${left}" height="20" fill="#555"/>` +
    `<rect x="${left}" width="${right}" height="20" fill="${escapeXml(value.color)}"/>` +
    `<rect width="${total}" height="20" fill="url(#s)"/></g>` +
    '<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" ' +
    'font-size="110" text-rendering="geometricPrecision">' +
    text(left * 5, labelText * 10, LABEL) +
    text(left * 10 + right * 5, valueText * 10, message) +
    '</g></svg>\n'
  );
}
