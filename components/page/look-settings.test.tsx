import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Blocks } from "@/components/page/blocks";
import { blockRules } from "@/lib/block-style";
import { bandTheme } from "@/lib/page-sections";
import { DEVICE_MAX, normalizeBlocks, type Block } from "@/lib/blocks";
import { columnControls, controlsFor } from "@/lib/block-controls";
import { col } from "@/lib/templates/template";
import { columnAsBlock } from "@/lib/blocks";
import { countAt } from "@/components/page/count-up";

/**
 * Five looks a design asked for and no setting could give (Founders 2027
 * sales page, 10 Dec 2026). Each is off until somebody sets it, so a block
 * saved before this draws exactly what it drew.
 */
const theme = bandTheme("paper");
const one = (block: Record<string, unknown>): Block => normalizeBlocks([{ id: "b1", ...block }, { id: "tail", type: "spacer", props: { height: 8 } }])[0];
const keysOf = (b: Block) => {
  const t = controlsFor(b);
  return [...t.content, ...t.style, ...t.advanced].flatMap((c) => ("key" in c ? [c.key] : []));
};
const draw = (b: Block, at?: "mobile") => renderToStaticMarkup(<Blocks blocks={[b]} theme={theme} at={at} />);

describe("a buy button that takes its block's own look", () => {
  const style = {
    background: { type: "classic", color: "#C8653D" },
    color: "#FFFFFF",
    radius: 40,
    padding: { t: 16, r: 34, b: 16, l: 34, unit: "px", linked: false },
    fontFamily: "Poppins",
    size: 15.5,
    weight: 600,
  };
  const buy = (props: Record<string, unknown>, responsive?: unknown) =>
    one({ type: "button", props: { text: "Join", action: "buy", ...props }, style, ...(responsive ? { responsive } : {}) });

  it("is left alone until the setting is on", () => {
    expect(blockRules(buy({}), theme)).not.toContain("[data-buy]");
  });

  it("carries the colour, corner, padding and type to the page's buy link", () => {
    const css = blockRules(buy({ ownLook: true }), theme);
    const rule = css.match(/\.bk-b1\.bk-b1 \[data-buy\] a:first-child\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("background-color:#C8653D");
    expect(rule).toContain("color:#FFFFFF");
    expect(rule).toContain("border-radius:40px");
    expect(rule).toContain("padding:16px 34px 16px 34px");
    expect(rule).toContain("font-size:15.5px");
    expect(rule).toContain("font-weight:600");
    expect(rule).toContain("text-align:center");
    expect(rule).not.toContain("width:100%");
  });

  it("is as wide as its column when Full width is on", () => {
    const css = blockRules(buy({ ownLook: true, fullWidth: true }), theme);
    expect(css).toMatch(/\.bk-b1\.bk-b1 \[data-buy\] a:first-child\{[^}]*width:100%/);
    expect(css).toContain(".bk-b1.bk-b1 [data-buy]{display:block}");
  });

  it("can be full width on a phone only", () => {
    const css = blockRules(buy({ ownLook: true }, { tablet: { props: {} }, mobile: { props: { fullWidth: true } } }), theme);
    const [wide, ...rest] = css.split(`@media (max-width:${DEVICE_MAX.mobile}px)`);
    const phone = rest.join("");
    expect(wide).not.toContain("width:100%");
    expect(phone).toContain("width:100%");
    expect(phone).toContain("[data-buy]{display:block}");
  });

  it("is offered on a buy button only", () => {
    expect(keysOf(buy({}))).toContain("ownLook");
    expect(keysOf(one({ type: "button", props: { text: "Read", action: "link", link: "/x" } }))).not.toContain("ownLook");
  });
});

describe("bold text with a colour and weight of its own", () => {
  const text = (style: Record<string, unknown>, responsive?: unknown) =>
    one({ type: "text", props: { html: "<p>One <strong>two</strong></p>" }, style, ...(responsive ? { responsive } : {}) });

  it("says nothing when neither is set", () => {
    expect(blockRules(text({}), theme)).not.toContain("strong");
  });

  it("is a rule on the block's bold text", () => {
    expect(blockRules(text({ strongColor: "#14213A", strongWeight: 600 }), theme)).toContain(".bk-b1.bk-b1 :where(strong,b){color:#14213A;font-weight:600}");
  });

  it("can change on a phone", () => {
    const css = blockRules(text({ strongColor: "#14213A" }, { tablet: { style: {} }, mobile: { style: { strongColor: "#C8653D" } } }), theme);
    expect(css).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-b1.bk-b1 :where(strong,b){color:#C8653D}}`);
  });

  it("drops a colour that is not one", () => {
    expect(text({ strongColor: "red;}" }).style.strongColor).toBeNull();
  });

  it("is offered on text, headings and lists", () => {
    for (const type of ["text", "heading", "iconlist"]) {
      const keys = keysOf(one({ type, props: {} }));
      expect(keys).toContain("strongColor");
      expect(keys).toContain("strongWeight");
    }
  });
});

describe("a list with a line between its items", () => {
  const list = (props: Record<string, unknown>) =>
    one({ type: "iconlist", props: { items: [{ text: "One" }, { text: "Two" }, { text: "Three" }], marker: "none", gap: 28, ...props } });

  it("draws none unless asked, and keeps the gap it had", () => {
    const out = draw(list({}));
    expect(out).toContain("gap:28px");
    expect(out).not.toContain("border-top");
  });

  it("puts a hairline over every item but the first, with the gap split around it", () => {
    const out = draw(list({ divider: true, dividerColor: "#E6E8EC" }));
    expect(out.match(/border-top:1px solid #E6E8EC/g)).toHaveLength(2);
    expect(out.match(/padding-top:14px/g)).toHaveLength(2);
    expect(out.match(/padding-bottom:14px/g)).toHaveLength(2);
    expect(out).toContain("gap:0px");
  });

  it("falls back to the band's hairline colour", () => {
    expect(draw(list({ divider: true }))).toContain(`border-top:1px solid ${theme.rule}`);
  });

  it("has its controls", () => {
    expect(keysOf(list({}))).toContain("divider");
    expect(keysOf(list({ divider: true }))).toContain("dividerColor");
  });
});

describe("a quote in italics", () => {
  const slides = (props: Record<string, unknown>) =>
    one({ type: "slides", props: { items: [{ quote: "It worked.", name: "A B", role: "", image: "", result: "" }], skin: "card", quoteMarks: "none", ...props } });

  it("is upright unless asked", () => {
    expect(draw(slides({}))).not.toContain("font-style:italic");
  });

  it("slants the quote and nothing else", () => {
    const out = draw(slides({ quoteItalic: true }));
    expect(out.match(/font-style:italic/g)).toHaveLength(1);
    expect(out).toMatch(/<p[^>]*font-style:italic[^>]*>(<span[^>]*>)?It worked\./);
  });

  it("has its control", () => {
    expect(keysOf(slides({}))).toContain("quoteItalic");
  });
});

describe("a timeline whose last dot has its own colour", () => {
  const items = [1, 2, 3].map((n) => ({ label: "", number: String(n), date: "", title: `Step ${n}`, text: "" }));
  const timeline = (props: Record<string, unknown>) => one({ type: "timeline", props: { items, dotColor: "#11325B", ...props } });

  it("is the same colour as the rest unless set", () => {
    const out = draw(timeline({}));
    expect(out.match(/background:#11325B/g)).toHaveLength(3);
  });

  it("colours only the last dot", () => {
    const out = draw(timeline({ lastDotColor: "#C8653D" }));
    expect(out.match(/background:#11325B/g)).toHaveLength(2);
    expect(out.match(/background:#C8653D/g)).toHaveLength(1);
    expect(out.lastIndexOf("background:#C8653D")).toBeGreaterThan(out.lastIndexOf("background:#11325B"));
  });

  it("has its control", () => {
    expect(keysOf(timeline({}))).toContain("lastDotColor");
  });

  it("draws a number over its dot, not under it", () => {
    // The dot is positioned, so it paints over anything that is not. A number
    // set inside its dot (a white 1 on a navy disc) was hidden behind it.
    expect(draw(timeline({}))).toMatch(/<div class="relative text-center"[^>]*><span[^>]*>1<\/span>/);
  });
});

describe("a list whose items have a label in a column of their own", () => {
  const items = [{ label: "No plan?", text: "A plan." }, { label: "No time?", text: "A system." }];
  const list = (props: Record<string, unknown>, responsive?: unknown) =>
    one({ type: "iconlist", props: { items, marker: "none", gap: 44, ...props }, ...(responsive ? { responsive } : {}) });

  it("leaves a list with no labels as it always was", () => {
    const b = one({ type: "iconlist", props: { items: [{ text: "One" }, { text: "Two" }], marker: "none", gap: 28 } });
    expect(draw(b)).not.toContain("--il-");
    expect(blockRules(b, theme)).not.toContain("--il-");
  });

  it("sets the label beside the text at the share asked for", () => {
    const b = list({ labelWidth: 40, labelGap: 32 });
    expect(blockRules(b, theme)).toContain(".bk-b1.bk-b1{--il-cols:minmax(0,40fr) minmax(0,60fr);--il-label-gap:32px}");
    const out = draw(b);
    expect(out).toContain("grid-template-columns:var(--il-cols)");
    expect(out).toContain("gap:var(--il-label-gap)");
    expect(out.indexOf("No plan?")).toBeLessThan(out.indexOf("A plan."));
  });

  it("stacks the label over the text on a phone that says so", () => {
    const b = list({ labelWidth: 40, labelGap: 32 }, { tablet: { props: {} }, mobile: { props: { labelWidth: 0, labelGap: 8 } } });
    expect(blockRules(b, theme)).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-b1.bk-b1{--il-cols:minmax(0,1fr);--il-label-gap:8px}}`);
  });

  it("draws the device's own numbers on the builder canvas", () => {
    const b = list({ labelWidth: 40, labelGap: 32 }, { tablet: { props: {} }, mobile: { props: { labelWidth: 0, labelGap: 8 } } });
    const out = draw(b, "mobile");
    expect(out).toContain("--il-cols:minmax(0,1fr)");
    expect(out).toContain("--il-label-gap:8px");
  });

  it("gives the label a type of its own", () => {
    const out = draw(list({ labelWidth: 40, labelFont: "Inter", labelSize: 18, labelWeight: "700", labelColor: "#11325B", labelLineHeight: 1.4 }));
    expect(out).toMatch(/<span[^>]*line-height:1\.4[^>]*>No plan\?/);
    expect(out).toMatch(/<span[^>]*font-size:18px[^>]*>No plan\?/);
    expect(out).toMatch(/<span[^>]*font-weight:700[^>]*>No plan\?/);
    expect(out).toMatch(/<span[^>]*color:#11325B[^>]*>No plan\?/);
  });

  it("has its controls once a line carries a label", () => {
    expect(keysOf(list({}))).toEqual(expect.arrayContaining(["labelWidth", "labelGap", "labelFont", "labelSize", "labelLineHeight", "labelWeight", "labelColor"]));
    expect(keysOf(one({ type: "iconlist", props: { items: [{ text: "One" }] } }))).not.toContain("labelWidth");
  });
});

describe("the space between a list's lines, per device", () => {
  const list = (props: Record<string, unknown>, responsive?: unknown) =>
    one({ type: "iconlist", props: { items: [{ text: "One" }, { text: "Two" }], marker: "none", gap: 44, ...props }, ...(responsive ? { responsive } : {}) });
  const phone = { tablet: { props: {} }, mobile: { props: { gap: 36 } } };

  it("is a variable once a phone has its own, on a list with a line between its items", () => {
    const b = list({ divider: true }, phone);
    const css = blockRules(b, theme);
    expect(css).toContain(".bk-b1.bk-b1{--il-gap:44px}");
    expect(css).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-b1.bk-b1{--il-gap:36px}}`);
    const out = draw(b);
    expect(out).toContain("padding-top:calc(var(--il-gap) / 2)");
    expect(out).toContain("padding-bottom:calc(var(--il-gap) / 2)");
  });

  it("is the phone's number on the builder canvas", () => {
    expect(draw(list({ divider: true }, phone), "mobile")).toContain("padding-top:18px");
  });

  it("is still the desktop's gap everywhere on a plain list, held back for the live pages that carry one", () => {
    const b = list({}, phone);
    expect(blockRules(b, theme)).not.toContain("--il-gap");
    expect(draw(b)).toContain("gap:44px");
    expect(draw(b, "mobile")).toContain("gap:44px");
  });
});

describe("a link button that is full width on a phone only", () => {
  const link = (responsive?: unknown) => one({ type: "button", props: { text: "Read", action: "link", link: "/x" }, ...(responsive ? { responsive } : {}) });
  const phone = { tablet: { props: {} }, mobile: { props: { fullWidth: true } } };

  it("keeps the inline width it always had when every width agrees", () => {
    const b = link();
    expect(draw(b)).not.toContain("--btn-");
    expect(blockRules(b, theme)).not.toContain("--btn-");
  });

  it("reads its width per device on a page", () => {
    const b = link(phone);
    const css = blockRules(b, theme);
    expect(css).toContain(".bk-b1.bk-b1{--btn-d:inline-block;--btn-w:auto}");
    expect(css).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-b1.bk-b1{--btn-d:block;--btn-w:100%}}`);
    const out = draw(b);
    expect(out).toContain("display:var(--btn-d)");
    expect(out).toContain("width:var(--btn-w)");
  });

  it("is full width on the phone's builder canvas", () => {
    const out = draw(link(phone), "mobile");
    expect(out).toContain("width:100%");
    expect(out).not.toContain("var(--btn-");
  });
});

describe("a column that stays in view while the page scrolls", () => {
  const row = (second: Record<string, unknown> | null) =>
    one({ type: "row", props: { containerType: "grid", gridColumns: "minmax(0,1fr) 400px" }, columns: [[], []], columnStyles: [null, second ? col(second) : null] });
  const rule = (css: string) => css.match(/\.bk-b1\.bk-b1 > \[data-row\] > :nth-child\(2\)\{([^}]*)\}/)?.[1] ?? "";

  it("is not sticky unless asked", () => {
    expect(blockRules(row({ radius: 4 }), theme)).not.toContain("sticky");
  });

  it("pins at the distance set, and takes its own height so it has room to travel", () => {
    const r = rule(blockRules(row({ colSticky: true, colStickyTop: 24 }), theme));
    expect(r).toContain("position:sticky");
    expect(r).toContain("top:24px");
    expect(r).toContain("align-self:flex-start");
  });

  it("can be let go on a tablet, where the columns stack", () => {
    const css = blockRules(row({ colSticky: true, colStickyTop: 24, responsive: { tablet: { style: { colSticky: false }, props: {} }, mobile: { style: {}, props: {} } } }), theme);
    const tablet = css.split(`@media (max-width:${DEVICE_MAX.tablet}px)`)[1] ?? "";
    expect(tablet).toMatch(/:nth-child\(2\)\{[^}]*position:revert/);
  });

  it("has its controls on the column panel", () => {
    const r = row({ colSticky: true });
    const keys = (b: Block, i: number) => columnControls(columnAsBlock(b, i), true).flatMap((c) => ("key" in c ? [c.key] : []));
    expect(keys(r, 0)).toContain("colSticky");
    expect(keys(r, 0)).not.toContain("colStickyTop");
    expect(keys(r, 1)).toContain("colStickyTop");
  });
});

describe("figures that count up as they scroll into view", () => {
  const stats = (props: Record<string, unknown>) =>
    one({ type: "stats", props: { items: [{ value: "36", label: "live classes", detail: "" }, { value: "~26", label: "consults", detail: "" }], layout: "strip", ...props } });

  it("stay as written unless asked", () => {
    expect(draw(stats({}))).not.toContain("data-count-up");
  });

  it("are marked for counting, with the real figure in the page as sent", () => {
    const out = draw(stats({ countUp: true }));
    expect(out.match(/data-count-up/g)).toHaveLength(2);
    expect(out).toContain(">36<");
    expect(out).toContain(">~26<");
  });

  it("count the number and keep the words around it", () => {
    expect(countAt("17,000+", 0.5)).toBe("8,500+");
    expect(countAt("~26", 1)).toBe("~26");
    expect(countAt("$57M", 0)).toBe("$0M");
    expect(countAt("4.9 stars", 0.5)).toBe("2.5 stars");
  });

  it("leave a figure with no number alone", () => {
    expect(countAt("Soon", 0.5)).toBeNull();
  });

  it("have their control", () => {
    expect(keysOf(stats({}))).toContain("countUp");
  });
});

describe("a buy button's hover, when it takes its block's look", () => {
  const buy = (props: Record<string, unknown>) =>
    one({ type: "button", props: { text: "Join", action: "buy", ownLook: true, ...props }, style: { background: { type: "classic", color: "#C8653D" } } });

  it("does nothing on hover unless set", () => {
    expect(blockRules(buy({}), theme)).not.toContain(":hover");
  });

  it("lifts and takes its hover colour", () => {
    const css = blockRules(buy({ hoverLift: true, hoverColor: "#D9774F" }), theme);
    const hover = css.match(/\[data-buy\] a:first-child:hover\{([^}]*)\}/)?.[1] ?? "";
    expect(hover).toContain("background:#D9774F");
    expect(hover).toContain("transform:translateY(-1px)");
    expect(hover).toContain("box-shadow:");
    expect(css).toMatch(/\[data-buy\] a:first-child\{[^}]*transition:/);
  });

  it("has its controls beside the switch that makes them apply", () => {
    expect(keysOf(buy({}))).toEqual(expect.arrayContaining(["hoverLift", "hoverColor"]));
    expect(keysOf(one({ type: "button", props: { text: "Join", action: "buy" } }))).not.toContain("hoverLift");
  });
});
