import type { MiniAppManifest } from '../../index.js';
import type { StorageAdapter } from '../core/services.js';
import { HttpRegistryClient } from './RegistryClient.js';
import type { HttpRegistryClientOptions } from './RegistryClient.js';
import { RegistryError, validateRegistry } from './validate.js';

/**
 * Checks a signature over the exact text the registry signed. Implement it
 * where the trusted public keys live: in native code, with keys built into
 * the app (`NativeSignatureVerifier`), not in a bundle downloaded at runtime.
 */
export interface SignatureVerifier {
  /**
   * True if `signature` (base64) is a valid signature of `payload` by the
   * key named `keyId`. False, or a throw, for anything else, including an
   * unknown key.
   */
  verify(
    payload: string,
    signature: string,
    keyId: string,
  ): boolean | Promise<boolean>;
}

/**
 * What a signing registry answers: the payload as a string, so the
 * signature covers exact bytes and no one has to agree on how JSON is
 * formatted, and the signature over it.
 */
export interface SignedRegistryEnvelope {
  /** JSON text of a `SignedRegistryPayload`. */
  signed: string;
  /** Base64 signature of `signed`'s UTF-8 bytes. */
  signature: string;
  /** Which key signed it, so keys can be rotated. */
  keyId: string;
}

/** What the registry signs. */
export interface SignedRegistryPayload {
  miniapps: unknown[];
  /** When it was signed, in milliseconds since 1970. */
  issuedAt: number;
  /** After this the list is refused, in milliseconds since 1970. */
  expiresAt: number;
  /**
   * Never goes down. A list with a lower sequence than one already seen is
   * refused, so an old signed list (which may still name a withdrawn
   * mini-app or an old, vulnerable version) cannot be replayed.
   */
  sequence: number;
}

export interface SignedRegistryClientOptions extends HttpRegistryClientOptions {
  /** Where the highest sequence seen is kept, so rollbacks are refused after a restart too. */
  storage?: StorageAdapter;
  /** Storage key for that. Defaults to `superapp:registry-sequence`. */
  sequenceKey?: string;
  /** How far the device clock may be off, in milliseconds. Defaults to 5 minutes. */
  clockSkew?: number;
  /** The clock, for tests. */
  now?: () => number;
}

/**
 * Loads a signed mini-app list. The signature, expiry and sequence are
 * checked before the list is validated and returned, so a list changed on
 * the way, replayed from the past or past its expiry never reaches the shell.
 *
 * Every manifest it returns must carry `integrity`, the digest of its
 * bundle: the signature then covers the bundles too, and the host app
 * checks each bundle against its digest before running or keeping it.
 */
export class SignedRegistryClient extends HttpRegistryClient {
  private readonly verifier: SignatureVerifier;
  private readonly storage?: StorageAdapter;
  private readonly sequenceKey: string;
  private readonly clockSkew: number;
  private readonly now: () => number;
  private highest = -Infinity;

  constructor(
    url: string,
    verifier: SignatureVerifier,
    options: SignedRegistryClientOptions = {},
  ) {
    super(url, {
      ...options,
      policy: { ...options.policy, requireIntegrity: true },
    });
    this.verifier = verifier;
    this.storage = options.storage;
    this.sequenceKey = options.sequenceKey ?? 'superapp:registry-sequence';
    this.clockSkew = options.clockSkew ?? 5 * 60 * 1000;
    this.now = options.now ?? Date.now;
  }

  protected override async parse(body: unknown): Promise<MiniAppManifest[]> {
    const envelope = body as Partial<SignedRegistryEnvelope> | null;
    if (
      typeof envelope?.signed !== 'string' ||
      typeof envelope.signature !== 'string' ||
      typeof envelope.keyId !== 'string'
    ) {
      throw new RegistryError('invalid', 'The registry answer is not signed.');
    }

    let valid = false;
    try {
      valid =
        (await this.verifier.verify(
          envelope.signed,
          envelope.signature,
          envelope.keyId,
        )) === true;
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new RegistryError('invalid', 'The registry signature is not valid.');
    }

    let payload: Partial<SignedRegistryPayload>;
    try {
      payload = JSON.parse(envelope.signed) as Partial<SignedRegistryPayload>;
    } catch {
      throw new RegistryError('invalid', 'The signed registry payload is not JSON.');
    }
    const { issuedAt, expiresAt, sequence } = payload;
    if (
      typeof issuedAt !== 'number' ||
      typeof expiresAt !== 'number' ||
      typeof sequence !== 'number' ||
      !Number.isFinite(sequence)
    ) {
      throw new RegistryError(
        'invalid',
        'The signed registry payload has no valid issuedAt, expiresAt or sequence.',
      );
    }
    const now = this.now();
    if (expiresAt + this.clockSkew < now) {
      throw new RegistryError('invalid', 'The signed registry list has expired.');
    }
    if (issuedAt - this.clockSkew > now) {
      throw new RegistryError('invalid', 'The signed registry list is from the future.');
    }

    const highest = await this.highestSequence();
    if (sequence < highest) {
      throw new RegistryError(
        'invalid',
        'The registry sent an older list than one already seen.',
      );
    }

    const miniapps = validateRegistry(payload.miniapps, this.policy);
    await this.remember(sequence);
    return miniapps;
  }

  private async highestSequence(): Promise<number> {
    if (this.storage && this.highest === -Infinity) {
      // A read error is passed on: guessing 0 would reopen rollbacks.
      const saved = await this.storage.get(this.sequenceKey);
      const value = saved === null ? NaN : Number(saved);
      if (Number.isFinite(value)) {
        this.highest = value;
      }
    }
    return this.highest;
  }

  private async remember(sequence: number): Promise<void> {
    if (sequence <= this.highest) {
      return;
    }
    this.highest = sequence;
    await this.storage?.set(this.sequenceKey, String(sequence));
  }
}
