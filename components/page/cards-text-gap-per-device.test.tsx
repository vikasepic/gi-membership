import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Blocks } from "@/components/page/blocks";
import { blockRules } from "@/lib/block-style";
import { bandTheme } from "@/lib/page-sections";
import { DEVICE_MAX, normalizeBlocks, propsFor, type Block } from "@/lib/blocks";
import { controlsFor, writeControl } from "@/lib/block-controls";

/**
 * A card's "Title to text" gap can differ by device.
 *
 * It was one inline number for every width, so a list whose note sits beside
 * its line on a desktop and under it on a phone could not open the gap up
 * where the note drops (the Founders page's five programs, 10 Dec 2026: 103px
 * short on a tablet). A block that sets one value for every width keeps the
 * inline number it always had.
 */
const theme = bandTheme("paper");
const items = [{ title: "One", body: "Note one", icon: "", image: "" }, { title: "Two", body: "Note two", icon: "", image: "" }];
const cards = (props: Record<string, unknown>, responsive?: unknown): Block[] =>
  normalizeBlocks([
    { id: "c1", type: "cards", props: { items, columns: 1, skin: "plain", media: "none", ...props }, ...(responsive ? { responsive } : {}) },
    { id: "tail", type: "spacer", props: { height: 8 } },
  ]);
const phone = { tablet: { props: { cardTextGap: 14 } }, mobile: { props: { cardTextGap: 18 } } };

describe("one gap for every width", () => {
  it("stays the inline number, with no variable anywhere", () => {
    const b = cards({ cardTextGap: 2 });
    expect(renderToStaticMarkup(<Blocks blocks={b} theme={theme} />)).not.toContain("--card-text-gap");
    expect(blockRules(b[0], theme)).not.toContain("--card-text-gap");
  });
});

describe("a gap that differs by device", () => {
  const b = cards({ cardTextGap: 2 }, phone);

  it("is written once per width in the block's rules", () => {
    const css = blockRules(b[0], theme);
    expect(css).toContain(".bk-c1.bk-c1{--card-text-gap:2px}");
    expect(css).toContain(`@media (max-width:${DEVICE_MAX.tablet}px){.bk-c1.bk-c1{--card-text-gap:14px}}`);
    expect(css).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-c1.bk-c1{--card-text-gap:18px}}`);
  });

  it("is read by the card through the variable on a page", () => {
    const out = renderToStaticMarkup(<Blocks blocks={b} theme={theme} />);
    expect(out).toMatch(/margin-(top|bottom):var\(--card-text-gap/);
    expect(out).not.toMatch(/margin-(top|bottom):2px/);
  });

  it("is the device's own number on the builder canvas", () => {
    const out = renderToStaticMarkup(<Blocks blocks={b} theme={theme} at="mobile" />);
    expect(out).toMatch(/margin-(top|bottom):18px/);
  });

  it("falls back to the skin's own gap where no width sets one", () => {
    const only = cards({}, { tablet: { props: {} }, mobile: { props: { cardTextGap: 18 } } });
    const out = renderToStaticMarkup(<Blocks blocks={only} theme={theme} />);
    expect(out).toMatch(/margin-(top|bottom):var\(--card-text-gap, ?\.[45]rem\)/);
    expect(blockRules(only[0], theme)).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-c1.bk-c1{--card-text-gap:18px}}`);
  });
});

describe("the editor's Title to text control", () => {
  it("writes the phone's own number when the phone is being edited, and leaves the desktop's alone", () => {
    const b = cards({ cardTextGap: 2 })[0];
    const tabs = controlsFor(b);
    const c = [...tabs.content, ...tabs.style, ...tabs.advanced].find((x) => "key" in x && x.key === "cardTextGap")!;
    const out = writeControl(b, c, 18, "mobile");
    expect(out.props.cardTextGap).toBe(2);
    expect(propsFor(out, "mobile").cardTextGap).toBe(18);
  });
});
