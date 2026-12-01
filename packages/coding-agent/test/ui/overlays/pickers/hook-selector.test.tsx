/** @jsxImportSource @oh-my-pi/pi-tui */
import { expect, test } from "bun:test";
import { signal, type UiEvent } from "@oh-my-pi/pi-tui";
import { bubbleKey } from "@oh-my-pi/pi-tui/dispatch";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { CORPUS_NOW } from "@oh-my-pi/pi-tui/testing/corpus";
import { stripEscapes } from "@oh-my-pi/pi-tui/text/ansi";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import {
	HookSelector,
	type HookSelectorOptionInput,
	type HookSelectorProps,
} from "../../../../src/ui/overlays/pickers/hook-selector";
import { withPainted } from "../../../helpers/codingagen-11";
import { type Driver, keyFromRaw, pickerSuite } from "./harness";

function asciiRows(props: Partial<HookSelectorProps> & Pick<HookSelectorProps, "options">, width = 50): string[] {
	return withPainted(
		() => <HookSelector title="Choose" onSelect={() => {}} onCancel={() => {}} {...props} />,
		paint => paint(width),
		{ ascii: true },
	);
}
const rowWith = (rows: string[], text: string) => rows.find(row => row.includes(text));

test.each([
	[undefined, "> Read", "  Search"],
	["radio", "(o) Read", "( ) Search"],
	["checkbox", "[x] Read", "[ ] Search"],
] as const)("ASCII %s markers distinguish selection and checked state", (selectionMarker, read, search) => {
	const rows = asciiRows({
		options: ["Read", "Search"],
		...(selectionMarker && { selectionMarker, checkedIndices: [0] }),
	});
	expect(rowWith(rows, "Read")).toContain(read);
	expect(rowWith(rows, "Search")).toContain(search);
	expect(rowWith(rows, "Search")).not.toContain("> Search");
});

const DESCRIBED: HookSelectorOptionInput[] = [
	{ label: "1. **Approve** the plan", description: "Run it as written, with `bash` and _edits_." },
	{ label: "2. Revise", description: "  " },
	{
		label: "3. Reject",
		description:
			"A very long description that wraps across many rows at narrow widths and keeps going ünïcödé 日本語 to be sure it wraps.",
	},
	"4. Other",
];
const MANY = Array.from({ length: 30 }, (_, i) => ({
	label: `Option ${i} ${"x".repeat(i % 7)}`,
	description: i % 3 ? `detail ${i}` : undefined,
}));
const SLIDER = {
	caption: "continue with",
	segments: [{ label: "fast", detail: "model-a" }, { label: "balanced" }, { label: "smart", detail: "model-c" }],
	index: 1,
	onChange: () => {},
};

test("the hook slider uses the ASCII powerline caps and separator", () => {
	const rows = asciiRows({ options: ["Yes", "No"], slider: { ...SLIDER, index: 0 } }, 70);
	expect(rowWith(rows, "fast")).toContain("< fast >  balanced > smart");
});

const DARK = loadThemeSync("dark");

/** Mounts the selector, paints it under the dark theme with escapes kept, then presses `keys`. */
function paintStyled(
	props: Partial<HookSelectorProps> & Pick<HookSelectorProps, "options">,
	keys: readonly string[] = [],
): { rows: readonly string[]; picked: string[] } {
	const picked: string[] = [];
	return withPainted(
		() => (
			<HookSelector title="Allow tool: bash" onSelect={label => picked.push(label)} onCancel={() => {}} {...props} />
		),
		(_paint, node) => {
			const rows = paintNode(staticEnvironment(DARK), node, 80).rows;
			for (const raw of keys) bubbleKey([node], keyFromRaw(raw));
			return { rows, picked };
		},
	);
}

