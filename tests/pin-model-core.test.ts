import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	buildPickerOptions,
	clearPinnedModel,
	hasCliModelFlag,
	isUnpinArgument,
	loadPinnedModel,
	modelRef,
	modelSearchText,
	parsePinnedModel,
	type PinnedModel,
	pinnedModelPath,
	resolveModelArgument,
	sameModel,
	savePinnedModel,
	UNPIN_LABEL,
} from "../src/pin-model-core.ts";

interface FakeModel {
	provider: string;
	id: string;
	name?: string;
	label?: string;
}

const MODELS: FakeModel[] = [
	{ provider: "p1", id: "unique", name: "Unique Model" },
	{ provider: "p1", id: "shared", name: "Shared One" },
	{ provider: "p2", id: "shared", name: "Shared Two" },
	{ provider: "p1", id: "deepseek-v4.1-flash:1214", name: "DeepSeek Flash" },
	{ provider: "p2", id: "alpha-model", name: "alpha-model" },
];

test("modelRef formats models and stored pinned records", () => {
	assert.equal(modelRef({ provider: "p1", id: "unique" }), "p1/unique");
	assert.equal(modelRef({ provider: "p1", model: "unique" }), "p1/unique");
});

test("sameModel compares provider and id only", () => {
	assert.equal(sameModel({ provider: "p1", id: "x" }, { provider: "p1", id: "x" }), true);
	assert.equal(sameModel({ provider: "p1", id: "x" }, { provider: "p2", id: "x" }), false);
	assert.equal(sameModel({ provider: "p1", id: "x" }, { provider: "p1", id: "y" }), false);
});

test("parsePinnedModel validates and trims fields", () => {
	assert.deepEqual(parsePinnedModel({ provider: " p1 ", model: " m " }), { provider: "p1", model: "m" });
	assert.equal(parsePinnedModel(null), undefined);
	assert.equal(parsePinnedModel("p1/m"), undefined);
	assert.equal(parsePinnedModel({ provider: "", model: "m" }), undefined);
	assert.equal(parsePinnedModel({ provider: "p1" }), undefined);
	assert.equal(parsePinnedModel({ provider: 1, model: "m" }), undefined);
});

test("pinnedModelPath joins the agent directory", () => {
	assert.equal(pinnedModelPath("/tmp/agent"), "/tmp/agent/pinned-model.json");
});

