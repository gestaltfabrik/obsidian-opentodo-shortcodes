import { requestUrl, RequestUrlParam } from "obsidian";
import type { Task, Project, Label, Section, SyncRequest, SyncResponse } from "./types";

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
    return this.serverUrl.length > 0 && this.token.length > 0;
  }

  private baseUrl(): string {
    let url = this.serverUrl.trim();
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = "https://" + url;
    }
    return url.replace(/\/+$/, "");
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
      const body = resp.json as { error?: { message?: string } } | null;
      const msg = body?.error?.message ?? resp.text ?? `HTTP ${resp.status}`;
      throw new Error(`OpenTodo API ${resp.status}: ${msg}`);
    }
    return resp.json as T;
  }

  async healthz(): Promise<{ version: string }> {
    return this.request("/healthz");
  }

  async me(): Promise<Record<string, unknown>> {
    return this.request("/api/v1/me");
  }

  async getTasks(params?: { completed_after?: string; completed_before?: string }): Promise<Task[]> {
    let qs = "";
    if (params) {
      const parts: string[] = [];
      if (params.completed_after) parts.push(`completed_after=${encodeURIComponent(params.completed_after)}`);
      if (params.completed_before) parts.push(`completed_before=${encodeURIComponent(params.completed_before)}`);
      if (parts.length) qs = "?" + parts.join("&");
    }
    const resp = await this.request<{ tasks: Task[] }>(`/api/v1/tasks${qs}`);
    return resp.tasks;
  }

  async getProjects(): Promise<Project[]> {
    const resp = await this.request<{ projects: Project[] }>("/api/v1/projects");
    return resp.projects;
  }

  async getLabels(): Promise<Label[]> {
    const resp = await this.request<{ labels: Label[] }>("/api/v1/labels");
    return resp.labels;
  }

  async getSections(): Promise<Section[]> {
    const resp = await this.request<{ sections: Section[] }>("/api/v1/sections");
    return resp.sections;
  }

  async createTask(task: Partial<Task> & { title: string }): Promise<Task> {
    return this.request<Task>("/api/v1/tasks", {
      method: "POST",
      body: JSON.stringify(task),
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

  sseUrl(deviceId: string): string {
    return `${this.baseUrl()}/api/v1/sync/events?device=${encodeURIComponent(deviceId)}`;
  }

  get authHeader(): string {
    return `Bearer ${this.token}`;
  }
}
