import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePrepareToCompactCommand } from "../src/prepare-to-compact-core.ts";

test("empty arguments arm without custom instructions", () => {
	assert.deepEqual(parsePrepareToCompactCommand(""), { action: "arm" });
	assert.deepEqual(parsePrepareToCompactCommand("   "), { action: "arm" });
});

test("cancel aliases disarm case-insensitively", () => {
	for (const word of ["off", "CANCEL", "Disarm", "clear", "unset"]) {
		assert.deepEqual(parsePrepareToCompactCommand(word), { action: "cancel" });
	}
});

test("status aliases report status", () => {
	assert.deepEqual(parsePrepareToCompactCommand("status"), { action: "status" });
	assert.deepEqual(parsePrepareToCompactCommand(" SHOW "), { action: "status" });
});

test("other arguments arm with trimmed custom instructions", () => {
	assert.deepEqual(parsePrepareToCompactCommand("  focus on the API  "), {
		action: "arm",
		instructions: "focus on the API",
	});
});
