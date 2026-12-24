import { checkHosted } from "./hosted-smoke";
import { chromium } from "playwright";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import pkg from "../package.json";

const cwd = mkdtempSync(join(tmpdir(), "proposal-smoke-"));
const archive = resolve("proposal-review-" + pkg.version + ".tgz");
try {
  await Bun.write(join(cwd, "package.json"), '{"private":true}');
  const install = Bun.spawnSync(
    ["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", archive],
    { cwd },
  );
  assert.equal(install.exitCode, 0, install.stderr.toString());
  await checkHosted(cwd);
  const bin = join(cwd, "node_modules/.bin/proposal-review");
  assert.equal(
    Bun.spawnSync([bin, "--version"], { cwd }).stdout.toString().trim(),
    pkg.version,
  );
  const demo = Bun.spawn([bin, "--demo", "--no-open"], {
    cwd,
    env: {
      ...process.env,
      TMPDIR: cwd,
      PROPOSAL_REVIEW_DB: join(cwd, "demo.db"),
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  try {
    const href = new TextDecoder()
      .decode((await demo.stdout.getReader().read()).value)
      .trim();
    const launch = await fetch(href, { redirect: "manual" });
    assert.equal(launch.status, 303);
    const cookie = launch.headers.get("set-cookie")!.split(";")[0];
    const info = await fetch(new URL("/api/review", href), {
      headers: { cookie },
    });
    assert.equal(info.status, 200);
    assert.match(
      ((await info.json()) as { source: string }).source,
      /Retry stalled jobs/,
    );
  } finally {
    demo.kill();
    await demo.exited;
  }
  const file = join(cwd, "node_modules/proposal-review/examples/retries.md");
  const child = Bun.spawn(
    [join(cwd, "node_modules/.bin/proposal-review"), file, "--no-open"],
    {
      cwd,
      env: { ...process.env, PROPOSAL_REVIEW_DB: join(cwd, "notes.db") },
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  try {
    const first = await child.stdout.getReader().read();
    const launch = new TextDecoder().decode(first.value).trim();
    assert(launch.startsWith("http://127.0.0.1:"));
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
      });
      page.setDefaultTimeout(8000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error")
          console.error(m.text().replace(/session=[^ ]+/g, "session=..."));
      });
      await page.route("**/*", (route) => {
        if (new URL(route.request().url()).origin !== new URL(launch).origin) {
          errors.push("unexpected external request");
          return route.abort();
        }
        return route.continue();
      });
      await page.goto(launch);
      await page
        .locator("h1")
        .filter({ hasText: "Retry stalled jobs" })
        .first()
        .waitFor();
      await page
        .getByText("Start with one export worker.", { exact: false })
        .first()
        .waitFor();
      await page.waitForFunction(() =>
        Array.from(document.images).some((img) => img.naturalWidth > 0),
      );
      await page
        .getByRole("button", { name: "Comment on step" })
        .first()
        .click();
      await page.locator("#draft-feedback").fill("Check the lease boundary");
      await page.getByRole("button", { name: "Save note" }).click();
      await page
        .getByText("Check the lease boundary", { exact: true })
        .first()
        .waitFor();
      await page.reload();
      await page
        .getByText("Check the lease boundary", { exact: true })
        .first()
        .waitFor();
      await page
        .locator("p")
        .filter({ hasText: "Retry once after" })
        .first()
        .evaluate((p) => {
          const range = document.createRange();
          range.setStart(
            document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode()!,
            "Retry once ".length,
          );
          range.setEnd(
            document
              .createTreeWalker(
                p.querySelector("strong")!,
                NodeFilter.SHOW_TEXT,
              )
              .nextNode()!,
            "after 30 seconds".length,
          );
          window.getSelection()!.removeAllRanges();
          window.getSelection()!.addRange(range);
          p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        });
      await page.locator("#draft-feedback").fill("Clarify timeout");
      await page.getByRole("button", { name: "Save note" }).click();
      await page
        .getByText("Clarify timeout", { exact: true })
        .first()
        .waitFor();
      await page.getByRole("button", { name: "Copy feedback" }).click();
      assert(
        (await page.getByLabel("Feedback preview").inputValue()).includes(
          "after 30 seconds",
        ),
      );
      assert(
        (await page.getByLabel("Feedback preview").inputValue()).includes(
          "Line 5",
        ),
      );
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      const editor = page.locator(".cm-content");
      await editor.click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("Home");
      await page.keyboard.insertText("A test edit ");
      await page.getByRole("button", { name: "Save changes" }).click();
      await page.getByText("Saved", { exact: true }).first().waitFor();
      assert(readFileSync(file, "utf8").includes("A test edit"));
      assert.deepEqual(errors, []);
      console.log("Packed CLI passed browser smoke test");
    } finally {
      await browser.close();
    }
  } finally {
    child.kill();
    await child.exited;
  }
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
