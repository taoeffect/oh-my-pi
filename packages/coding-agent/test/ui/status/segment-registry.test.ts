import { describe, expect, it } from "bun:test";
import type { StatusLineSegmentId } from "../../../src/config/status-line-schema";
import { statusSegs } from "../../../src/ui/status/status-line";
import { corpusStatusFacts } from "./fixture";

describe("status-line segment registry", () => {
	it("skips a segment id no renderer owns and keeps the others", () => {
		// Settings only warn about a typo in `statusLine.leftSegments` and keep the id,
		// so the bar gets ids that the `StatusLineSegmentId` type says cannot exist.
		const segs = statusSegs(
			{ preset: "custom", leftSegments: ["modle" as StatusLineSegmentId, "model"], rightSegments: [] },
			corpusStatusFacts(),
		);

		expect(segs.map(seg => seg.key)).toEqual(["model"]);
	});
});
