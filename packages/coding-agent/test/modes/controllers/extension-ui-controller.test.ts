import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, spyOn, vi } from "bun:test";
import { type KeyEvent, UiNode } from "@oh-my-pi/pi-tui";
import { bubbleEvent } from "@oh-my-pi/pi-tui/dispatch";
import type { MouseEvent } from "@oh-my-pi/pi-tui/driver/contract";
import { memoryTerminal } from "@oh-my-pi/pi-tui/testing/memory-terminal";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { setTerminalHeadless } from "@oh-my-pi/pi-utils";
import { isSettingsInitialized, Settings } from "../../../src/config/settings";
import type {
	ExtensionAskDialogQuestion,
	ExtensionOverlayHandle,
	ExtensionUIContext,
} from "../../../src/extensibility/extensions";
import type { ExtensionRows } from "../../../src/extensibility/extensions/render-types";
import { ExtensionUiController } from "../../../src/modes/controllers/extension-ui-controller";
import { InputController } from "../../../src/modes/controllers/input-controller";
import type { InteractiveModeContext } from "../../../src/modes/types";
import { initTheme } from "../../../src/ui/theme/service";
import * as externalEditor from "../../../src/utils/external-editor";
import {
	disposeProgramStatus,
	initProgramStatus,
	setProgramStatusEnabled,
	setRunStatus,
} from "../../../src/utils/run-status";
import * as titleGenerator from "../../../src/utils/title-generator";
import { attachTerminal, createInteractiveModeContext } from "../../helpers/interactive-mode-context";

beforeAll(() => initTheme());
afterEach(() => vi.restoreAllMocks());

function makeHarness() {
	let uiContext: ExtensionUIContext | undefined;
	const ctx: InteractiveModeContext = createInteractiveModeContext({
		session: { setUsageFallbackConfirmer: vi.fn() },
		setToolUIContext: (context: ExtensionUIContext, hasUI: boolean) => {
			expect(hasUI).toBe(true);
			uiContext = context;
		},
		addAutocompleteProvider: vi.fn(),
	});
	const term = attachTerminal(ctx);
	const controller = new ExtensionUiController(ctx);
	const composer = ctx.composer;
	return {
		ctx,
		term,
		composer,
		controller,
		askSlot: () => ctx.shell.dock.slot("ask").occupied(),
		press: (...keys: string[]) => {
			for (const key of keys) term.press(key);
		},
		/** The screen as it paints now, plain. */
		screen(): string {
			term.render();
			return term.screen().join("\n");
		},
		composerFocused: () => ctx.shell.focused() === composer.field,
		async init(): Promise<ExtensionUIContext> {
			await controller.initHooksAndCustomTools();
			return uiContext!;
		},
	};
}

/** Settle the microtasks `showHookCustom`'s factory chain and nested prompts run on. */
async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 4; i++) await Promise.resolve();
}

const formHtml = `<form>
	<fieldset><legend>Database</legend>
		<label><input type="radio" name="db" value="sqlite" checked> SQLite</label>
		<label><input type="radio" name="db" value="postgres"> Postgres</label>
	</fieldset>
</form>`;
const confirmQuestion: ExtensionAskDialogQuestion[] = [
	{ id: "confirm", question: "Continue?", options: [{ label: "Yes" }, { label: "No" }] },
];

