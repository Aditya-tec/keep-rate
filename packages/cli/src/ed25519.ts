// Ed25519 with node:crypto. Node 20 only ships Ed25519 in WebCrypto as experimental, so protocol's
// default verifier is kept only as a fallback for other runtimes.
import { createPublicKey, verify } from 'node:crypto';
import { type Ed25519Verify, webCryptoEd25519Verify } from '@keeprate/protocol';

/** DER header of an Ed25519 SubjectPublicKeyInfo; the raw 32-byte key follows. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export const verifyEd25519: Ed25519Verify = async (publicKey, message, signature) => {
  try {
    const key = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, publicKey]),
      format: 'der',
      type: 'spki',
    });
    return verify(null, message, key, signature);
  } catch {
    return webCryptoEd25519Verify(publicKey, message, signature);
  }
};
