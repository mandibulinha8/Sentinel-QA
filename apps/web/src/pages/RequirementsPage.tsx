import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type DesignStatus } from "../api";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../components/States";

/**
 * Requirements review (instructions §8, phase 5): the ingested requirements
 * that test cases trace to, with their own approval lifecycle.
 */

const STATUS_FILTERS: Array<{ value: DesignStatus | ""; label: string }> = [
  { value: "", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];

export function RequirementsPage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects.list() });
  const queryClient = useQueryClient();
  const [projectId, setProjectId] = useState("");
  const [status, setStatus] = useState<DesignStatus | "">("");

  const selectedProjectId = projectId === "" ? (projects.data?.items[0]?.id ?? "") : projectId;

  const requirements = useQuery({
    queryKey: ["requirements", selectedProjectId, status],
    queryFn: () => api.design.requirements(selectedProjectId, status === "" ? {} : { status }),
    enabled: selectedProjectId !== "",
  });

  const setStatusMutation = useMutation({
    mutationFn: ({ requirementId, status: next }: { requirementId: string; status: DesignStatus }) =>
      api.design.setRequirementStatus(selectedProjectId, requirementId, next),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["requirements", selectedProjectId] });
    },
  });

  return (
    <>
      <PageHeader
        title="Requirements"
        subtitle="Ingested requirements that generated test cases trace to (traceability anchors)"
      />

      <div className="card" style={{ maxWidth: 960 }}>
        {projects.isPending && <LoadingState />}
        {projects.isError && <ErrorState error={projects.error} />}
        {projects.isSuccess && projects.data.items.length > 0 && (
          <div className="form-row">
            <div>
              <label htmlFor="requirements-project">Project</label>
              <select
                id="requirements-project"
                data-testid="requirements-project-select"
                value={selectedProjectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                {projects.data.items.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="requirements-status">Status</label>
              <select
                id="requirements-status"
                data-testid="requirements-status-select"
                value={status}
                onChange={(event) => setStatus(event.target.value as DesignStatus | "")}
              >
                {STATUS_FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {requirements.isPending && <LoadingState />}
        {requirements.isError && <ErrorState error={requirements.error} />}
        {requirements.isSuccess && requirements.data.items.length === 0 && (
          <EmptyState>No requirements yet — ingest them in the Designer section.</EmptyState>
        )}
        {requirements.isSuccess && requirements.data.items.length > 0 && (
          <table data-testid="requirements-table">
            <thead>
              <tr>
                <th>Id</th>
                <th>Title</th>
                <th>Description</th>
                <th>Source</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {requirements.data.items.map((requirement) => (
                <tr key={requirement.id} data-testid="requirement-row">
                  <td>{requirement.id}</td>
                  <td>{requirement.title}</td>
                  <td>{requirement.description}</td>
                  <td>{requirement.source}</td>
                  <td>
                    <span className={`badge badge-${requirement.status}`} data-testid={`requirement-status-${requirement.id}`}>
                      {requirement.status}
                    </span>
                  </td>
                  <td>
                    <div className="row-gap">
                      <button
                        type="button"
                        data-testid={`requirement-approve-${requirement.id}`}
                        onClick={() => setStatusMutation.mutate({ requirementId: requirement.id, status: "approved" })}
                        disabled={requirement.status === "approved" || setStatusMutation.isPending}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="button-link"
                        onClick={() => setStatusMutation.mutate({ requirementId: requirement.id, status: "pending" })}
                        disabled={requirement.status === "pending" || setStatusMutation.isPending}
                      >
                        Pending
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