describe("ExtensionUiController form dialog", () => {
	it("shows the form above the composer with the keys and resolves the submitted data", async () => {
		const h = makeHarness();
		const pending = h.controller.showFormDialog(formHtml);
		expect(h.askSlot()).toBe(true);
		expect(h.composerFocused()).toBe(false);
		expect(h.screen()).toContain("Postgres");
		h.press("down", "space", "tab", "enter");
		expect(await pending).toEqual({ data: { db: "postgres" } });
		expect(h.askSlot()).toBe(false);
		expect(h.composerFocused()).toBe(true);
	});

	it("gives the form's text boxes the app's Vim mode: Esc leaves Insert before handing the keys back", async () => {
		const h = makeHarness();
		Object.assign(h.ctx, { dialogVim: () => ({}) });
		const pending = h.controller.showFormDialog(`<form><label>Name <input name="name"></label></form>`);
		h.term.type("hello world");
		h.press("escape");
		expect(h.controller.askHoldsKeys()).toBe(true);
		h.term.type("bD");
		h.press("enter");
		expect(await pending).toEqual({ data: { name: "hello " } });
	});

	it("hands the keys to the composer on Esc; Cancel resolves undefined", async () => {
		const h = makeHarness();
		const pending = h.controller.showFormDialog(formHtml);
		h.press("escape");
		expect(h.composerFocused()).toBe(true);
		expect(h.askSlot()).toBe(true);
		expect(h.controller.askHoldsKeys()).toBe(false);
		expect(h.controller.focusAsk()).toBe(true);
		expect(h.controller.askHoldsKeys()).toBe(true);
		bubbleEvent([h.ctx.shell.focused()!], { type: "action", key: "actions/cancel", act: "cancel", mods: [] });
		expect(await pending).toBeUndefined();
		expect(h.askSlot()).toBe(false);
		expect(h.composerFocused()).toBe(true);
	});

	it("submits current values and an active note draft when the timeout lapses", async () => {
		const h = makeHarness();
		const onTimeout = vi.fn();
		const pending = h.controller.showFormDialog(formHtml, { timeout: 20, onTimeout });
		h.press("n");
		h.term.type("local store");
		const result = await pending;
		expect(result?.timedOut).toBe(true);
		expect(result?.data).toEqual({ db: "sqlite" });
		expect(onTimeout).toHaveBeenCalledTimes(1);
		expect(h.askSlot()).toBe(false);
	});

	it("tears the form down when the signal aborts and reports what was answered", async () => {
		const h = makeHarness();
		const abort = new AbortController();
		const onAbandon = vi.fn();
		const pending = h.controller.showFormDialog(formHtml, { signal: abort.signal, onAbandon });
		h.press("down", "space");
		abort.abort();
		expect(await pending).toBeUndefined();
		expect(onAbandon).toHaveBeenCalledWith({ data: { db: "postgres" } });
		expect(h.askSlot()).toBe(false);
		expect(h.composerFocused()).toBe(true);
	});

	it("leaves the keys with a draft the user is typing when the form lands; a draft would skip it", async () => {
		const h = makeHarness();
		h.composer.setText("half typed");
		const pending = h.controller.showFormDialog(formHtml, { signal: AbortSignal.timeout(2_000) });
		expect(h.composerFocused()).toBe(true);
		expect(h.controller.composerAsk()).toBe("skip");
		expect(h.controller.askHoldsKeys()).toBe(false);
		h.composer.setText("/model");
		expect(h.controller.composerAsk()).toBe("pending");
		expect(h.controller.focusAsk()).toBe(true);
		expect(h.controller.askHoldsKeys()).toBe(true);
		h.press("tab", "enter");
		expect(await pending).toEqual({ data: { db: "sqlite" } });
		expect(h.composer.text()).toBe("/model");
		expect(h.controller.composerAsk()).toBeUndefined();
	});
});

describe("ExtensionUiController ask dialog", () => {
	it("shows an ask above a populated prompt, which keeps the keys until they move to the ask", async () => {
		const h = makeHarness();
		h.composer.setText("finish this word");
		const pending = h.controller.showAskDialog(confirmQuestion);
		expect(h.askSlot()).toBe(true);
		expect(h.composerFocused()).toBe(true);
		h.controller.focusAsk();
		h.press("enter");
		const result = await pending;
		expect(result?.kind === "submit" && result.results[0]?.selectedOptions).toEqual(["Yes"]);
		expect(h.askSlot()).toBe(false);
		expect(h.composer.text()).toBe("finish this word");
		expect(h.composerFocused()).toBe(true);
	});

	it("gives the composer its place back and the ask the keys when a nested prompt closes", async () => {
		const h = makeHarness();
		void h.controller.showAskDialog(confirmQuestion);
		const ask = h.ctx.shell.focused();
		expect(ask).not.toBe(h.composer.field);
		// The note prompt takes the composer's place, the ask staying above it.
		h.press("n");
		await flushMicrotasks();
		const show = h.ctx.showEditorAreaDialog as Mock<InteractiveModeContext["showEditorAreaDialog"]>;
		expect(show).toHaveBeenCalledTimes(1);
		const prompt = show.mock.results[0]!.value as { closed: boolean };
		expect(h.ctx.shell.focused()).not.toBe(ask);
		expect(h.askSlot()).toBe(true);
		h.press("escape");
		await flushMicrotasks();
		expect(prompt.closed).toBe(true);
		expect(h.ctx.shell.focused()).toBe(ask);
	});
});

