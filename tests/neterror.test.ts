import { describe, it, expect } from "vitest";
import {
  errorMessage,
  isNetworkError,
  isOfflineFailure,
  classifyError,
  ApiError,
  INVALID_RESPONSE,
} from "../src/neterror";
import { ApiError as ApiErrorFromApi } from "../src/api";

describe("errorMessage", () => {
  it("takes the message of an Error", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
  });

  it("keeps a thrown string as is", () => {
    expect(errorMessage("plain failure")).toBe("plain failure");
  });

  it("stringifies anything else", () => {
    expect(errorMessage(42)).toBe("42");
    expect(errorMessage(null)).toBe("null");
    expect(errorMessage(undefined)).toBe("undefined");
    expect(errorMessage({ status: 502 })).toBe("[object Object]");
  });

  it("an Error subclass (the API error) reports its message", () => {
    class ApiErrorLike extends Error {}
    expect(errorMessage(new ApiErrorLike("OpenTodo API 409: conflict"))).toBe(
      "OpenTodo API 409: conflict",
    );
  });
});

describe("isNetworkError", () => {
  it("recognises the messages requestUrl throws when the network is gone", () => {
    expect(isNetworkError("net::ERR_INTERNET_DISCONNECTED")).toBe(true);
    expect(isNetworkError("net::ERR_CONNECTION_REFUSED")).toBe(true);
    expect(isNetworkError("getaddrinfo ENOTFOUND to2.example")).toBe(true);
    expect(isNetworkError("Failed to fetch")).toBe(true);
    expect(isNetworkError("socket hang up")).toBe(true);
  });

  it("does not mistake an HTTP error for a network failure", () => {
    expect(isNetworkError("OpenTodo API 401: unauthorized")).toBe(false);
    expect(isNetworkError("OpenTodo API 400: name must not be blank")).toBe(false);
  });
});

describe("isOfflineFailure", () => {
  it("covers the network failures and a 2xx that is not the API's JSON", () => {
    expect(isOfflineFailure("net::ERR_INTERNET_DISCONNECTED")).toBe(true);
    expect(isOfflineFailure("Failed to fetch")).toBe(true);
    expect(isOfflineFailure(`OpenTodo API 200: ${INVALID_RESPONSE}`)).toBe(true);
  });

  it("leaves the server's own refusals out", () => {
    expect(isOfflineFailure("OpenTodo API 400: name must not be blank")).toBe(false);
    expect(isOfflineFailure("OpenTodo API 502: <html>bad gateway</html>")).toBe(false);
    expect(isOfflineFailure(INVALID_RESPONSE.replace("body is not JSON", "HTML"))).toBe(false);
  });
});

describe("classifyError", () => {
  it("says retry for a network failure or a captive portal", () => {
    expect(classifyError(new Error("net::ERR_INTERNET_DISCONNECTED"))).toBe("retry");
    expect(classifyError(new Error("Failed to fetch"))).toBe("retry");
    expect(classifyError(new Error(`OpenTodo API 200: ${INVALID_RESPONSE}`))).toBe("retry");
    // A bare string is classified from its message too.
    expect(classifyError("getaddrinfo ENOTFOUND to2.example")).toBe("retry");
  });

  it("says retry for a server having a bad moment (5xx, 429, 408)", () => {
    for (const status of [500, 502, 503, 429, 408]) {
      expect(classifyError(new ApiError(status, `OpenTodo API ${status}: not now`)), String(status))
        .toBe("retry");
    }
  });

  it("says credentials for a refused token, and for a 403 about the connection", () => {
    expect(classifyError(new ApiError(401, "OpenTodo API 401: invalid token"))).toBe("credentials");
    // The whole queue would fail the same way: read token, demo instance,
    // workspace-limited token outside its workspaces.
    expect(classifyError(new ApiError(403, "OpenTodo API 403: read token", "insufficient_scope")))
      .toBe("credentials");
    expect(classifyError(new ApiError(403, "OpenTodo API 403: demo", "demo_restricted")))
      .toBe("credentials");
    // No code at all (a proxy, a bare status): unknown, the queue is kept.
    expect(classifyError(new ApiError(403, "OpenTodo API 403: forbidden"))).toBe("credentials");
  });

  it("says refused for the 403 of an operation the role refuses (B75)", () => {
    // A shared project's role table answers 403 forbidden to a write the
    // account may not make, with a full token that is fine everywhere else:
    // one op is dropped and reported, the queue goes on.
    expect(classifyError(new ApiError(403, "OpenTodo API 403: forbidden", "forbidden")))
      .toBe("refused");
    expect(classifyError(new ApiError(403, "OpenTodo API 403: not permitted", "not_permitted")))
      .toBe("refused");
  });

  it("says gone for a 404", () => {
    expect(classifyError(new ApiError(404, "OpenTodo API 404: not found"))).toBe("gone");
  });

  it("says refused for any other answer, and for an unknown failure", () => {
    for (const status of [400, 409, 422]) {
      expect(classifyError(new ApiError(status, `OpenTodo API ${status}: nope`)), String(status))
        .toBe("refused");
    }
    // A message from another platform (not in the network regex) is read as a
    // refusal: the write is not queued (the documented limit of the regex).
    expect(classifyError(new Error("boom"))).toBe("refused");
    expect(classifyError({ status: 502 })).toBe("refused");
  });

  it("api.ts re-exports the very same ApiError class", () => {
    // classifyError tests `instanceof ApiError`: a second class would let an
    // error thrown by the API fall through to "refused".
    expect(ApiErrorFromApi).toBe(ApiError);
  });
});
