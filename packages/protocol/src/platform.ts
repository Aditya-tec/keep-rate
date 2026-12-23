// Structural typings for the few web-standard globals this package uses. They are declared locally
// (not as ambient globals) so consumers can compile this source with DOM, WebWorker, workers-types or
// Node typings without clashes. Internal module: not exported from index.ts.

export interface SubtleLike {
  digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer>;
  importKey(
    format: 'raw',
    keyData: Uint8Array,
    algorithm: { name: 'Ed25519' },
    extractable: boolean,
    usages: string[],
  ): Promise<unknown>;
  verify(
    algorithm: { name: 'Ed25519' },
    key: unknown,
    signature: Uint8Array,
    data: Uint8Array,
  ): Promise<boolean>;
}

interface PlatformGlobals {
  crypto: { subtle: SubtleLike };
  TextEncoder: new () => { encode(input: string): Uint8Array<ArrayBuffer> };
  TextDecoder: new (
    label: string,
    options: { fatal: boolean; ignoreBOM: boolean },
  ) => { decode(input: Uint8Array): string };
}

export const platform = globalThis as unknown as PlatformGlobals;
