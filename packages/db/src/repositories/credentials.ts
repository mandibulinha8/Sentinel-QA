import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ConflictError, NotFoundError, newId, nowIso } from "@sentinelqa/core";
import { CryptoBox, isEncryptedBlob, type EncryptedBlob } from "../crypto.js";
import { isUniqueConstraintError } from "./_util.js";

/**
 * Testing credentials (users/roles) per project.
 *
 * The secret is stored exclusively as an EncryptedBlob; records returned by
 * this repository never contain plaintext. `revealSecret` decrypts on demand.
 */

export interface CredentialRecord {
  id: string;
  projectId: string;
  environmentId: string | null;
  name: string;
  username: string | null;
  role: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCredentialInput {
  projectId: string;
  name: string;
  secret: string;
  username?: string | null;
  role?: string | null;
  environmentId?: string | null;
}

export interface UpdateCredentialInput {
  name?: string;
  username?: string | null;
  role?: string | null;
  environmentId?: string | null;
  secret?: string;
}

interface CredentialRow {
  id: string;
  project_id: string;
  environment_id: string | null;
  name: string;
  username: string | null;
  secret_encrypted: string;
  role: string | null;
  created_at: string;
  updated_at: string;
}

function toRecord(row: CredentialRow): CredentialRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    environmentId: row.environment_id,
    name: row.name,
    username: row.username,
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface CredentialsRepository {
  create(input: CreateCredentialInput): CredentialRecord;
  get(id: string): CredentialRecord | undefined;
  revealSecret(id: string): string;
  listByProject(projectId: string): CredentialRecord[];
  update(id: string, patch: UpdateCredentialInput): CredentialRecord | undefined;
  remove(id: string): boolean;
}

export function createCredentialsRepository(db: DatabaseSync, cryptoBox: CryptoBox): CredentialsRepository {
  function getRow(id: string): CredentialRow | undefined {
    return db.prepare("SELECT * FROM credentials WHERE id = ?").get(id) as CredentialRow | undefined;
  }

  function get(id: string): CredentialRecord | undefined {
    const row = getRow(id);
    return row === undefined ? undefined : toRecord(row);
  }

  return {
    get,
    create(input) {
      const id = newId("cred");
      const timestamp = nowIso();
      const blob = cryptoBox.encrypt(input.secret);
      try {
        db.prepare(
          `INSERT INTO credentials
             (id, project_id, environment_id, name, username, secret_encrypted, role, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.projectId,
          input.environmentId ?? null,
          input.name.trim(),
          input.username ?? null,
          JSON.stringify(blob),
          input.role ?? null,
          timestamp,
          timestamp,
        );
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictError(`Credential "${input.name}" already exists in this project`, {
            cause: error,
          });
        }
        throw error;
      }
      return get(id)!;
    },
    revealSecret(id) {
      const row = getRow(id);
      if (row === undefined) {
        throw new NotFoundError(`Credential ${id} not found`);
      }
      const blob = JSON.parse(row.secret_encrypted) as unknown;
      if (!isEncryptedBlob(blob)) {
        throw new Error(`Credential ${id} has a malformed encrypted secret`);
      }
      return cryptoBox.decrypt(blob as EncryptedBlob);
    },
    listByProject(projectId) {
      const rows = db
        .prepare("SELECT * FROM credentials WHERE project_id = ? ORDER BY name")
        .all(projectId) as unknown as CredentialRow[];
      return rows.map(toRecord);
    },
    update(id, patch) {
      const existing = getRow(id);
      if (existing === undefined) return undefined;

      const sets: string[] = [];
      const values: SQLInputValue[] = [];
      if (patch.name !== undefined) {
        sets.push("name = ?");
        values.push(patch.name.trim());
      }
      if (patch.username !== undefined) {
        sets.push("username = ?");
        values.push(patch.username);
      }
      if (patch.role !== undefined) {
        sets.push("role = ?");
        values.push(patch.role);
      }
      if (patch.environmentId !== undefined) {
        sets.push("environment_id = ?");
        values.push(patch.environmentId);
      }
      if (patch.secret !== undefined) {
        sets.push("secret_encrypted = ?");
        values.push(JSON.stringify(cryptoBox.encrypt(patch.secret)));
      }
      if (sets.length === 0) return toRecord(existing);

      sets.push("updated_at = ?");
      values.push(nowIso());
      values.push(id);
      try {
        db.prepare(`UPDATE credentials SET ${sets.join(", ")} WHERE id = ?`).run(...values);
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictError("Credential name already exists in this project", { cause: error });
        }
        throw error;
      }
      return get(id);
    },
    remove(id) {
      const result = db.prepare("DELETE FROM credentials WHERE id = ?").run(id);
      return Number(result.changes) > 0;
    },
  };
}