import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Blocks } from "@/components/page/blocks";
import { blockRules } from "@/lib/block-style";
import { bandTheme } from "@/lib/page-sections";
import { DEVICE_MAX, normalizeBlocks, propsFor, type Block } from "@/lib/blocks";
import { controlsFor, writeControl } from "@/lib/block-controls";

/**
 * A countdown's box numbers can differ by device.
 *
 * The editor already offered Space between, Padding and both sizes per device,
 * and the page drew the desktop's numbers at every width: four boxes sized for
 * a 380px card wrapped to two rows in a phone's 285px (the Founders page's buy
 * box, 10 Dec 2026). A countdown with one set of numbers for every width keeps
 * the inline numbers it always had.
 */
const theme = bandTheme("paper");
const base = { kind: "date", due: "2030-12-31T23:59", zone: "UTC", boxGap: 8, boxPadding: 11, boxMinWidth: 74, digitSize: 28, labelSize: 10 };
const countdown = (responsive?: unknown): Block[] =>
  normalizeBlocks([
    { id: "k1", type: "countdown", props: base, ...(responsive ? { responsive } : {}) },
    { id: "tail", type: "spacer", props: { height: 8 } },
  ]);
const phone = { tablet: { props: {} }, mobile: { props: { boxGap: 4, boxPadding: 7, boxMinWidth: 60, digitSize: 24, labelSize: 8 } } };

describe("one set of numbers for every width", () => {
  it("stays inline, with no variable anywhere", () => {
    const b = countdown();
    expect(renderToStaticMarkup(<Blocks blocks={b} theme={theme} />)).not.toContain("--cd-");
    expect(blockRules(b[0], theme)).not.toContain("--cd-");
  });
});

describe("numbers that differ on a phone", () => {
  const b = countdown(phone);

  it("are written per width in the block's rules", () => {
    const css = blockRules(b[0], theme);
    expect(css).toContain(".bk-k1.bk-k1{--cd-gap:8px;--cd-pad:11px;--cd-min:74px;--cd-digit:28px;--cd-label:10px}");
    expect(css).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-k1.bk-k1{--cd-gap:4px;--cd-pad:7px;--cd-min:60px;--cd-digit:24px;--cd-label:8px}}`);
    expect(css).not.toContain(`@media (max-width:${DEVICE_MAX.tablet}px){.bk-k1.bk-k1{--cd-`);
  });

  it("are read by the boxes through the variables on a page", () => {
    const out = renderToStaticMarkup(<Blocks blocks={b} theme={theme} />);
    for (const v of ["gap:var(--cd-gap)", "padding:var(--cd-pad)", "min-width:var(--cd-min)", "font-size:var(--cd-digit)", "font-size:var(--cd-label)"]) expect(out).toContain(v);
    expect(out).not.toContain("min-width:74px");
  });

  it("are the device's own numbers on the builder canvas", () => {
    const out = renderToStaticMarkup(<Blocks blocks={b} theme={theme} at="mobile" />);
    expect(out).toContain("min-width:60px");
    expect(out).toContain("padding:7px");
    expect(out).not.toContain("var(--cd-");
  });

  it("keeps the fit-the-digits floor where a width leaves Least wide at 0", () => {
    const css = blockRules(countdown({ tablet: { props: {} }, mobile: { props: { boxMinWidth: 0 } } })[0], theme);
    expect(css).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-k1.bk-k1{--cd-min:3.5em}}`);
  });
});

describe("the editor's Least wide control", () => {
  it("writes the phone's own number when the phone is being edited", () => {
    const b = countdown()[0];
    const tabs = controlsFor(b);
    const c = [...tabs.content, ...tabs.style, ...tabs.advanced].find((x) => "key" in x && x.key === "boxMinWidth")!;
    const out = writeControl(b, c, 60, "mobile");
    expect(out.props.boxMinWidth).toBe(74);
    expect(propsFor(out, "mobile").boxMinWidth).toBe(60);
  });
});
