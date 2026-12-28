import assert from "node:assert/strict";
import test from "node:test";
import { selectionMenuTop } from "./selectionMenuTop.ts";

test("the measured menu clears a short selection even with three mobile actions", () => {
  // The old fixed 42px offset put a 106px menu directly over the drag target.
  for (const height of [74, 106, 140]) {
    const y = selectionMenuTop({ top: 323, bottom: 340 }, height, 844);
    assert.ok(y >= 0 && y + height <= 323 - 32);
  }
});

test("a selection near the top leaves the lower handle accessible", () => {
  const y = selectionMenuTop({ top: 30, bottom: 86 }, 106, 844);
  assert.ok(y >= 86 + 32 && y + 106 <= 844);
});

test("a viewport-spanning selection keeps the menu between the handles", () => {
  const y = selectionMenuTop({ top: 40, bottom: 810 }, 106, 844);
  assert.ok(y >= 40 + 32 && y + 106 <= 810 - 32);
});

test("a short landscape viewport can fit the menu with reduced clearance", () => {
  const y = selectionMenuTop({ top: 142, bottom: 180 }, 120, 320);
  assert.ok(y >= 0 && y + 120 <= 320);
  assert.ok(y + 120 <= 142 || y >= 180);
});
