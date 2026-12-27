import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import extension from "../extensions/pin-model.ts";
import { pinnedModelPath, savePinnedModel, UNPIN_LABEL } from "../src/pin-model-core.ts";

interface FakeModel {
	provider: string;
	id: string;
	name?: string;
	label?: string;
}

const A: FakeModel = { provider: "p1", id: "a", name: "Alpha" };
const B: FakeModel = { provider: "p1", id: "b", name: "Beta" };
const C: FakeModel = { provider: "p2", id: "a", name: "Other Alpha" };

interface NotifyCall {
	message: string;
	level: string;
}

function createHarness(options: {
	models?: FakeModel[];
	current?: FakeModel;
	hasUI?: boolean;
	mode?: "tui" | "rpc" | "text";
	setModelResult?: boolean;
	selectResult?: string | undefined;
	findResults?: Array<FakeModel | undefined>;
} = {}) {
	const models = options.models ?? [A, B, C];
	const commands = new Map<string, { description: string; handler: (args: string, ctx: never) => Promise<void> }>();
	const handlers = new Map<string, (event: never, ctx: never) => Promise<void>>();
	const notifications: NotifyCall[] = [];
	const setModelCalls: FakeModel[] = [];
	const refreshCalls: unknown[] = [];
	let findCall = 0;

	const pi = {
		registerCommand(name: string, def: { description: string; handler: (args: string, ctx: never) => Promise<void> }) {
			commands.set(name, def);
		},
		on(event: string, handler: (event: never, ctx: never) => Promise<void>) {
			handlers.set(event, handler);
		},
		async setModel(model: FakeModel) {
			setModelCalls.push(model);
			return options.setModelResult ?? true;
		},
	};

	const ctx = {
		hasUI: options.hasUI ?? false,
		mode: options.mode ?? "text",
		scopedModels: [],
		model: options.current,
		modelRegistry: {
			getAll: () => models,
			getAvailable: () => models,
			find: (provider: string, id: string) => {
				const scripted = options.findResults?.[findCall++];
				if (options.findResults) return scripted;
				return models.find((model) => model.provider === provider && model.id === id);
			},
			refresh: async (opts: unknown) => {
				refreshCalls.push(opts);
			},
		},
		ui: {
			notify: (message: string, level: string) => notifications.push({ message, level }),
			select: async (_title: string, choices: string[]) => {
				if (options.selectResult === undefined) return undefined;
				return choices.includes(options.selectResult) ? options.selectResult : undefined;
			},
		},
	};

	extension(pi as never);
	const runCommand = async (args: string) => {
		await commands.get("pin-model")!.handler(args, ctx as never);
	};
	const runSessionStart = async (event: { reason?: string } = {}) => {
		await handlers.get("session_start")!(event as never, ctx as never);
	};
	return { notifications, setModelCalls, refreshCalls, runCommand, runSessionStart };
}

function withTempAgent(fn: (agentDir: string, configPath: string) => Promise<void> | void) {
	return async () => {
		const dir = mkdtempSync(join(tmpdir(), "pin-model-ext-"));
		const previous = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = dir;
		try {
			await fn(dir, pinnedModelPath(dir));
		} finally {
			if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previous;
			rmSync(dir, { recursive: true, force: true });
		}
	};
}

test(
	"/pin-model off clears the pinned file",
	withTempAgent(async (_dir, configPath) => {
		savePinnedModel(configPath, { provider: "p1", model: "a" });
		const h = createHarness();
		await h.runCommand("off");
		assert.equal(existsSync(configPath), false);
		assert.deepEqual(h.notifications, [
			{ message: "Pinned model cleared; sessions now keep their own model.", level: "info" },
		]);
	}),
);

test(
	"/pin-model without UI reports the current pin or how to set one",
	withTempAgent(async (_dir, configPath) => {
		const h = createHarness();
		await h.runCommand("");
		assert.deepEqual(h.notifications, [
			{ message: "No pinned model. Pass a model: /pin-model provider/model", level: "info" },
		]);

		savePinnedModel(configPath, { provider: "p1", model: "a" });
		await h.runCommand("");
		assert.deepEqual(h.notifications.at(-1), { message: "Pinned model: p1/a", level: "info" });
	}),
);

test(
	"/pin-model <provider/id> switches the session and saves the pin",
	withTempAgent(async (_dir, configPath) => {
		const h = createHarness();
		await h.runCommand("p1/b");
		assert.deepEqual(
			h.setModelCalls.map((m) => `${m.provider}/${m.id}`),
			["p1/b"],
		);
		assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { provider: "p1", model: "b" });
		assert.deepEqual(h.notifications, [
			{ message: "Pinned model: p1/b. Every resumed session will use it.", level: "info" },
		]);
	}),
);

test(
	"/pin-model does not save when credentials are missing",
	withTempAgent(async (_dir, configPath) => {
		const h = createHarness({ setModelResult: false });
		await h.runCommand("p1/a");
		assert.equal(existsSync(configPath), false);
		assert.deepEqual(h.notifications, [
			{ message: "No credentials for p1/a; pin was not saved.", level: "warning" },
		]);
	}),
);

test(
	"/pin-model reports unknown and ambiguous model arguments",
	withTempAgent(async (_dir, configPath) => {
		const h = createHarness();
		await h.runCommand("missing");
		assert.equal(h.notifications.at(-1)?.level, "warning");
		assert.match(h.notifications.at(-1)?.message ?? "", /not found/);

		await h.runCommand("a");
		assert.ok(h.notifications.at(-1)?.message.includes("Multiple providers offer"));
		assert.equal(existsSync(configPath), false);
		assert.equal(h.setModelCalls.length, 0);
	}),
);

