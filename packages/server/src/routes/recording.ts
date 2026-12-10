import { NotFoundError } from "@sentinelqa/core";
import type { FastifyInstance } from "fastify";
import { getActiveRecording, performRecordingInteraction, stopRecording } from "../jobs/recording.js";
import { ServiceUnavailableError } from "../errors.js";
import type { ServerDeps } from "../types.js";

/**
 * Live recording control routes (instructions §12, Phase 4). The recording
 * runs inside a "record" job; these endpoints let the QA drive the recorded
 * page (bounded interaction channel) and gracefully stop the recording,
 * which finalizes conversion + persistence inside the job handler.
 */

export function registerRecordingRoutes(app: FastifyInstance, deps: ServerDeps): void {
  if (deps.jobManager === undefined) {
    // Recording requires the job manager; routes stay registered but fail.
    void deps;
  }

  function requireJob(id: string): void {
    if (deps.jobs.get(id) === undefined) {
      throw new NotFoundError(`Job ${id} not found`);
    }
  }

  function requireActiveRecording(jobId: string) {
    requireJob(jobId);
    const active = getActiveRecording(jobId);
    if (active === undefined) {
      throw new NotFoundError(`No active recording for job ${jobId}`);
    }
    return active;
  }

  /** One bounded QA interaction on the live recorded page (testid-only). */
  app.post("/api/jobs/:id/recording/interactions", async (request) => {
    const { id } = request.params as { id: string };
    requireActiveRecording(id);
    await performRecordingInteraction(id, request.body);
    return { ok: true, recorded: true };
  });

  /** Gracefully stops the recording; the job finalizes (convert + persist). */
  app.post("/api/jobs/:id/recording/stop", async (request) => {
    const { id } = request.params as { id: string };
    requireActiveRecording(id);
    stopRecording(id);
    return { ok: true, stopping: true };
  });

  /** Live recording status (page URL + action count so far). */
  app.get("/api/jobs/:id/recording", async (request) => {
    const { id } = request.params as { id: string };
    const active = getActiveRecording(id);
    if (active === undefined) {
      throw new ServiceUnavailableError(`No active recording for job ${id}`);
    }
    return {
      jobId: active.jobId,
      recordingId: active.recorder.recordingId,
      startUrl: active.startUrl,
      currentUrl: active.recorder.page.url(),
      actionCount: active.recorder.actions.length,
      actions: active.recorder.actions,
      stopRequested: active.stopRequested,
    };
  });
}
