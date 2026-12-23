// Runs before every web test file: fills in what jsdom lacks and the components call, makes any
// unmocked request fail loudly, and cleans up between tests.
import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

// Hub.tsx keeps the selected tab in view.
Element.prototype.scrollIntoView = vi.fn();

// Theme and layout checks: nothing matches.
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }),
});

// Tests never use the network: every API call is mocked, and anything that isn't fails here.
globalThis.fetch = (async (input: RequestInfo | URL) => {
  throw new Error(`Tests never use the network (fetch ${String(input)})`);
}) as typeof fetch;

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});
