import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DecryptError, ValidationError } from "@sentinelqa/core";
import {
  CryptoBox,
  MASTER_KEY_FILE_NAME,
  isEncryptedBlob,
  loadOrCreateMasterKey,
} from "./crypto.js";

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sentinelqa-crypto-"));
  tempDirs.push(dir);
  return dir;
}

describe("CryptoBox", () => {
  it("round-trips plaintexts (including empty strings and unicode)", () => {
    const box = new CryptoBox("master-key-for-tests-1234");
    for (const plaintext of ["", "s3cr3t-password", "contraseña-ñé-😊", "x".repeat(5000)]) {
      const blob = box.encrypt(plaintext);
      expect(isEncryptedBlob(blob)).toBe(true);
      expect(box.decrypt(blob)).toBe(plaintext);
    }
  });

  it("produces different blobs for the same plaintext (random salt/iv)", () => {
    const box = new CryptoBox("master-key-for-tests-1234");
    const a = box.encrypt("same");
    const b = box.encrypt("same");
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.salt).not.toBe(b.salt);
  });

  it("rejects a wrong master key", () => {
    const box = new CryptoBox("master-key-for-tests-1234");
    const blob = box.encrypt("top-secret");
    const wrong = new CryptoBox("another-master-key-9999");
    expect(() => wrong.decrypt(blob)).toThrow(DecryptError);
  });

  it("detects tampered ciphertext and tags", () => {
    const box = new CryptoBox("master-key-for-tests-1234");
    const blob = box.encrypt("top-secret");

    const tamperedCipher = { ...blob, ciphertext: bufferSwap(blob.ciphertext) };
    expect(() => box.decrypt(tamperedCipher)).toThrow(DecryptError);

    const tamperedTag = { ...blob, tag: bufferSwap(blob.tag) };
    expect(() => box.decrypt(tamperedTag)).toThrow(DecryptError);
  });

  it("rejects malformed blobs and short master keys", () => {
    const box = new CryptoBox("master-key-for-tests-1234");
    expect(() => box.decrypt({ v: 2 } as never)).toThrow(DecryptError);
    expect(() => box.decrypt(null as never)).toThrow(DecryptError);
    expect(() => new CryptoBox("short")).toThrow(ValidationError);
    expect(() => new CryptoBox("   ")).toThrow(ValidationError);
  });
});

describe("loadOrCreateMasterKey", () => {
  it("prefers the environment variable", () => {
    const dir = tempDir();
    const result = loadOrCreateMasterKey(dir, {
      env: { SENTINELQA_MASTER_KEY: "env-key-1234567890" },
    });
    expect(result).toEqual({ key: "env-key-1234567890", source: "env" });
  });

  it("rejects a too-short environment key", () => {
    expect(() => loadOrCreateMasterKey(tempDir(), { env: { SENTINELQA_MASTER_KEY: "abc" } })).toThrow(
      ValidationError,
    );
  });

  it("generates a key file once and reuses it afterwards", () => {
    const dir = tempDir();
    const first = loadOrCreateMasterKey(dir, { env: {} });
    expect(first.source).toBe("generated");
    expect(first.key.length).toBeGreaterThanOrEqual(16);

    const keyFile = join(dir, MASTER_KEY_FILE_NAME);
    expect(readFileSync(keyFile, "utf8").trim()).toBe(first.key);

    const second = loadOrCreateMasterKey(dir, { env: {} });
    expect(second).toEqual({ key: first.key, source: "file" });
  });

  it("honors a custom env var name and refuses generation when disabled", () => {
    const dir = tempDir();
    expect(loadOrCreateMasterKey(dir, { env: { MY_KEY: "custom-key-1234567890" }, envVarName: "MY_KEY" }).source).toBe(
      "env",
    );
    expect(() =>
      loadOrCreateMasterKey(dir, { env: {}, allowGenerated: false }),
    ).toThrow(ValidationError);
  });
});

function bufferSwap(base64: string): string {
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length === 0) return base64;
  buffer[0] = (buffer[0]! ^ 0xff) as number;
  return buffer.toString("base64");
}