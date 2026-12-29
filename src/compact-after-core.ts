/**
 * Pure, testable command parsing for the compact-after extension.
 */

export type CompactAfterAction = "arm" | "cancel" | "status";

export interface CompactAfterCommand {
	action: CompactAfterAction;
	/** Optional instructions passed to Pi's compaction summary request. */
	instructions?: string;
}

const CANCEL_WORDS = new Set(["off", "cancel", "disarm", "clear", "unset"]);
const STATUS_WORDS = new Set(["status", "show"]);

/**
 * Parse `/compact-after` arguments:
 *   (empty)       -> arm a one-shot compaction with no custom instructions
 *   cancel/off/.. -> disarm
 *   status/show   -> report whether an alarm is armed
 *   anything else -> arm with that text as custom summary instructions
 */
export function parseCompactAfterCommand(args: string): CompactAfterCommand {
	const trimmed = args.trim();
	if (!trimmed) return { action: "arm" };

	const lower = trimmed.toLowerCase();
	if (CANCEL_WORDS.has(lower)) return { action: "cancel" };
	if (STATUS_WORDS.has(lower)) return { action: "status" };
	return { action: "arm", instructions: trimmed };
}