describe("ExtensionUiController image paste into prompts", () => {
	const PNG = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
		"base64",
	);

	beforeAll(async () => {
		if (!isSettingsInitialized()) await Settings.init({ inMemory: true });
	});

	/** A harness whose image pastes run through a real input controller reading `PNG` from the clipboard. */
	function imageHarness() {
		const h = makeHarness();
		const input = new InputController(h.ctx, {
			readImage: async () => ({ data: new Uint8Array(PNG), mimeType: "image/png" }),
			readText: async () => "",
			readMacFileUrls: async () => [],
			isTerminalLocal: () => true,
		});
		Object.assign(h.ctx, {
			handleImagePaste: () => input.handleImagePaste(),
			handleImagePathPaste: (path: string) => input.handleImagePathPaste(path),
		});
		return h;
	}

	/** Opens the dialog's note prompt and pastes the clipboard image into it. */
	async function pasteImage(h: {
		ctx: InteractiveModeContext;
		press(key: string): void;
		term: { paste(text: string): void };
		screen(): string;
	}) {
		h.press("n");
		await flushMicrotasks();
		expect(h.ctx.promptPasteTarget).toBeDefined();
		h.term.paste("");
		for (let i = 0; i < 200 && !h.screen().includes("[Image #1"); i++) await Bun.sleep(5);
		expect(h.screen()).toContain("[Image #1");
	}

	it("attaches a pasted image to an ask note", async () => {
		const h = imageHarness();
		const pending = h.controller.showAskDialog(confirmQuestion, { acceptImages: true });
		await pasteImage(h);
		h.term.type(" see");
		h.press("enter");
		await flushMicrotasks();
		expect(h.ctx.promptPasteTarget).toBeUndefined();
		h.press("enter");
		const result = await pending;
		const answer = result?.kind === "submit" ? result.results[0] : undefined;
		expect(answer?.note).toMatch(/^\[Image #1[^\]]*\] see$/);
		expect(answer?.noteImages).toHaveLength(1);
	});

	it("attaches a pasted image to a form option's note", async () => {
		const h = imageHarness();
		const pending = h.controller.showFormDialog(formHtml, { acceptImages: true });
		await pasteImage(h);
		h.press("enter");
		expect(h.ctx.promptPasteTarget).toBeUndefined();
		h.press("tab", "enter");
		const result = await pending;
		expect(result?.notes?.[0]?.text).toMatch(/^\[Image #1[^\]]*\]$/);
		expect(result?.notes?.[0]?.images).toHaveLength(1);
	});
});

describe("ExtensionUiController editor UI", () => {
	it("hands the terminal to the external editor from an editor dialog and takes its text back", async () => {
		const h = makeHarness();
		const ui = await h.init();
		let suspended = false;
		h.ctx.suspend = async run => {
			suspended = true;
			try {
				return await run();
			} finally {
				suspended = false;
			}
		};
		let ranSuspended: boolean | undefined;
		spyOn(externalEditor, "getEditorCommand").mockReturnValue("vim");
		const openInEditor = spyOn(externalEditor, "openInEditor").mockImplementation(async (_command, text) => {
			ranSuspended = suspended;
			return `${text} world`;
		});

		const pending = ui.editor("Focus", "hello");
		await flushMicrotasks();
		h.press("ctrl+g");
		await flushMicrotasks();
		expect(openInEditor).toHaveBeenCalledWith("vim", "hello");
		// omp must not draw over the editor or read its keys while it runs.
		expect(ranSuspended).toBe(true);
		h.press("ctrl+q");
		expect(await pending).toBe("hello world");
	});

	it("pastes and sets the composer's text and bridges autocomplete providers (#4919)", async () => {
		const h = makeHarness();
		const ui = await h.init();
		ui.pasteToEditor("hello");
		ui.pasteToEditor(" world");
		expect(h.composer.text()).toBe("hello world");
		expect(ui.getEditorText()).toBe("hello world");
		ui.setEditorText("replaced");
		expect(h.composer.text()).toBe("replaced");

		const factory = (current: unknown) => current as never;
		ui.addAutocompleteProvider(factory);
		expect(h.ctx.addAutocompleteProvider).toHaveBeenCalledWith(factory);
	});

	it("exposes the composer hooks: key handlers run before the composer's bindings", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const seen: string[] = [];
		const remove = ui.composer!.addKeyHandler(key => {
			seen.push(key.id);
			return key.id === "x";
		});
		h.term.type("xy");
		expect(seen).toEqual(["x", "y"]);
		expect(h.composer.text()).toBe("y");
		remove();
		h.term.type("x");
		expect(seen).toEqual(["x", "y"]);
	});

	it("shows line and view widgets above and below the composer", async () => {
		const h = makeHarness();
		const ui = await h.init();
		ui.setWidget("lines", ["first widget line"]);
		ui.setWidget("rows", () => ({ render: () => ["rows widget"] }), { placement: "belowEditor" });
		expect(h.screen()).toContain("first widget line");
		expect(h.screen()).toContain("rows widget");
		expect(h.ctx.hud.widgets.above().map(entry => entry.key)).toEqual(["lines"]);
		expect(h.ctx.hud.widgets.below().map(entry => entry.key)).toEqual(["rows"]);
		ui.setWidget("lines", undefined);
		expect(h.ctx.hud.widgets.above()).toEqual([]);
		expect(h.screen()).not.toContain("first widget line");
	});

	it("hands raw terminal input to extension listeners, which can consume it", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const seen: string[] = [];
		const stop = ui.onTerminalInput(data => {
			seen.push(data);
			return data === "a" ? { consume: true } : undefined;
		});
		h.term.type("ab");
		h.term.paste("pasted");
		expect(seen).toEqual(["a", "b", "\x1b[200~pasted\x1b[201~"]);
		expect(h.composer.text()).toStartWith("b");
		stop();
		h.term.type("c");
		expect(seen).toHaveLength(3);
	});

	it("feeds a listener's rewritten input to older listeners and the focused composer", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const older: string[] = [];
		ui.onTerminalInput(data => {
			older.push(data);
			return undefined;
		});
		ui.onTerminalInput(data => (data === "x" ? { data: "yz" } : data === "q" ? { data: "" } : undefined));
		h.term.type("axq");
		expect(older).toEqual(["a", "y", "z"]);
		expect(h.composer.text()).toStartWith("ayz");
		expect(h.composer.text()).not.toContain("q");
	});
});

