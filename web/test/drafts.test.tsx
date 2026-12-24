// What's typed in a chat: dictated words go after what's there when they arrive, not when talking began.
import { expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useDrafts } from "../src/drafts.ts";

it("adds dictated words after what was typed meanwhile", () => {
  const { result } = renderHook(() => useDrafts(() => {}));
  const atStart = result.current;
  act(() => atStart.addText("a", "Had lunch with Priya."));
  act(() => result.current.setText("a", "Had lunch with Priya. At noon "));
  act(() => atStart.addText("a", "It was sunny."));
  expect(result.current.of("a").text).toBe("Had lunch with Priya. At noon It was sunny.");
  expect(result.current.of("b").text).toBe("");
});