test(
	"/pin-model interactive fallback selects a model in non-TUI UI modes",
	withTempAgent(async (_dir, configPath) => {
		const h = createHarness({ hasUI: true, mode: "rpc", selectResult: "p1/b — Beta" });
		await h.runCommand("");
		assert.deepEqual(
			h.setModelCalls.map((m) => `${m.provider}/${m.id}`),
			["p1/b"],
		);
		assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { provider: "p1", model: "b" });
	}),
);

test(
	"/pin-model interactive fallback can unpin",
	withTempAgent(async (_dir, configPath) => {
		savePinnedModel(configPath, { provider: "p1", model: "a" });
		const h = createHarness({ hasUI: true, mode: "rpc", selectResult: UNPIN_LABEL });
		await h.runCommand("");
		assert.equal(existsSync(configPath), false);
		assert.equal(h.setModelCalls.length, 0);
		assert.equal(h.notifications.at(-1)?.message, "Pinned model cleared; sessions now keep their own model.");
	}),
);

test(
	"/pin-model interactive cancel leaves the pin unchanged",
	withTempAgent(async (_dir, configPath) => {
		savePinnedModel(configPath, { provider: "p1", model: "a" });
		const h = createHarness({ hasUI: true, mode: "rpc", selectResult: undefined });
		await h.runCommand("");
		assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { provider: "p1", model: "a" });
		assert.equal(h.notifications.length, 0);
	}),
);

test(
	"session_start does nothing without a pin",
	withTempAgent(async () => {
		const h = createHarness();
		await h.runSessionStart();
		assert.equal(h.setModelCalls.length, 0);
		assert.equal(h.notifications.length, 0);
	}),
);

test(
	"session_start applies a pinned model",
	withTempAgent(async (_dir, configPath) => {
		savePinnedModel(configPath, { provider: "p1", model: "a" });
		const h = createHarness();
		await h.runSessionStart({ reason: "startup" });
		assert.deepEqual(
			h.setModelCalls.map((m) => `${m.provider}/${m.id}`),
			["p1/a"],
		);
		assert.deepEqual(h.notifications, [{ message: "Pinned model applied: p1/a", level: "info" }]);
	}),
);

test(
	"session_start skips switching when the session already uses the pinned model",
	withTempAgent(async (_dir, configPath) => {
		savePinnedModel(configPath, { provider: "p1", model: "a" });
		const h = createHarness({ current: A });
		await h.runSessionStart();
		assert.equal(h.setModelCalls.length, 0);
		assert.equal(h.notifications.length, 0);
	}),
);

test(
	"session_start refreshes the local catalog when the pinned model is missing",
	withTempAgent(async (_dir, configPath) => {
		savePinnedModel(configPath, { provider: "p1", model: "a" });
		const h = createHarness({ findResults: [undefined, A] });
		await h.runSessionStart({ reason: "reload" });
		assert.deepEqual(h.refreshCalls, [{ allowNetwork: false, providers: ["p1"] }]);
		assert.deepEqual(
			h.setModelCalls.map((m) => `${m.provider}/${m.id}`),
			["p1/a"],
		);
	}),
);

test(
	"session_start warns when the pinned model is still unavailable",
	withTempAgent(async (_dir, configPath) => {
		savePinnedModel(configPath, { provider: "gone", model: "missing" });
		const h = createHarness({ findResults: [undefined, undefined] });
		await h.runSessionStart({ reason: "resume" });
		assert.deepEqual(h.notifications, [
			{ message: "Pinned model gone/missing is not available (resume).", level: "warning" },
		]);
		assert.equal(h.setModelCalls.length, 0);
	}),
);

test(
	"session_start warns when the pinned model has no credentials",
	withTempAgent(async (_dir, configPath) => {
		savePinnedModel(configPath, { provider: "p1", model: "a" });
		const h = createHarness({ setModelResult: false });
		await h.runSessionStart();
		assert.deepEqual(h.notifications, [
			{ message: "No credentials for pinned model p1/a.", level: "warning" },
		]);
	}),
);

test(
	"session_start respects an explicit --model CLI override",
	withTempAgent(async (_dir, configPath) => {
		savePinnedModel(configPath, { provider: "p1", model: "a" });
		const originalArgv = process.argv;
		process.argv = [...originalArgv, "--model", "p1/b"];
		try {
			const h = createHarness();
			await h.runSessionStart();
			assert.equal(h.setModelCalls.length, 0);
			assert.equal(h.notifications.length, 0);
		} finally {
			process.argv = originalArgv;
		}
	}),
);

test(
	"agent dir changes after module load are honored",
	withTempAgent(async (dir, configPath) => {
		savePinnedModel(configPath, { provider: "p1", model: "a" });

		const otherDir = join(dir, "other-agent");
		mkdirSync(otherDir, { recursive: true });
		writeFileSync(
			pinnedModelPath(otherDir),
			JSON.stringify({ provider: "p1", model: "b" }),
		);
		process.env.PI_CODING_AGENT_DIR = otherDir;

		const h = createHarness();
		await h.runSessionStart();
		assert.deepEqual(
			h.setModelCalls.map((m) => `${m.provider}/${m.id}`),
			["p1/b"],
		);
	}),
);
