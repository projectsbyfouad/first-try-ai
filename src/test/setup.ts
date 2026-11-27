import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom does not implement the browser scrolling method used by the chat list.
Object.defineProperty(HTMLElement.prototype, "scrollTo", {
  configurable: true,
  value: () => {},
});

// Unmount page trees between tests so pending effects and event handlers from
// one flow cannot leak into another.
afterEach(() => {
  cleanup();
  localStorage.clear();
});
