import { requestUrl, RequestUrlParam } from "obsidian";
import type {
  Task,
  Project,
  Label,
  Section,
  CustomField,
  SyncRequest,
  SyncResponse,
} from "./types";
import { normalizeServerUrl } from "./serverurl";
import { ApiError, INVALID_RESPONSE } from "./neterror";

// Declared in neterror.ts (a pure module): every caller that imported it from
// here keeps working.
export { ApiError };

export class OpenTodoAPI {
  constructor(
    private serverUrl: string,
    private token: string,
  ) {}

  updateCredentials(serverUrl: string, token: string) {
    this.serverUrl = serverUrl;
    this.token = token;
  }

  get configured(): boolean {
    // A blank or whitespace server URL normalises to "": not configured.
    return normalizeServerUrl(this.serverUrl).length > 0 && this.token.length > 0;
  }

  private baseUrl(): string {
    return normalizeServerUrl(this.serverUrl);
  }

  private async request<T>(path: string, options: Partial<RequestUrlParam> = {}): Promise<T> {
    const url = this.baseUrl() + path;
    const resp = await requestUrl({
      url,
      method: options.method ?? "GET",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        ...options.headers,
      },
      body: options.body,
      throw: false,
    });
    if (resp.status >= 400) {
      // Error bodies are JSON when the server explains itself, but a proxy
      // or a bare status can answer with something else (or nothing): parse
      // by hand so the status still surfaces instead of a JSON error.
      type ErrorBody = { error?: { code?: string; message?: string } } | null;
      let body: ErrorBody = null;
      try {
        body = JSON.parse(resp.text || "null") as ErrorBody;
      } catch {
        body = null;
      }
      const msg = body?.error?.message ?? (resp.text || `HTTP ${resp.status}`);
      // The code rides along: a 403 forbidden (the role refuses this write)
      // and a 403 insufficient_scope (a read token) are not the same failure
      // for the outbox (see classifyError).
      throw new ApiError(resp.status, `OpenTodo API ${resp.status}: ${msg}`, body?.error?.code);
    }
    // 204 No Content (DELETE) answers with an empty body: resp.json would
    // throw "Unexpected end of JSON input" on a request that succeeded.
    if (!resp.text.trim()) return undefined as T;
    try {
      return JSON.parse(resp.text) as T;
    } catch {
      // A captive portal (or a proxy) answering 200 + HTML in place of the
      // server. Nothing can be read from the answer, and the write cannot be
      // confirmed either: reported as an unreachable server (see
      // isOfflineFailure) so it waits in the outbox instead of escaping as a
      // SyntaxError that no caller would queue.
      throw new Error(`OpenTodo API ${resp.status}: ${INVALID_RESPONSE}`);
    }
  }

  async healthz(): Promise<{ version: string }> {
    return this.request("/healthz");
  }

  async me(): Promise<Record<string, unknown>> {
    return this.request("/api/v1/me");
  }

  /**
   * `completed_after` / `completed_before` take a date, a time or unix ms; a
   * bare date is midnight in `timezone` (an IANA zone name), UTC without it.
   */
  async getTasks(params?: {
    completed_after?: string;
    completed_before?: string;
    timezone?: string;
  }): Promise<Task[]> {
    let qs = "";
    if (params) {
      const parts: string[] = [];
      if (params.completed_after) parts.push(`completed_after=${encodeURIComponent(params.completed_after)}`);
      if (params.completed_before) parts.push(`completed_before=${encodeURIComponent(params.completed_before)}`);
      if (params.timezone) parts.push(`timezone=${encodeURIComponent(params.timezone)}`);
      if (parts.length) qs = "?" + parts.join("&");
    }
    const resp = await this.request<{ tasks: Task[] }>(`/api/v1/tasks${qs}`);
    return resp.tasks ?? [];
  }

  /** GET /api/v1/tasks/{id} - the task as the server holds it (404 when gone). */
  async getTask(id: string): Promise<Task> {
    return this.request<Task>(`/api/v1/tasks/${encodeURIComponent(id)}`);
  }

  async getProjects(): Promise<Project[]> {
    const resp = await this.request<{ projects: Project[] }>("/api/v1/projects");
    return resp.projects ?? [];
  }

  async getLabels(): Promise<Label[]> {
    const resp = await this.request<{ labels: Label[] }>("/api/v1/labels");
    return resp.labels ?? [];
  }

  async getSections(): Promise<Section[]> {
    const resp = await this.request<{ sections: Section[] }>("/api/v1/sections");
    return resp.sections ?? [];
  }

  /** GET /api/v1/fields - the custom field definitions of the account. */
  async getFields(): Promise<CustomField[]> {
    const resp = await this.request<{ fields: CustomField[] }>("/api/v1/fields");
    return resp.fields ?? [];
  }

  /**
   * GET /api/v1/time-entries - the tracked time the account can read, newest
   * first, page by page (`nextCursor`). The entries come in the REST shape
   * (camelCase, `minutes` computed by the server); the engine keeps the two
   * dates it needs.
   */
  async getTimeEntries(params?: { cursor?: string; limit?: number }): Promise<{
    entries: Array<{
      id: string;
      taskId?: string;
      startedAt?: number;
      endedAt?: number | null;
    }>;
    nextCursor?: string;
  }> {
    const parts: string[] = [];
    if (params?.cursor) parts.push(`cursor=${encodeURIComponent(params.cursor)}`);
    if (params?.limit) parts.push(`limit=${params.limit}`);
    const qs = parts.length ? "?" + parts.join("&") : "";
    const resp = await this.request<{
      entries?: Array<{
        id: string;
        taskId?: string;
        startedAt?: number;
        endedAt?: number | null;
      }>;
      nextCursor?: string;
    }>(`/api/v1/time-entries${qs}`);
    return { entries: resp.entries ?? [], nextCursor: resp.nextCursor };
  }

  /**
   * `idempotencyKey` is sent as Idempotency-Key: the server derives the new
   * task id from it, so retrying the same creation (offline outbox replay,
   * lost response) cannot create a duplicate. Same key with a different body
   * answers 409 idempotency_conflict.
   */
  async createTask(task: Partial<Task> & { title: string }, idempotencyKey?: string): Promise<Task> {
    return this.request<Task>("/api/v1/tasks", {
      method: "POST",
      body: JSON.stringify(task),
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
    });
  }

  /**
   * POST /api/v1/projects - a name is all the server needs (201).
   * `idempotencyKey` works as on createTask: a retry of the same creation
   * (the POST may have succeeded even though the answer never came back)
   * returns that project instead of creating a second one.
   */
  async createProject(name: string, idempotencyKey?: string): Promise<Project> {
    return this.request<Project>("/api/v1/projects", {
      method: "POST",
      body: JSON.stringify({ name }),
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
    });
  }

  /**
   * POST /api/v1/labels - a name is all the server needs. An existing label
   * of the same name in the workspace is returned as is (200, not 201).
   * `idempotencyKey` as on createProject.
   */
  async createLabel(name: string, idempotencyKey?: string): Promise<Label> {
    return this.request<Label>("/api/v1/labels", {
      method: "POST",
      body: JSON.stringify({ name }),
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
    });
  }

  async updateTask(id: string, patch: Partial<Task>): Promise<Task> {
    return this.request<Task>(`/api/v1/tasks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  }

  async deleteTask(id: string): Promise<void> {
    await this.request<unknown>(`/api/v1/tasks/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }

  async sync(req: SyncRequest): Promise<SyncResponse> {
    return this.request<SyncResponse>("/api/v1/sync", {
      method: "POST",
      body: JSON.stringify(req),
    });
  }

}
