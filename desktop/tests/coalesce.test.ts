import assert from "node:assert/strict";
import { test } from "node:test";
import { coalesce, limiter } from "../electron/coalesce.ts";

test("equal asks share one run, and a fresh answer is reused until forgotten", async () => {
  let runs = 0;
  const ask = coalesce(async () => ++runs, 1000);
  const [a, b] = await Promise.all([ask(), ask()]);
  assert.equal(a, 1);
  assert.equal(b, 1);
  assert.equal(await ask(), 1);
  ask.forget();
  assert.equal(await ask(), 2);
});

test("a failed run is not remembered", async () => {
  let runs = 0;
  const ask = coalesce(async () => {
    runs += 1;
    if (runs === 1) throw new Error("no");
    return runs;
  }, 1000);
  await assert.rejects(ask());
  assert.equal(await ask(), 2);
});

test("the limiter runs at most `limit` tasks together", async () => {
  const slot = limiter(2);
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 6 }, () =>
      slot(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
      }),
    ),
  );
  assert.equal(peak, 2);
});
