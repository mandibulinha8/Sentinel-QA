import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import { ErrorState, LoadingState, PageHeader } from "../components/States";

/**
 * AI Test Designer launch page (instructions §8, phase 5): ingest
 * requirements/documents/bugs + QA instructions, then run a "design" job.
 * The job applies deterministic formal techniques (EP, BVA, decision table,
 * state transition, pairwise) and, when a provider is configured, AI model
 * extraction. Generated cases land in the Test Cases section as pending.
 */

interface RequirementDraft {
  id: string;
  title: string;
  description: string;
  source: "story" | "acceptance_criteria" | "functional" | "documentation" | "api_spec" | "qa_instruction" | "bug";
}

const EMPTY_REQUIREMENT: RequirementDraft = { id: "", title: "", description: "", source: "story" };

export function DesignPage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects.list() });
  const [projectId, setProjectId] = useState("");
  const [requirements, setRequirements] = useState<RequirementDraft[]>([{ ...EMPTY_REQUIREMENT }]);
  const [qaInstructions, setQaInstructions] = useState("");
  const [bugsText, setBugsText] = useState("");

  const selectedProjectId = projectId === "" ? (projects.data?.items[0]?.id ?? "") : projectId;

  const launch = useMutation({
    mutationFn: () => {
      const validRequirements = requirements.filter((requirement) => requirement.id.trim() !== "" && requirement.title.trim() !== "");
      // Bugs: one per line, "id | title | description".
      const bugs = bugsText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .map((line, index) => {
          const [id, title, ...rest] = line.split("|").map((part) => part.trim());
          return { id: id ?? `BUG-${index + 1}`, title: title ?? line, description: rest.join(" | ") || line };
        });
      return api.jobs.submit({
        kind: "design",
        projectId: selectedProjectId,
        params: {
          input: {
            requirements: validRequirements,
            bugs,
            ...(qaInstructions.trim() !== "" ? { qaInstructions: qaInstructions.trim() } : {}),
          },
        },
      });
    },
  });

  const updateRequirement = (index: number, patch: Partial<RequirementDraft>): void => {
    setRequirements((current) => current.map((requirement, i) => (i === index ? { ...requirement, ...patch } : requirement)));
  };

  return (
    <>
      <PageHeader
        title="Designer"
        subtitle="Ingest requirements and let deterministic techniques + AI extraction generate structured test cases"
      />

      <div className="card" style={{ maxWidth: 860 }}>
        {projects.isPending && <LoadingState />}
        {projects.isError && <ErrorState error={projects.error} />}
        {projects.isSuccess && projects.data.items.length === 0 && (
          <p className="state error" role="alert" data-testid="design-no-project">
            Create a project first (Projects section) before designing.
          </p>
        )}
        {projects.isSuccess && projects.data.items.length > 0 && (
          <form
            data-testid="design-form"
            onSubmit={(event) => {
              event.preventDefault();
              launch.mutate();
            }}
          >
            <label htmlFor="design-project">Project</label>
            <select
              id="design-project"
              data-testid="design-project-select"
              value={selectedProjectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              {projects.data.items.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>

            <h3>Requirements</h3>
            <div data-testid="requirements-editor">
              {requirements.map((requirement, index) => (
                <div className="form-row" key={index} data-testid="requirement-row">
                  <div>
                    <label htmlFor={`req-id-${index}`}>Id</label>
                    <input
                      id={`req-id-${index}`}
                      data-testid={`requirement-id-${index}`}
                      type="text"
                      placeholder="LOGIN-REQ-1"
                      value={requirement.id}
                      onChange={(event) => updateRequirement(index, { id: event.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor={`req-title-${index}`}>Title</label>
                    <input
                      id={`req-title-${index}`}
                      data-testid={`requirement-title-${index}`}
                      type="text"
                      placeholder="Login"
                      value={requirement.title}
                      onChange={(event) => updateRequirement(index, { title: event.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor={`req-source-${index}`}>Source</label>
                    <select
                      id={`req-source-${index}`}
                      data-testid={`requirement-source-${index}`}
                      value={requirement.source}
                      onChange={(event) => updateRequirement(index, { source: event.target.value as RequirementDraft["source"] })}
                    >
                      <option value="story">story</option>
                      <option value="acceptance_criteria">acceptance criteria</option>
                      <option value="functional">functional</option>
                      <option value="documentation">documentation</option>
                      <option value="api_spec">API spec</option>
                      <option value="qa_instruction">QA instruction</option>
                      <option value="bug">bug</option>
                    </select>
                  </div>
                  <div style={{ flex: 2 }}>
                    <label htmlFor={`req-desc-${index}`}>Description</label>
                    <input
                      id={`req-desc-${index}`}
                      data-testid={`requirement-desc-${index}`}
                      type="text"
                      placeholder="Users sign in with email and password."
                      value={requirement.description}
                      onChange={(event) => updateRequirement(index, { description: event.target.value })}
                    />
                  </div>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="button-link"
              data-testid="requirement-add"
              onClick={() => setRequirements((current) => [...current, { ...EMPTY_REQUIREMENT }])}
            >
              + Add requirement
            </button>

            <label htmlFor="design-qa-instructions">QA instructions (optional)</label>
            <textarea
              id="design-qa-instructions"
              data-testid="design-qa-instructions"
              rows={3}
              placeholder="e.g. Focus on validation edge cases; the app handles Spanish and English."
              value={qaInstructions}
              onChange={(event) => setQaInstructions(event.target.value)}
            />

            <label htmlFor="design-bugs">Historical bugs (one per line: id | title | description)</label>
            <textarea
              id="design-bugs"
              data-testid="design-bugs"
              rows={3}
              placeholder={"BUG-1 | Session leak | Sessions survived logout"}
              value={bugsText}
              onChange={(event) => setBugsText(event.target.value)}
            />

            <p className="muted">
              Techniques applied deterministically: equivalence partitioning, boundary value analysis, decision
              tables, state transitions, pairwise combinations, bug regression and discovered-flow scenarios. AI
              extraction (when configured) only enriches the parameter model — it never invents expected results.
            </p>

            <button type="submit" data-testid="design-submit" disabled={launch.isPending}>
              {launch.isPending ? "Launching…" : "Launch design"}
            </button>
            {launch.isError && <ErrorState error={launch.error} />}
            {launch.isSuccess && (
              <p data-testid="design-launched">
                Design job {launch.data.id} launched — watch progress in the Jobs section; generated cases appear
                under Test Cases (pending approval).
              </p>
            )}
          </form>
        )}
      </div>
    </>
  );
}
