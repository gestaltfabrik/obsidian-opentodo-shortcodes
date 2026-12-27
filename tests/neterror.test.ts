import { describe, it, expect } from "vitest";
import { errorMessage, isNetworkError, isOfflineFailure, INVALID_RESPONSE } from "../src/neterror";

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