describe("ExtensionUiController custom view", () => {
	it("mounts a rows view in the composer's place with the keys; done resolves and restores the composer", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const typed: string[] = [];
		let finish: ((value: string) => void) | undefined;
		const pending = ui.custom<string>((_ui, _theme, _kb, done) => {
			finish = done;
			return {
				render: width => [`custom view ${width}`],
				handleInput: data => typed.push(data),
			} satisfies ExtensionRows;
		});
		await flushMicrotasks();
		expect(h.ctx.showEditorAreaDialog).toHaveBeenCalledTimes(1);
		expect(h.screen()).toContain("custom view");
		h.term.type("q");
		expect(typed).toEqual(["q"]);
		finish!("answer");
		expect(await pending).toBe("answer");
		expect(h.composerFocused()).toBe(true);
		expect(h.screen()).not.toContain("custom view");
	});

	it("shows an overlay and hands its handle to onHandle", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const onHandle = vi.fn();
		void ui.custom<void>(() => ({ render: () => ["overlay view"] }), { overlay: true, onHandle });
		await flushMicrotasks();
		expect(h.ctx.shell.overlays.open()).toBe(true);
		const handle = onHandle.mock.calls[0]![0] as ExtensionOverlayHandle;
		expect(handle.closed).toBe(false);
		expect(handle.isFocused()).toBe(true);
		h.ctx.shell.focus(h.composer.field);
		expect(handle.isFocused()).toBe(false);
		handle.close();
		expect(handle.closed).toBe(true);
		expect(h.ctx.shell.overlays.open()).toBe(false);
	});

	it("captures wheel input for a fullscreen canvas and restores terminal mouse reporting on close", async () => {
		const ctx = createInteractiveModeContext();
		const term = memoryTerminal({ columns: 40, rows: 10 });
		await ctx.shell.start({ theme: currentTheme, native: false, driver: term.options });
		try {
			const seen: MouseEvent[] = [];
			const start = term.output.length;
			const shown = new ExtensionUiController(ctx).showHookCustom<void>(
				(_ui, _theme, _keys, done) =>
					new UiNode("row", {
						children: [
							new UiNode("text", { text: "Nav", basis: 4 }),
							new UiNode("canvas", {
								basis: 20,
								paint: () => ["Reader", "Pinned prompt"],
								onMouse: (event: MouseEvent) => {
									seen.push(event);
									return true;
								},
							}),
						],
						onKey: (key: KeyEvent) => {
							if (key.id !== "q") return false;
							done();
							return true;
						},
					}),
				{ overlay: true, fullscreen: true, mouse: "click" },
			);
			await flushMicrotasks();
			await ctx.shell.nextFrame();
			expect(term.output.slice(start).join("")).toContain("\x1b[?1000h\x1b[?1006h");

			// The centered two-row view starts at screen row 5; the canvas starts at column 5.
			term.feed("\x1b[<69;1;6M");
			term.feed("\x1b[<69;7;6M");
			expect(seen).toEqual([{ action: "press", button: "wheel-down", row: 1, col: 2, mods: ["shift"] }]);

			const closing = term.output.length;
			term.feed("q");
			await shown;
			await ctx.shell.nextFrame();
			expect(term.output.slice(closing).join("")).toContain("\x1b[?1000l\x1b[?1006l");
		} finally {
			ctx.shell.overlays.closeAll();
			await ctx.shell.stop();
			ctx.shell.surface.dispose();
		}
	});

	it("rejects when a custom factory fails, leaving the composer in place", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const failure = new Error("custom factory failed");
		await expect(ui.custom(() => Promise.reject(failure))).rejects.toBe(failure);
		expect(h.ctx.showEditorAreaDialog).not.toHaveBeenCalled();
		expect(h.composerFocused()).toBe(true);
	});

	it("aborts a pending custom factory and disposes its late rows", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const abort = new AbortController();
		const factory = Promise.withResolvers<ExtensionRows>();
		const rows = { render: () => ["late"], dispose: vi.fn() };
		const pending = ui.custom(() => factory.promise, { signal: abort.signal });
		h.composer.setText("draft typed while factory is pending");
		abort.abort();
		await expect(pending).rejects.toBe(abort.signal.reason);
		factory.resolve(rows);
		await flushMicrotasks();
		expect(rows.dispose).toHaveBeenCalledTimes(1);
		expect(h.ctx.showEditorAreaDialog).not.toHaveBeenCalled();
		expect(h.composer.text()).toBe("draft typed while factory is pending");
	});
});

