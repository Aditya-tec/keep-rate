export const SECURITY_CONTACT = 'https://github.com/Aditya-tec/keep-rate/security/advisories/new';

/** RFC 9116 file. `Expires` is one year after `now`. */
export function securityTxtContent(now) {
  const expires = new Date(now.getTime());
  expires.setUTCFullYear(expires.getUTCFullYear() + 1);
  expires.setUTCMilliseconds(0);
  return [
    `Contact: ${SECURITY_CONTACT}`,
    `Expires: ${expires.toISOString().replace('.000Z', 'Z')}`,
    'Preferred-Languages: en',
    '',
  ].join('\n');
}
