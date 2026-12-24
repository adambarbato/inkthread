import { expect, test } from "bun:test";
import { validateReturnTo } from "../src/github-auth";

test("OAuth return paths stay on the review origin after URL normalization", () => {
  expect(validateReturnTo("/org/repo/pull/3?file=a.md")).toBe(
    "/org/repo/pull/3?file=a.md",
  );
  expect(validateReturnTo("/nested/..//other.example")).toBe("/");
});
