import assert from "node:assert/strict";
import { test } from "node:test";
import { firstBlockAtOrAfter } from "./adi";

test("adi windows include every block at the start and none at the end", async () => {
  // block zero is genesis. gaps and repeated timestamps must not shift a boundary.
  const times = [0, 5, 5, 8, 7200, 7200, 7201, 9000, 9001, 9002];
  for (let head = 1; head < times.length; head++) {
    for (const target of [0, 1, 5, 6, 8, 9, 3600, 7200, 7201, 9000, 9001, 9002]) {
      if (target > times[head]) continue;
      const actual = await firstBlockAtOrAfter(target, head, async height => {
        assert.ok(height > 0 && height <= head);
        return times[height];
      });
      const expected = times.findIndex((time, height) => height > 0 && time >= target);
      assert.equal(actual, expected, `head ${head}, target ${target}`);
    }
  }
});
