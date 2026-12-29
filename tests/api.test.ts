import { describe, it, expect, afterEach } from "vitest";
import { OpenTodoAPI, ApiError } from "../src/api";
import { isOfflineFailure } from "../src/neterror";
import { requestUrlStub } from "./stubs/obsidian";

/**
 * A response shaped like Obsidian's RequestUrlResponse: `json` is a getter
 * that parses `text`, so an empty body throws there (the bug this file
 * pins down: DELETE answers 204 with no content).
 */
function fakeResponse(status: number, text: string) {
  return {
    status,
    text,
    get json(): unknown {
      const parsed: unknown = JSON.parse(text);
      return parsed;
    },
  };
}

const api = () => new OpenTodoAPI("https://to2.example", "tok");

afterEach(() => {
  requestUrlStub.respond = null;
});

describe("OpenTodoAPI", () => {
  it("succeeds on a 204 with an empty body (DELETE)", async () => {
    requestUrlStub.respond = () => fakeResponse(204, "");
    await expect(api().deleteTask("t1")).resolves.toBeUndefined();
  });

  it("sends the DELETE on the task path", async () => {
    const seen: Array<{ url?: string; method?: string }> = [];
    requestUrlStub.respond = (params) => {
      seen.push(params as { url?: string; method?: string });
      return fakeResponse(204, "");
    };
    await api().deleteTask("t 1");
    expect(seen[0].method).toBe("DELETE");
    expect(seen[0].url).toBe("https://to2.example/api/v1/tasks/t%201");
  });

  it("parses a JSON body on success", async () => {
    requestUrlStub.respond = () => fakeResponse(200, JSON.stringify({ tasks: [{ id: "t1" }] }));
    expect(await api().getTasks()).toEqual([{ id: "t1" }]);
  });

  it("sends the Idempotency-Key on a project create", async () => {
    const seen: Array<{ headers?: Record<string, string> }> = [];
    requestUrlStub.respond = (params) => {
      seen.push(params as { headers?: Record<string, string> });
      return fakeResponse(201, JSON.stringify({ id: "p1", name: "Jardin" }));
    };
    await api().createProject("Jardin", "key-1");
    expect(seen[0].headers?.["Idempotency-Key"]).toBe("key-1");
  });

  it("sends the Idempotency-Key on a label create", async () => {
    const seen: Array<{ headers?: Record<string, string> }> = [];
    requestUrlStub.respond = (params) => {
      seen.push(params as { headers?: Record<string, string> });
      return fakeResponse(201, JSON.stringify({ id: "l1", name: "urgent" }));
    };
    await api().createLabel("urgent", "key-2");
    expect(seen[0].headers?.["Idempotency-Key"]).toBe("key-2");
  });

  it("sends no Idempotency-Key when the caller gives none", async () => {
    const seen: Array<{ headers?: Record<string, string> }> = [];
    requestUrlStub.respond = (params) => {
      seen.push(params as { headers?: Record<string, string> });
      return fakeResponse(201, JSON.stringify({ id: "p1", name: "Jardin" }));
    };
    await api().createProject("Jardin");
    expect(seen[0].headers?.["Idempotency-Key"]).toBeUndefined();
  });

  it("keeps the server message on an error status", async () => {
    requestUrlStub.respond = () =>
      fakeResponse(400, JSON.stringify({ error: { message: "name must not be blank" } }));
    await expect(api().createProject("")).rejects.toThrow(
      "OpenTodo API 400: name must not be blank",
    );
  });

  it("carries the server's error code with the status (B75)", async () => {
    // The outbox tells a 403 forbidden (the role refuses this write) from a
    // 403 insufficient_scope (a read token) by this code only.
    requestUrlStub.respond = () =>
      fakeResponse(
        403,
        JSON.stringify({ error: { code: "forbidden", message: "a viewer cannot write" } }),
      );
    const err = await api().updateTask("t1", { priority: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(403);
    expect((err as ApiError).code).toBe("forbidden");
    expect((err as Error).message).toBe("OpenTodo API 403: a viewer cannot write");
  });

  it("reports the HTTP status when the error body is not JSON", async () => {
    requestUrlStub.respond = () => fakeResponse(502, "<html>bad gateway</html>");
    const err = await api().getTasks().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
    expect((err as Error).message).toBe("OpenTodo API 502: <html>bad gateway</html>");
  });

  it("reports the HTTP status when the error body is empty", async () => {
    requestUrlStub.respond = () => fakeResponse(500, "");
    const err = await api().getTasks().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(500);
    expect((err as Error).message).toBe("OpenTodo API 500: HTTP 500");
  });

  it("reports a 2xx whose body is not JSON as an unreachable server", async () => {
    // A captive portal answering 200 + HTML: the parse must not escape as a
    // SyntaxError (no caller would queue a write on one), it is thrown as an
    // offline failure.
    requestUrlStub.respond = () => fakeResponse(200, "<html>login to the wifi</html>");
    const err = await api().getTasks().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ApiError);
    expect(isOfflineFailure((err as Error).message)).toBe(true);
  });

  it("normalizes the server URL before building the request", async () => {
    // Same rule as the settings tab (src/serverurl.ts): scheme added, spaces
    // and trailing slashes dropped. A bare host used to fail outright.
    const seen: Array<{ url?: string }> = [];
    requestUrlStub.respond = (params) => {
      seen.push(params as { url?: string });
      return fakeResponse(204, "");
    };
    await new OpenTodoAPI("  to2.example/  ", "tok").deleteTask("t1");
    expect(seen[0].url).toBe("https://to2.example/api/v1/tasks/t1");
  });
});

describe("OpenTodoAPI.getTasks timezone", () => {
  it("sends the timezone the completed bounds are read in", async () => {
    const seen: Array<{ url?: string }> = [];
    requestUrlStub.respond = (params) => {
      seen.push(params as { url?: string });
      return fakeResponse(200, JSON.stringify({ tasks: [] }));
    };
    await api().getTasks({
      completed_after: "2026-12-01",
      completed_before: "2026-12-08",
      timezone: "Europe/Paris",
    });
    const url = seen[0].url ?? "";
    // A bare date is midnight in that zone; without it the server reads UTC.
    expect(url).toContain("completed_after=2026-12-01");
    expect(url).toContain("completed_before=2026-12-08");
    expect(url).toContain("timezone=Europe%2FParis");
  });

  it("sends no timezone when the caller gives none", async () => {
    const seen: Array<{ url?: string }> = [];
    requestUrlStub.respond = (params) => {
      seen.push(params as { url?: string });
      return fakeResponse(200, JSON.stringify({ tasks: [] }));
    };
    await api().getTasks({ completed_after: "2026-12-01" });
    expect(seen[0].url).not.toContain("timezone");
  });
});

describe("OpenTodoAPI custom fields and tracked time", () => {
  it("reads the custom field definitions", async () => {
    requestUrlStub.respond = () =>
      fakeResponse(200, JSON.stringify({ fields: [{ id: "f1", name: "cost", type: "number" }] }));
    expect(await api().getFields()).toEqual([{ id: "f1", name: "cost", type: "number" }]);
  });

  it("pages the tracked time with the cursor it was given", async () => {
    const seen: Array<{ url?: string }> = [];
    requestUrlStub.respond = (params) => {
      seen.push(params as { url?: string });
      return fakeResponse(
        200,
        JSON.stringify({ entries: [{ id: "e1", taskId: "t1", startedAt: 1, endedAt: 2 }], nextCursor: "c2" }),
      );
    };
    const page = await api().getTimeEntries({ cursor: "c1", limit: 500 });
    expect(seen[0].url).toBe("https://to2.example/api/v1/time-entries?cursor=c1&limit=500");
    expect(page.entries[0].taskId).toBe("t1");
    expect(page.nextCursor).toBe("c2");
  });

  it("sends no query string for the first page", async () => {
    const seen: Array<{ url?: string }> = [];
    requestUrlStub.respond = (params) => {
      seen.push(params as { url?: string });
      return fakeResponse(200, JSON.stringify({ entries: [] }));
    };
    const page = await api().getTimeEntries();
    expect(seen[0].url).toBe("https://to2.example/api/v1/time-entries");
    expect(page.entries).toEqual([]);
    expect(page.nextCursor).toBeUndefined();
  });
});

describe("listes REST sans cle (B64)", () => {
  it("rend une liste vide quand la reponse 200 n'a pas la cle", async () => {
    requestUrlStub.respond = () => fakeResponse(200, "{}");
    await expect(api().getTasks()).resolves.toEqual([]);
    await expect(api().getProjects()).resolves.toEqual([]);
    await expect(api().getLabels()).resolves.toEqual([]);
    await expect(api().getSections()).resolves.toEqual([]);
  });
});

describe("configured", () => {
  it("is false for a blank or whitespace server URL (B67)", () => {
    expect(new OpenTodoAPI("", "tok").configured).toBe(false);
    expect(new OpenTodoAPI("   ", "tok").configured).toBe(false);
    expect(new OpenTodoAPI("to2.example", "tok").configured).toBe(true);
    expect(new OpenTodoAPI("to2.example", "").configured).toBe(false);
  });
});
