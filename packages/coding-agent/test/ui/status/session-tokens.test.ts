/**
 * The `session_tokens` segment: the live context load in tokens, which drops
 * after `/handoff` or compaction, unlike the cumulative `token_total` (#11643).
 */
import { describe, expect, it } from "bun:test";
import { createRoot } from "@oh-my-pi/pi-tui";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import type { StatusLineSettings } from "../../../src/modes/view-model/status-line/types";
import type { StatusFacts } from "../../../src/ui/status/facts";
import { effectiveStatusSettings, segmentView } from "../../../src/ui/status/segments";
import { createStatusLine } from "../../../src/ui/status/status-line";
import "../../../src/ui/styles/status";
import { corpusStatusFacts } from "./fixture";

const settings = effectiveStatusSettings({ preset: "custom", sessionAccent: false });

function factsWith(contextTokens: number, billedInput: number): StatusFacts {
	const base = corpusStatusFacts();
	return {
		...base,
		usage: { ...base.usage, input: billedInput, output: 0, cacheRead: 0, cacheWrite: 0 },
		context: { tokens: contextTokens, window: 1_000_000, percent: (contextTokens / 1_000_000) * 100 },
	};
}

function segmentText(id: "session_tokens" | "token_total", facts: StatusFacts): string | undefined {
	return segmentView(id, facts, settings)
		?.spans.map(part => part.t)
		.join("");
}

describe("session_tokens status-line segment", () => {
	it("shows the live context load while token_total keeps the cumulative spend", () => {
		// After a handoff: 1.2M tokens billed across the session, 34K of context left.
		const facts = factsWith(34_000, 1_200_000);

		expect(segmentText("session_tokens", facts)).toBe("34K");
		expect(segmentText("token_total", facts)).toBe("1.2M");
	});

	it("stays hidden with no context yet, even after tokens were billed", () => {
		expect(segmentView("session_tokens", factsWith(0, 1_200_000), settings)).toBeNull();
	});

	it("stays on the top border when the embedded gauge takes over context_pct", () => {
		// The embedded gauge removes only the context segments it draws itself; the
		// absolute token count must stay, as the gauge shows a percent alone.
		const facts = factsWith(80_000, 0);
		const lineSettings: StatusLineSettings = {
			preset: "custom",
			leftSegments: ["pi", "context_pct"],
			rightSegments: ["session_tokens"],
			separator: "powerline-thin",
			sessionAccent: false,
			contextLine: "embedded",
		};
		createRoot(dispose => {
			try {
				const { preview } = createStatusLine({
					settings: () => lineSettings,
					facts: () => facts,
					placement: () => ({ bar: "none", gap: false, autocomplete: false }),
				});
				const env = staticEnvironment(loadThemeSync("dark", { symbolPreset: "ascii" }));
				const row = Bun.stripANSI(paintNode(env, preview("top-border"), 120).rows[0] ?? "");
				expect(row).toContain("80K");
				// The gauge carries the percent; context_pct's own readout (`8.0%/1M`) leaves the line.
				expect(row).toContain("8%");
				expect(row).not.toContain("8.0%/1M");
			} finally {
				dispose();
			}
		});
	});
});
