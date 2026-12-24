#!/usr/bin/env bun
import { run } from "../src/cli.ts";
run(process.argv.slice(2)).catch((error) => {
  console.error("proposal-review:", error.message);
  process.exitCode = 1;
});
