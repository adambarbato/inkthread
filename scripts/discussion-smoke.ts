import type { Browser } from "playwright";
import type { Review } from "../src/types";
import assert from "node:assert/strict";

// A successful POST and the next thread query can be several seconds apart.
// Hold both requests separately to verify that the draft never disappears.
export async function checkDiscussion(browser: Browser, origin: string) {
  const page = await browser.newPage({
    viewport: { width: 1400, height: 900 },
  });
  page.setDefaultTimeout(7000);
  const review: Review = {
    mode: "github",
    user: "alice",
    path: "test.md",
    files: ["test.md"],
    revision: "1".repeat(40),
    source: "# Pilot",
    threads: [],
    canPost: true,
  };
  const post = Promise.withResolvers<void>();
  const refresh = Promise.withResolvers<void>();
  let sent = false;
  try {
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/api/create") {
        await post.promise;
        const { target, body } = route.request().postDataJSON();
        review.threads.push({
          target,
          body,
          id: "test",
          author: "alice",
          resolved: false,
          replies: [],
        });
        sent = true;
        return route.fulfill({ json: { ok: true } });
      }
      if (url.pathname === "/api/review") {
        if (sent) await refresh.promise;
        return route.fulfill({ json: review });
      }
      if (url.pathname === "/team/repo/pull/1")
        return route.continue({ url: origin + "/" });
      return route.continue();
    });
    await page.goto(origin + "/team/repo/pull/1");
    await page.getByRole("button", { name: "New comment" }).click();
    const draft = page.locator("#draft-feedback");
    await draft.fill("Test persistence");
    await page.getByRole("button", { name: "Post to GitHub" }).click();
    await page.getByText("Sending feedback…", { exact: true }).waitFor();
    assert.equal(await draft.inputValue(), "Test persistence");
    post.resolve();
    await page
      .getByText("Saved. Refreshing discussion…", { exact: true })
      .waitFor();
    assert.equal(await draft.inputValue(), "Test persistence");
    refresh.resolve();
    await draft.waitFor({ state: "detached" });
    await page.getByText("Test persistence", { exact: true }).first().waitFor();
  } finally {
    post.resolve();
    refresh.resolve();
    await page.close();
  }
}
