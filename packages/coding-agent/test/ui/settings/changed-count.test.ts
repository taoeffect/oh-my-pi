/**
 * A page's changed count compares each setting with its default by value: the
 * settings host may return a fresh copy of an array or record default.
 */
import { describe, expect, it } from "bun:test";
import { createRoot, type UiNode } from "@oh-my-pi/pi-tui";
import type { TspPrefsProps } from "@oh-my-pi/pi-wire";
import type { SettingsDisplayEntry, SettingsHost } from "../../../src/config/settings-defs";
import { createPluginSettingsHost } from "../../../src/extensibility/plugins/settings-host";
import { SettingsWindow } from "../../../src/ui/overlays/settings/settings";

const FALLBACK_CHAINS: SettingsDisplayEntry = {
	path: "retry.fallbackChains",
	type: "record",
	defaultValue: {},
	ui: { tab: "model", label: "Fallback chains", description: "" },
};

/** The Model page's changed count with `retry.fallbackChains` set to `value`. */
function modelPageChanged(value: Record<string, string[]>): number | undefined {
	const settings: SettingsHost = {
		entries: [FALLBACK_CHAINS],
		get: () => structuredClone(value),
		set: () => {},
		unset: () => {},
		normalizeProviderLimits: () => ({}),
		validateProviderLimits: () => ({}),
	};
	return createRoot(dispose => {
		try {
			const window = SettingsWindow({
				context: {
					settings,
					plugins: createPluginSettingsHost(process.cwd()),
					availableThinkingLevels: [],
					availableThemes: ["dark"],
					providers: [],
				},
				callbacks: { onChange: () => {}, onCancel: () => {} },
			}) as UiNode;
			const { pages } = window.props() as TspPrefsProps;
			return pages.find(page => page.id === "model")?.changed;
		} finally {
			dispose();
		}
	});
}

describe("settings changed count", () => {
	it("does not count a record setting at its default when the host returns a fresh copy", () => {
		expect(modelPageChanged({})).toBeUndefined();
	});

	it("counts a record setting that differs from its default", () => {
		expect(modelPageChanged({ web: ["web/exa"] })).toBe(1);
	});
});
