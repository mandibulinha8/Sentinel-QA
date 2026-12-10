import { z } from "zod";
import { ID_PATTERN } from "./patterns.js";

/** Shared primitive contracts used across packages (ADR-0005). */

export const isoDatetimeSchema = z.iso.datetime();
export type IsoDateTime = string;

export const idSchema = z
  .string()
  .regex(ID_PATTERN, "Expected a SentinelQA identifier in the form prefix_body");

export const prioritySchema = z.enum(["low", "medium", "high", "critical"]);
export type Priority = z.infer<typeof prioritySchema>;

export const riskLevelSchema = z.enum(["low", "medium", "high", "critical"]);
export type RiskLevel = z.infer<typeof riskLevelSchema>;

export const approvalStatusSchema = z.enum([
  "draft",
  "pending-approval",
  "approved",
  "rejected",
  "deprecated",
]);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

/** Metadata present on every persisted entity. */
export const entityMetaSchema = z.object({
  id: idSchema,
  createdAt: isoDatetimeSchema,
  updatedAt: isoDatetimeSchema,
});
export type EntityMeta = z.infer<typeof entityMetaSchema>;

export const paginationSchema = z.object({
  limit: z.number().int().min(1).max(500).default(50),
  offset: z.number().int().min(0).default(0),
});
export type Pagination = z.infer<typeof paginationSchema>;

export const pageSchema = <T extends z.ZodType>(itemSchema: T) =>
  z.object({
    items: z.array(itemSchema),
    total: z.number().int().min(0),
    limit: z.number().int().min(1),
    offset: z.number().int().min(0),
  });