describe("ExtensionUiController hook dialogs", () => {
	it("mounts the selector in the composer's place and restores the composer when it settles", async () => {
		const h = makeHarness();
		const answer = h.controller.showHookSelector("Pick one", ["Alpha", "Beta"]);
		expect(h.ctx.hookSelector).toBeDefined();
		expect(h.composerFocused()).toBe(false);
		h.press("down", "enter");
		expect(await answer).toBe("Beta");
		expect(h.ctx.hookSelector).toBeUndefined();
		expect(h.composerFocused()).toBe(true);
	});

	it("serializes dialogs: a second one waits for the first", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const first = ui.confirm("First?", "one");
		const second = ui.input("Second?");
		expect(h.ctx.hookInput).toBeUndefined();
		h.press("enter");
		expect(await first).toBe(true);
		expect(h.ctx.hookInput).toBeDefined();
		h.term.type("typed");
		h.press("enter");
		expect(await second).toBe("typed");
		expect(h.composerFocused()).toBe(true);
	});

	it("queues a second selector instead of clobbering the open one, skipping it if it aborts before its turn", async () => {
		for (const abortQueuedFirst of [false, true]) {
			const h = makeHarness();
			const abortA = new AbortController();
			const abortB = new AbortController();
			const promiseA = h.controller.showHookSelector("A", ["a1", "a2"], { signal: abortA.signal });
			const dialogA = h.ctx.hookSelector!;
			const promiseB = h.controller.showHookSelector("B", ["b1", "b2"], { signal: abortB.signal });
			// Orphaning A by taking its place is the hang this prevents.
			expect(h.ctx.hookSelector).toBe(dialogA);
			if (abortQueuedFirst) {
				abortB.abort();
				expect(await promiseB).toBeUndefined();
				expect(h.ctx.hookSelector).toBe(dialogA);
			}
			abortA.abort();
			expect(await promiseA).toBeUndefined();
			expect(dialogA.closed).toBe(true);
			if (abortQueuedFirst) {
				expect(h.ctx.showEditorAreaDialog).toHaveBeenCalledTimes(1);
			} else {
				expect(h.ctx.hookSelector).toBeDefined();
				expect(h.ctx.hookSelector).not.toBe(dialogA);
				abortB.abort();
				expect(await promiseB).toBeUndefined();
			}
			expect(h.ctx.hookSelector).toBeUndefined();
			expect(h.composerFocused()).toBe(true);
		}
	});

	it.each([
		["confirmation", "hookSelector", false],
		["hook editor", "hookEditor", undefined],
	] as const)("dismisses a %s and restores the composer when its signal aborts", async (_label, slot, aborted) => {
		const h = makeHarness();
		const abort = new AbortController();
		const result =
			slot === "hookSelector"
				? h.controller.showHookConfirm("High-risk command", "Allow this command?", { signal: abort.signal })
				: h.controller.showHookEditor("Edit", "prefill", { signal: abort.signal });
		const dialog = h.ctx[slot]!;
		abort.abort();
		expect(await result).toBe(aborted);
		expect(dialog.closed).toBe(true);
		expect(h.ctx[slot]).toBeUndefined();
		expect(h.composerFocused()).toBe(true);
	});

	it("submits a prompt-style hook editor on Enter", async () => {
		const h = makeHarness();
		const result = h.controller.showHookEditor("Ask prompt", undefined, undefined, { promptStyle: true });
		h.term.type("answer");
		h.press("enter");
		expect(await result).toBe("answer");
	});
});

