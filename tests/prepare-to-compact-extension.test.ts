import assert from "node:assert/strict";
import { test } from "node:test";
import extension from "../extensions/prepare-to-compact.ts";
import type { CompactOptions } from "@earendil-works/pi-coding-agent";

interface Notification {
	message: string;
	level: string;
}

interface CompactCall {
	options: CompactOptions | undefined;
}

function createHarness() {
	const commands = new Map<string, { description: string; handler: (args: string, ctx: never) => Promise<void> }>();
	const handlers = new Map<string, (event: never, ctx: never) => Promise<void> | void>();
	const notifications: Notification[] = [];
	const compactCalls: CompactCall[] = [];
	const statuses = new Map<string, string | undefined>();

	const pi = {
		registerCommand(name: string, def: { description: string; handler: (args: string, ctx: never) => Promise<void> }) {
			commands.set(name, def);
		},
		on(event: string, handler: (event: never, ctx: never) => Promise<void> | void) {
			handlers.set(event, handler);
		},
	};

	const ctx = {
		ui: {
			notify: (message: string, level: string) => notifications.push({ message, level }),
			setStatus: (key: string, text: string | undefined) => statuses.set(key, text),
		},
		compact: (options?: CompactOptions) => compactCalls.push({ options }),
	};

	extension(pi as never);

	const runCommand = async (args: string) => {
		await commands.get("prepare-to-compact")!.handler(args, ctx as never);
	};
	const settle = async (aborted = false) => {
		await handlers.get("agent_settled")!({ aborted } as never, ctx as never);
	};

	return { notifications, compactCalls, statuses, runCommand, settle };
}

test("command arms a one-shot compaction for the next settled run", async () => {
	const h = createHarness();

	await h.runCommand("");
	assert.equal(h.compactCalls.length, 0);
	assert.equal(h.statuses.get("prepare-to-compact"), "compact when done");
	assert.match(h.notifications[0]!.message, /armed for the next completed run/);

	await h.settle();
	assert.equal(h.compactCalls.length, 1);
	assert.equal(h.compactCalls[0]!.options?.customInstructions, undefined);
	assert.equal(h.statuses.get("prepare-to-compact"), undefined);
	assert.match(h.notifications[1]!.message, /fired; compacting session/);

	// A second settled event must not compact again.
	await h.settle();
	assert.equal(h.compactCalls.length, 1);
});

test("command can be re-armed after firing", async () => {
	const h = createHarness();

	await h.runCommand("");
	await h.settle();
	await h.runCommand("focus on the migration plan");
	await h.settle();

	assert.equal(h.compactCalls.length, 2);
	assert.equal(h.compactCalls[1]!.options?.customInstructions, "focus on the migration plan");
});

test("custom instructions are passed to ctx.compact", async () => {
	const h = createHarness();

	await h.runCommand("  Summarize the API changes  ");
	await h.settle();

	assert.equal(h.compactCalls.length, 1);
	assert.equal(h.compactCalls[0]!.options?.customInstructions, "Summarize the API changes");
	assert.match(h.notifications[0]!.message, /Summarize the API changes/);
});

test("cancel disarms without compacting", async () => {
	const h = createHarness();

	await h.runCommand("");
	await h.runCommand("OFF");
	assert.equal(h.statuses.get("prepare-to-compact"), undefined);
	assert.match(h.notifications.at(-1)!.message, /cancelled/);

	await h.settle();
	assert.equal(h.compactCalls.length, 0);
});

test("status reports armed state and instructions", async () => {
	const h = createHarness();

	await h.runCommand("status");
	assert.equal(h.notifications.at(-1)!.message, "No compaction alarm is armed.");

	await h.runCommand("focus on tests");
	await h.runCommand("status");
	assert.match(h.notifications.at(-1)!.message, /^Compaction alarm is armed/);
	assert.match(h.notifications.at(-1)!.message, /focus on tests/);
});

test("the alarm still fires and is consumed after an aborted run", async () => {
	const h = createHarness();

	await h.runCommand("");
	await h.settle(true);

	assert.equal(h.compactCalls.length, 1);
	await h.settle();
	assert.equal(h.compactCalls.length, 1);
});

test("completion and failure callbacks notify the user", async () => {
	const h = createHarness();

	await h.runCommand("");
	await h.settle();
	const options = h.compactCalls[0]!.options!;

	options.onComplete?.({
		summary: "summary",
		firstKeptEntryId: "entry-1",
		tokensBefore: 1000,
		estimatedTokensAfter: 250,
		usage: undefined,
		details: undefined,
	});
	assert.equal(
		h.notifications.at(-1)!.message,
		"Compaction completed (1000 → 250 tokens).",
	);

	await h.runCommand("");
	await h.settle();
	const failed = h.compactCalls[1]!.options!;
	failed.onError?.(new Error("Nothing to compact (session too small)"));
	assert.equal(h.notifications.at(-1)!.level, "error");
	assert.match(h.notifications.at(-1)!.message, /Compaction failed: Nothing to compact/);
});
