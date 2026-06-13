import { test, expect, describe } from "bun:test";
import { shouldIgnore, normalizePath, getRelativePath, getAbsolutePath } from "../src/utils";

describe("Utils - Ignore patterns", () => {
  test("should ignore default patterns", () => {
    expect(shouldIgnore("node_modules/lodash/index.js")).toBe(true);
    expect(shouldIgnore(".git/config")).toBe(true);
    expect(shouldIgnore(".DS_Store")).toBe(true);
    expect(shouldIgnore("subfolder/.DS_Store")).toBe(true);
  });

  test("should ignore obsidian workspace files", () => {
    expect(shouldIgnore(".obsidian/workspace")).toBe(true);
    expect(shouldIgnore(".obsidian/workspace.json")).toBe(true);
  });

  test("should NOT ignore standard obsidian folders and files", () => {
    expect(shouldIgnore(".obsidian/appearance.json")).toBe(false);
    expect(shouldIgnore(".obsidian/plugins/dataview/main.js")).toBe(false);
    expect(shouldIgnore("Notes/Work.md")).toBe(false);
  });

  test("should handle custom ignore patterns", () => {
    const custom = ["*.log", "private/*"];
    expect(shouldIgnore("logs/error.log", custom)).toBe(true);
    expect(shouldIgnore("private/secret.md", custom)).toBe(true);
    expect(shouldIgnore("public/info.md", custom)).toBe(false);
  });
});
