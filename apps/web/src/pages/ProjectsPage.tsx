import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, ApiRequestError } from "../api";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../components/States";

/** Projects section: real CRUD against /api/projects. */
export function ProjectsPage() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.projects.list(),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api.projects.create({
        name: name.trim(),
        ...(description.trim() !== "" ? { description: description.trim() } : {}),
      }),
    onSuccess: () => {
      setName("");
      setDescription("");
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
    onError: (error) => {
      setFormError(error instanceof ApiRequestError ? error.apiError.message : "Unexpected error");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.projects.remove(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["projects"] }),
  });

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (name.trim() === "") {
      setFormError("Name is required");
      return;
    }
    createMutation.mutate();
  };

  return (
    <>
      <PageHeader title="Projects" subtitle="Applications under test" />

      <form className="card form-row" onSubmit={handleSubmit}>
        <input
          placeholder="Project name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          data-testid="project-name-input"
          aria-label="Project name"
        />
        <input
          placeholder="Description (optional)"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          data-testid="project-description-input"
          aria-label="Project description"
        />
        <button type="submit" data-testid="project-create" disabled={createMutation.isPending}>
          {createMutation.isPending ? "Creating…" : "Create project"}
        </button>
        {formError !== null && (
          <p className="error" role="alert" data-testid="project-form-error">
            {formError}
          </p>
        )}
      </form>

      <div className="card">
        {projects.isPending && <LoadingState />}
        {projects.isError && <ErrorState error={projects.error} />}
        {projects.isSuccess && projects.data.items.length === 0 && (
          <EmptyState>No projects yet. Create one to start organizing tests, jobs and AI activity.</EmptyState>
        )}
        {projects.isSuccess && projects.data.items.length > 0 && (
          <table data-testid="projects-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Description</th>
                <th>Created</th>
                <th>ID</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {projects.data.items.map((project) => (
                <tr key={project.id} data-testid="project-row">
                  <td>{project.name}</td>
                  <td className="muted">{project.description ?? "—"}</td>
                  <td className="muted">{new Date(project.createdAt).toLocaleString()}</td>
                  <td>
                    <code>{project.id}</code>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="danger"
                      data-testid={`project-delete-${project.id}`}
                      disabled={deleteMutation.isPending}
                      onClick={() => deleteMutation.mutate(project.id)}
                    >
                      Delete
                    </button>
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