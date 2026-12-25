import { checkDiscussion } from "./discussion-smoke";
import { checkHosted } from "./hosted-smoke";
import { chromium } from "playwright";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import pkg from "../package.json";

const cwd = mkdtempSync(join(tmpdir(), "inkthread-smoke-"));
const archive = resolve("inkthread-" + pkg.version + ".tgz");
try {
  await Bun.write(join(cwd, "package.json"), '{"private":true}');
  const install = Bun.spawnSync(
    ["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", archive],
    { cwd },
  );
  assert.equal(install.exitCode, 0, install.stderr.toString());
  await checkHosted(cwd);
  const bin = join(cwd, "node_modules/.bin/inkthread");
  assert.equal(
    Bun.spawnSync([bin, "--version"], { cwd }).stdout.toString().trim(),
    pkg.version,
  );
  const demo = Bun.spawn([bin, "--demo", "--no-open"], {
    cwd,
    env: {
      ...process.env,
      TMPDIR: cwd,
      INKTHREAD_DB: join(cwd, "demo.db"),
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
  const file = join(cwd, "node_modules/inkthread/examples/retries.md");
  const agent = Bun.spawn([bin, file, "--wait", "--json", "--no-open"], {
    cwd,
    env: { ...process.env, INKTHREAD_DB: join(cwd, "agent.db") },
    stderr: "pipe",
    stdout: "pipe",
  });
  try {
    const url = new TextDecoder()
      .decode((await agent.stderr.getReader().read()).value)
      .trim();
    const session = await fetch(url, { redirect: "manual" });
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const headers = {
      cookie,
      origin: new URL(url).origin,
      "Content-Type": "application/json",
      "X-Review": "1",
    };
    const review = (await (
      await fetch(new URL("/api/review", url), { headers })
    ).json()) as { revision: string; path: string };
    const note = {
      revision: review.revision,
      target: { path: review.path, start: 5, end: 5, quote: "30 seconds" },
      body: "Timeout?",
    };
    for (const action of ["create", "done"]) {
      const res = await fetch(new URL("/api/" + action, url), {
        method: "POST",
        headers,
        body: JSON.stringify(note),
      });
      assert.equal(res.status, 200);
    }
    assert.equal(await agent.exited, 0);
    const result = JSON.parse(await new Response(agent.stdout).text());
    assert.equal(result.decision, "done");
    assert.equal(result.threads[0].body, "Timeout?");
  } finally {
    agent.kill();
  }
  await Bun.write(
    file,
    readFileSync(file, "utf8") +
      "\n```mermaid\nflowchart LR\n A[Queue] --> B[Worker]\n```\n",
  );
  const child = Bun.spawn(
    [join(cwd, "node_modules/.bin/inkthread"), file, "--no-open"],
    {
      cwd,
      env: { ...process.env, INKTHREAD_DB: join(cwd, "notes.db") },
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
      await checkDiscussion(browser, new URL(launch).origin);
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
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.theme),
        "dark",
      );
      await page.getByRole("button", { name: "Switch to light mode" }).click();
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.theme),
        "light",
      );
      const picker = page.locator(".reader-diagram select").first();
      await picker.selectOption({ label: "Worker" });
      await page.locator("#draft-feedback").fill("Check worker");
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(
        "**/api/create**",
        async (route) => {
          await hold;
          await route.fulfill({ status: 409, json: { error: "Test failure" } });
        },
        { times: 1 },
      );
      await page.getByRole("button", { name: "Save note" }).click();
      await page
        .getByRole("status")
        .filter({ hasText: "Sending feedback" })
        .waitFor();
      release();
      await page.getByText("Test failure", { exact: true }).first().waitFor();
      assert.equal(
        await page.locator("#draft-feedback").inputValue(),
        "Check worker",
      );
      await page.getByRole("button", { name: "Save note" }).click();
      await page.locator("#draft-feedback").waitFor({ state: "detached" });
      await page
        .locator(".thread-body")
        .getByText("Check worker", { exact: true })
        .first()
        .waitFor();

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
      await page.locator("#draft-feedback").waitFor({ state: "detached" });
      await page
        .locator(".thread-body")
        .getByText("Check the lease boundary", { exact: true })
        .first()
        .waitFor();
      await page.reload();
      await page
        .locator(".thread-body")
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
      await page.locator("#draft-feedback").waitFor({ state: "detached" });
      await page
        .locator(".thread-body")
        .getByText("Clarify timeout", { exact: true })
        .first()
        .waitFor();
      await page.getByRole("button", { name: "Copy feedback" }).click();
      const previewText = await page
        .getByLabel("Feedback preview")
        .inputValue();
      assert(
        previewText.includes("after 30 seconds"),
        `Expected "after 30 seconds" in feedback preview:\n${previewText}`,
      );
      assert(
        previewText.includes("Line 5"),
        `Expected "Line 5" in feedback preview:\n${previewText}`,
      );
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      const editor = page.locator(".tiptap").first();
      await editor.click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("Home");
      await page.keyboard.insertText("A test edit ");
      await page.getByRole("button", { name: "Save changes" }).click();
      await page.getByText("Saved", { exact: true }).first().waitFor();
      assert(readFileSync(file, "utf8").includes("A test edit"));
      assert(
        readFileSync(file, "utf8").includes(
          '[Read the rollout checks](./sections/rollout.md "include")',
        ),
      );
      await page
        .getByRole("button", { name: "Exit", exact: true })
        .first()
        .click();
      await page.getByText("Session exited", { exact: true }).waitFor();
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
