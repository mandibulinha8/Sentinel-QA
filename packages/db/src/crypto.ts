import { createDecipheriv, createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DecryptError, ValidationError } from "@sentinelqa/core";

/**
 * Secret encryption at rest (ADR-0007).
 *
 * AES-256-GCM with a per-blob random salt (scrypt key derivation) and random
 * IV. The master key comes from the environment (recommended) or, for local
 * convenience, a generated file under the data directory.
 */

export const ENC_BLOB_VERSION = 1;

const KEY_LENGTH = 32;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const MIN_MASTER_KEY_LENGTH = 16;
export const MASTER_KEY_FILE_NAME = "master.key";

/** Serialized form of an encrypted value; safe to persist and log. */
export interface EncryptedBlob {
  v: number;
  /** base64 scrypt salt */
  salt: string;
  /** base64 GCM IV */
  iv: string;
  /** base64 GCM auth tag */
  tag: string;
  /** base64 ciphertext */
  ciphertext: string;
}

export function isEncryptedBlob(value: unknown): value is EncryptedBlob {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.v === ENC_BLOB_VERSION &&
    typeof candidate.salt === "string" &&
    typeof candidate.iv === "string" &&
    typeof candidate.tag === "string" &&
    typeof candidate.ciphertext === "string"
  );
}

export class CryptoBox {
  readonly #masterKey: string;

  constructor(masterKey: string) {
    if (typeof masterKey !== "string" || masterKey.trim().length < MIN_MASTER_KEY_LENGTH) {
      throw new ValidationError(
        `Master key must be a string of at least ${MIN_MASTER_KEY_LENGTH} characters`,
      );
    }
    this.#masterKey = masterKey;
  }

  encrypt(plaintext: string): EncryptedBlob {
    const salt = randomBytes(SALT_LENGTH);
    const iv = randomBytes(IV_LENGTH);
    const key = scryptSync(this.#masterKey, salt, KEY_LENGTH);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return {
      v: ENC_BLOB_VERSION,
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };
  }

  decrypt(blob: EncryptedBlob): string {
    if (!isEncryptedBlob(blob)) {
      throw new DecryptError("Malformed encrypted blob");
    }
    try {
      const salt = Buffer.from(blob.salt, "base64");
      const iv = Buffer.from(blob.iv, "base64");
      const key = scryptSync(this.#masterKey, salt, KEY_LENGTH);
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(blob.ciphertext, "base64")),
        decipher.final(),
      ]);
      return plain.toString("utf8");
    } catch (error) {
      throw new DecryptError("Failed to decrypt secret (wrong master key or corrupted data)", {
        cause: error,
      });
    }
  }
}

export interface MasterKeyResult {
  key: string;
  source: "env" | "file" | "generated";
}

/**
 * Resolves the master key:
 *  1. environment variable (preferred; name configurable),
 *  2. existing key file under dataDir,
 *  3. generate a new key file (0600 on POSIX) when allowed.
 */
export function loadOrCreateMasterKey(
  dataDir: string,
  options: { env?: NodeJS.ProcessEnv; envVarName?: string; allowGenerated?: boolean } = {},
): MasterKeyResult {
  const env = options.env ?? process.env;
  const envVarName = options.envVarName ?? "SENTINELQA_MASTER_KEY";

  const fromEnv = env[envVarName]?.trim();
  if (fromEnv) {
    if (fromEnv.length < MIN_MASTER_KEY_LENGTH) {
      throw new ValidationError(
        `Environment variable ${envVarName} is too short (min ${MIN_MASTER_KEY_LENGTH} characters)`,
      );
    }
    return { key: fromEnv, source: "env" };
  }

  const keyFile = join(dataDir, MASTER_KEY_FILE_NAME);
  if (existsSync(keyFile)) {
    const key = readFileSync(keyFile, "utf8").trim();
    if (key.length < MIN_MASTER_KEY_LENGTH) {
      throw new ValidationError(`Master key file ${keyFile} is too short or corrupted`);
    }
    return { key, source: "file" };
  }

  if (options.allowGenerated === false) {
    throw new ValidationError(
      `No master key available: set ${envVarName} or provide ${keyFile}`,
    );
  }

  mkdirSync(dataDir, { recursive: true });
  const key = randomBytes(32).toString("base64");
  writeFileSync(keyFile, key, { mode: 0o600 });
  return { key, source: "generated" };
}