test("save, load, and clear round-trip with owner-only permissions", () => {
	const dir = mkdtempSync(join(tmpdir(), "pin-model-core-"));
	try {
		const configPath = pinnedModelPath(join(dir, "agent"));
		const pin: PinnedModel = { provider: "p1", model: "unique" };

		assert.equal(loadPinnedModel(configPath), undefined);
		savePinnedModel(configPath, pin);
		assert.deepEqual(loadPinnedModel(configPath), pin);
		if (process.platform !== "win32") {
			assert.equal(statSync(configPath).mode & 0o777, 0o600);
		}

		clearPinnedModel(configPath);
		assert.equal(loadPinnedModel(configPath), undefined);
		// Clearing a missing file is a no-op.
		clearPinnedModel(configPath);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loadPinnedModel reports malformed files but stays silent for ENOENT", () => {
	const dir = mkdtempSync(join(tmpdir(), "pin-model-core-"));
	try {
		const configPath = pinnedModelPath(dir);
		const errors: string[] = [];
		assert.equal(loadPinnedModel(configPath, (message) => errors.push(message)), undefined);
		assert.equal(errors.length, 0);

		savePinnedModel(configPath, { provider: "not", model: "" });
		// Schema-invalid records are ignored without an error callback.
		assert.equal(loadPinnedModel(configPath, (message) => errors.push(message)), undefined);
		assert.equal(errors.length, 0);

		// Invalid JSON is reported through onError.
		writeFileSync(configPath, "{not json");
		assert.equal(loadPinnedModel(configPath, (message) => errors.push(message)), undefined);
		assert.equal(errors.length, 1);
		assert.match(errors[0]!, /failed to read/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("hasCliModelFlag detects --model before -- only", () => {
	assert.equal(hasCliModelFlag(["node", "pi"]), false);
	assert.equal(hasCliModelFlag(["node", "pi", "--model", "p1/x"]), true);
	assert.equal(hasCliModelFlag(["node", "pi", "--model=p1/x"]), true);
	assert.equal(hasCliModelFlag(["node", "pi", "--", "--model", "p1/x"]), false);
});

test("isUnpinArgument accepts aliases case-insensitively", () => {
	for (const arg of ["off", "clear", "none", "unpin", " OFF "]) {
		assert.equal(isUnpinArgument(arg), true, arg);
	}
	assert.equal(isUnpinArgument("p1/unique"), false);
	assert.equal(isUnpinArgument(""), false);
});

test("modelSearchText includes provider, id, ref, name, and label", () => {
	const text = modelSearchText({ provider: "p1", id: "unique", name: "Unique Model", label: "Label" });
	assert.match(text, /p1/);
	assert.match(text, /unique/);
	assert.match(text, /p1\/unique/);
	assert.match(text, /Unique Model/);
	assert.match(text, /Label/);
});

test("resolveModelArgument resolves exact provider/id and unique id", () => {
	const exact = resolveModelArgument(MODELS, "p1/unique");
	assert.equal(exact.model?.provider, "p1");
	assert.equal(exact.error, undefined);

	const byId = resolveModelArgument(MODELS, "unique");
	assert.equal(byId.model?.provider, "p1");
	assert.equal(byId.error, undefined);
});

test("resolveModelArgument rejects ambiguous bare ids with sorted suggestions", () => {
	const result = resolveModelArgument(MODELS, "shared");
	assert.equal(result.model, undefined);
	assert.equal(
		result.error,
		'Multiple providers offer "shared": p1/shared, p2/shared. Use provider/model.',
	);
});

test("resolveModelArgument resolves unique fuzzy matches and rejects ambiguous ones", () => {
	const fuzzy = resolveModelArgument(MODELS, "flash");
	assert.equal(fuzzy.model?.id, "deepseek-v4.1-flash:1214");

	const ambiguous = resolveModelArgument(MODELS, "shared");
	assert.equal(ambiguous.model, undefined);
	assert.match(ambiguous.error ?? "", /^Multiple providers offer/);

	const byName = resolveModelArgument(MODELS, "alpha");
	assert.equal(byName.model?.provider, "p2");
	assert.equal(byName.model?.id, "alpha-model");
});

test("resolveModelArgument truncates long ambiguous fuzzy matches", () => {
	const many: FakeModel[] = Array.from({ length: 10 }, (_, i) => ({
		provider: "p",
		id: `match-${i}`,
	}));
	const result = resolveModelArgument(many, "match");
	assert.equal(result.model, undefined);
	assert.match(result.error ?? "", /p\/match-0, p\/match-1/);
	assert.match(result.error ?? "", /, \.\.\.\. Use provider\/model\.$/);
});

test("resolveModelArgument reports missing models", () => {
	const result = resolveModelArgument(MODELS, "does-not-exist");
	assert.equal(result.model, undefined);
	assert.equal(result.error, 'Model "does-not-exist" not found. Use /model to see available models.');
});

test("buildPickerOptions annotates the current model and appends unpin", () => {
	const current: PinnedModel = { provider: "p1", model: "unique" };
	const { options, currentIndex } = buildPickerOptions(MODELS, current);

	assert.equal(currentIndex, 0);
	assert.equal(options.length, MODELS.length + 1);
	assert.equal(options[0]?.label, "p1/unique — Unique Model (current)");
	assert.equal(options[0]?.model?.id, "unique");
	// Name equal to id is not repeated.
	const p2Alpha = options.find((option) => option.model?.provider === "p2" && option.model.id === "alpha-model");
	assert.equal(p2Alpha?.label, "p2/alpha-model");
	assert.equal(options.at(-1)?.label, UNPIN_LABEL);
	assert.equal(options.at(-1)?.unpin, true);
	assert.match(options.at(-1)?.searchText ?? "", /unpin/);
});

test("buildPickerOptions without a current pin has no unpin entry", () => {
	const { options, currentIndex } = buildPickerOptions(MODELS, undefined);
	assert.equal(currentIndex, -1);
	assert.equal(options.length, MODELS.length);
	assert.equal(options.some((option) => option.unpin), false);
	assert.equal(options[0]?.label, "p1/unique — Unique Model");
});

test("buildPickerOptions tolerates a pinned model that is not in the current catalog", () => {
	const { options, currentIndex } = buildPickerOptions(MODELS, { provider: "gone", model: "missing" });
	assert.equal(currentIndex, -1);
	assert.equal(options.length, MODELS.length + 1);
	assert.equal(options.at(-1)?.unpin, true);
});
