import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCompactAfterCommand } from "../src/compact-after-core.ts";

test("empty arguments arm without custom instructions", () => {
	assert.deepEqual(parseCompactAfterCommand(""), { action: "arm" });
	assert.deepEqual(parseCompactAfterCommand("   "), { action: "arm" });
});

test("cancel aliases disarm case-insensitively", () => {
	for (const word of ["off", "CANCEL", "Disarm", "clear", "unset"]) {
		assert.deepEqual(parseCompactAfterCommand(word), { action: "cancel" });
	}
});

test("status aliases report status", () => {
	assert.deepEqual(parseCompactAfterCommand("status"), { action: "status" });
	assert.deepEqual(parseCompactAfterCommand(" SHOW "), { action: "status" });
});

test("other arguments arm with trimmed custom instructions", () => {
	assert.deepEqual(parseCompactAfterCommand("  focus on the API  "), {
		action: "arm",
		instructions: "focus on the API",
	});
});