test("labelHighlight paints its text in success on every row, the cursor row too, and a pick returns the raw label", () => {
	const labels = ["Approve bash Commands for Session", "Approve Similar bash Commands for Session"];
	const options: HookSelectorOptionInput[] = [
		"Approve",
		...labels.map(label => ({ label, labelHighlight: "bash" })),
		"Deny",
	];
	const { rows, picked } = paintStyled({ options, initialIndex: 1 }, ["\r"]);
	for (const label of labels) {
		const matching = rows.filter(row => stripEscapes(row).includes(label));
		expect(matching).toHaveLength(1);
		expect(matching[0]).toContain(DARK.style("success", "bash"));
	}
	expect(picked).toEqual([labels[0]!]);
});

test("a labelHighlight that is not an exact substring of the label is dropped", () => {
	const label = "Approve bash Commands for Session";
	const { rows } = paintStyled({ options: [{ label, labelHighlight: "no-such-tool" }] });
	expect(rows.find(row => stripEscapes(row).includes(label))).toContain(DARK.style("accent", label));
});

type Variant = [title: string, options: HookSelectorOptionInput[], opts?: Partial<HookSelectorProps>];
const VARIANTS: Record<string, Variant> = {
	plain: ["Pick one", ["SQLite", "Postgres", "MySQL"]],
	"described-radio": [
		"Plan ready\nReview the plan below.\nSecond detail",
		DESCRIBED,
		{ selectionMarker: "radio", markableCount: 3, initialIndex: 1 },
	],
	"checkbox-disabled": [
		"Select tools",
		DESCRIBED,
		{ selectionMarker: "checkbox", checkedIndices: [0, 2, 99], disabledIndices: [1, -1] },
	],
	"outline-many": ["Many options", MANY, { outline: true, maxVisible: 6 }],
	"many-search": ["Many", MANY, { maxVisible: 5, helpText: "custom **help** text" }],
	slider: ["Continue?", ["Yes", "No"], { slider: SLIDER }],
	countdown: ["Timed", ["A", "B"], { timeout: 20_000, initialIndex: 1 }],
	inline: ["Inline card", DESCRIBED, { inline: true, disabledIndices: [0] }],
	empty: ["", []],
	"all-disabled": ["None", ["a", "b"], { disabledIndices: [0, 1] }],
};

/**
 * The old selector heard pointer picks on two keypaths: `picker` (a
 * highlight) and `list` (its card list: highlight and select at once). The
 * new tree's options live at `picker` (sheet) or `list` (card); the steps
 * replay as the equivalent gesture there.
 */
function pickStep(key: "list" | "picker", item: string) {
	return (d: Driver): void => {
		const target = d.find("picker") ? "picker" : "list";
		d.emit({ type: key === "list" ? "activate" : "select", key: target, item });
	};
}
function actionStep(act: string) {
	return (d: Driver): void => {
		const target = d.find("picker") ? "picker" : "";
		d.emit({ type: "action", key: target, act, mods: [] } as UiEvent);
	};
}

pickerSuite({
	dir: "overlays/hook-selector",
	mount(caseName) {
		const [title, options, opts] = VARIANTS[caseName]!;
		const heading = signal(title);
		let clock = CORPUS_NOW;
		const noop = (): void => {};
		return {
			view: () => (
				<HookSelector
					title={heading}
					options={options}
					onSelect={noop}
					onCancel={noop}
					now={() => clock}
					{...opts}
				/>
			),
			focus: d => d.find("picker") ?? d.find("list"),
			steps: {
				"list select": pickStep("list", "2"),
				"picker select": pickStep("picker", "1"),
				"slider tab": d => void d.emit({ type: "select", key: "slider", item: "2" }),
				"slider bad": d => void d.emit({ type: "select", key: "slider", item: "x" }),
				"picker clear": actionStep("clear"),
				"picker confirm": actionStep("confirm"),
				time: () => {
					clock += 3000;
				},
				"set title": () => heading.set("Retitled\nwith break"),
			},
		};
	},
});
