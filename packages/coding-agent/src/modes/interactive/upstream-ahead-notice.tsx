/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The fork's "upstream release is ahead" notice: natively a warning notice row;
 * a text terminal draws it boxed by warning rules (`Upstream Release`, then the
 * message). A fork build cannot install upstream releases, so the notice only
 * asks the user to wait for a matching fork update.
 */
import type { JSXNode } from "@oh-my-pi/pi-tui";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { bold } from "@oh-my-pi/pi-tui/theme/theme";
import { AnsiText } from "../../ui/transcript/ansi-text";
import { Notice } from "../../ui/transcript/messages/notices";

export function UpstreamAheadNotice(props: { readonly version: string }): JSXNode {
	const message = `The original OMP project has released ${props.version}, which goes beyond this fork. Wait for a matching update from this fork.`;
	const theme = currentTheme();
	const title = bold(theme.fg("warning", "Upstream Release"));
	const rule = (): JSXNode => (
		<canvas paint={width => [theme.fg("warning", theme.symbols.box.horizontal.repeat(width))]} />
	);
	return (
		<Notice
			tone="warning"
			message={[{ t: "Upstream release", s: "strong" }, { t: ` · ${message}` }]}
			terminal={
				<col>
					{rule()}
					<AnsiText text={`${title}\n${theme.fg("muted", message)}`} padX={1} />
					{rule()}
				</col>
			}
		/>
	);
}