describe("ExtensionUiController OSC 7501 run status", () => {
	const report = (body: string) => `\x1b]7501;${body}\x1b\\`;
	const blocked = (kind: "permission" | "question", msg: string) =>
		report(`state=blocked:kind=${kind}:app=omp:msg=${Buffer.from(msg).toString("base64")}`);
	let writes: string[] = [];
	let prevHeadless = false;
	let ttyDescriptor: PropertyDescriptor | undefined;

	beforeEach(() => {
		vi.spyOn(titleGenerator, "setTerminalTitleState").mockImplementation(() => {});
		prevHeadless = setTerminalHeadless(false);
		ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
		Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
		writes = [];
		spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
			writes.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk as Uint8Array));
			return true;
		});
		initProgramStatus();
		setProgramStatusEnabled(true);
		setRunStatus({ state: "working" });
		writes.length = 0;
	});

	afterEach(() => {
		disposeProgramStatus();
		if (ttyDescriptor) Object.defineProperty(process.stdout, "isTTY", ttyDescriptor);
		else Reflect.deleteProperty(process.stdout, "isTTY");
		setTerminalHeadless(prevHeadless);
	});

	it("reports a hook confirm as blocked on permission until answered, also across a settled run", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const answer = ui.confirm("Run terraform apply?", "This changes production.");
		expect(writes).toEqual([blocked("permission", "Run terraform apply? This changes production.")]);
		// The run settles while the dialog still waits: the dialog keeps the record.
		setRunStatus({ state: "done" });
		expect(writes).toHaveLength(1);
		h.press("enter");
		expect(await answer).toBe(true);
		expect(writes.slice(1)).toEqual([report("state=done:app=omp")]);
	});

	it("hands the record to the next queued dialog without reporting completion between prompts", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const first = ui.confirm("Approve deployment?", "terraform apply");
		const second = ui.input("Deployment reason?");
		setRunStatus({ state: "done" });
		h.press("enter");
		expect(await first).toBe(true);
		expect(writes).toEqual([
			blocked("permission", "Approve deployment? terraform apply"),
			blocked("question", "Deployment reason?"),
		]);
		h.press("escape");
		expect(await second).toBeUndefined();
		expect(writes.at(-1)).toBe(report("state=done:app=omp"));
	});

	it("reports a tool approval menu as blocked on permission while it is open and releases it when the call aborts", async () => {
		const h = makeHarness();
		const ui = await h.init();
		const abort = new AbortController();
		const title = "Allow tool: bash\nCommand: gh pr merge";
		const answer = ui.select(title, ["Approve", "Deny"], { signal: abort.signal, blockedKind: "permission" });
		expect(writes).toEqual([blocked("permission", "Allow tool: bash Command: gh pr merge")]);
		abort.abort();
		expect(await answer).toBeUndefined();
		expect(writes.slice(1)).toEqual([report("state=working:app=omp")]);
	});

	it("reports a selector that asks for a permission (a cfg:// change) as blocked on permission", async () => {
		const h = makeHarness();
		await h.init();
		const answer = h.controller.showCollabAwareSelector(
			"Your agent wants to change tui.theme",
			["Approve", "Deny"],
			undefined,
			{ kind: "permission" },
		);
		expect(writes).toEqual([blocked("permission", "Your agent wants to change tui.theme")]);
		h.press("escape");
		expect(await answer).toBeUndefined();
	});
});
