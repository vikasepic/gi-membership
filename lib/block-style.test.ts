import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { contrastRatio } from "@/lib/color";
import { bandTheme, BAND_STYLE_KEYS } from "@/lib/page-sections";
import { DEVICE_MAX, newBlock, normalizeBlocks, type Block } from "@/lib/blocks";
import {
  backgroundCss,
  blockColors,
  blockCssAt,
  blockRules,
  blockTextRules,
  blockWrapperCss,
  dimCss,
  typographyCss,
} from "@/lib/block-style";

const paper = bandTheme("paper");
const navy = bandTheme("navy");

const withStyle = (type: Parameters<typeof newBlock>[0], patch: Record<string, unknown>): Block => {
  const b = newBlock(type);
  return { ...b, style: { ...b.style, ...patch } as Block["style"] };
};

describe("dimCss", () => {
  it("writes all four sides with the unit", () => {
    expect(dimCss({ t: 1, r: 2, b: 3, l: 4, u: "px", link: false })).toBe("1px 2px 3px 4px");
  });

  it("respects a non-pixel unit", () => {
    expect(dimCss({ t: 1, r: 0, b: 1, l: 0, u: "rem", link: true })).toBe("1rem 0rem 1rem 0rem");
  });
});

describe("colours follow the band", () => {
  it("a heading with no colour of its own takes the band's text colour", () => {
    expect(blockColors(newBlock("heading"), paper).fg).toBe(paper.fg);
    expect(blockColors(newBlock("heading"), navy).fg).toBe(navy.fg);
  });

  it("switching band changes it — this is the bug the prototype had", () => {
    const h = newBlock("heading");
    expect(blockColors(h, paper).fg).not.toBe(blockColors(h, navy).fg);
  });

  it("a colour someone chose is never overwritten by the band", () => {
    const h = withStyle("heading", { color: "#008060" });
    expect(blockColors(h, paper).fg).toBe("#008060");
    expect(blockColors(h, navy).fg).toBe("#008060");
  });

  it("a button fills with the band accent and labels itself readably", () => {
    for (const key of BAND_STYLE_KEYS) {
      const t = bandTheme(key);
      const c = blockColors(newBlock("button"), t);
      expect(c.fill).toBe(t.accent);
      expect(contrastRatio(c.fg, c.fill)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("a button given its own fill still gets a readable label", () => {
    // The label has to derive from the fill, not the band: the fill is what is
    // directly behind the text and the value most likely to be overridden.
    for (const fill of ["#ffffff", "#000000", "#b0532f", "#f3dbe9", "#11325b"]) {
      const b = withStyle("button", { background: { ...newBlock("button").style.background, type: "classic", color: fill } });
      const c = blockColors(b, navy);
      expect(c.fill).toBe(fill);
      expect(contrastRatio(c.fg, fill)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("every block type reads legibly on every band", () => {
    for (const key of BAND_STYLE_KEYS) {
      const t = bandTheme(key);
      for (const type of ["heading", "text", "iconlist", "slides"] as const) {
        const c = blockColors(newBlock(type), t);
        const ground = type === "slides" ? c.fill : t.bg;
        expect(
          contrastRatio(c.fg, ground),
          `${type} on ${key} (${c.fg} on ${ground})`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("a divider is a hairline from the band, not a fixed light grey", () => {
    expect(blockColors(newBlock("divider"), navy).fg).toBe(navy.rule);
    expect(blockColors(newBlock("divider"), paper).fg).toBe(paper.rule);
  });

  it("icons take the band accent, so Navy's accent is not Paper's", () => {
    expect(blockColors(newBlock("iconlist"), navy).accent).toBe(navy.accent);
    expect(blockColors(newBlock("iconlist"), navy).accent).not.toBe(blockColors(newBlock("iconlist"), paper).accent);
  });
});

describe("backgroundCss", () => {
  const bg = newBlock("text").style.background;

  it("renders nothing when the type is none", () => {
    expect(backgroundCss({ ...bg, type: "none", color: "#fff" }, paper)).toEqual({});
  });

  it("renders a classic colour", () => {
    expect(backgroundCss({ ...bg, type: "classic", color: "#f1efe9" }, paper).backgroundColor).toBe("#f1efe9");
  });

  it("renders an image with its size, position and repeat", () => {
    const css = backgroundCss({ ...bg, type: "classic", image: "https://x.test/a.jpg" }, paper);
    expect(css.backgroundImage).toBe("url('https://x.test/a.jpg')");
    expect(css.backgroundSize).toBe("cover");
    expect(css.backgroundRepeat).toBe("no-repeat");
  });

  it("cannot be broken out of with a quote in the image value", () => {
    // The value lands inside url('…'). A quote here would end the URL and let
    // whatever follows become another declaration.
    const css = backgroundCss({ ...bg, type: "classic", image: "a.jpg');background:url('evil" }, paper);
    expect(css.backgroundImage).not.toContain("evil');");
    expect(String(css.backgroundImage).match(/'/g)).toHaveLength(2);
  });

  it("renders a linear gradient with both stops", () => {
    const css = backgroundCss({ ...bg, type: "gradient", from: "#11325b", to: "#832a63", angle: 90 }, paper);
    expect(css.backgroundImage).toBe("linear-gradient(90deg, #11325b 0%, #832a63 100%)");
  });

  it("renders a radial gradient without an angle", () => {
    const css = backgroundCss({ ...bg, type: "gradient", shape: "radial", from: "#000000", to: "#ffffff" }, paper);
    expect(css.backgroundImage).toContain("radial-gradient(circle at center");
    expect(css.backgroundImage).not.toContain("deg");
  });

  it("falls back to band colours for a gradient with no colours chosen", () => {
    const css = backgroundCss({ ...bg, type: "gradient" }, navy);
    expect(css.backgroundImage).toContain(navy.accent);
    expect(css.backgroundImage).toContain(navy.panel);
  });
});

describe("typographyCss", () => {
  it("leaves out everything unset, so the theme supplies it", () => {
    expect(typographyCss(newBlock("heading").style)).toEqual({});
  });

  it("emits only what was overridden", () => {
    const css = typographyCss({ ...newBlock("heading").style, size: 28, weight: 700 });
    expect(css).toEqual({ fontSize: "28px", fontWeight: 700 });
  });

  it("emits a text transform only when it is not none", () => {
    expect(typographyCss({ ...newBlock("heading").style, transform: "uppercase" }).textTransform).toBe("uppercase");
  });
});

describe("blockWrapperCss", () => {
  it("writes the box model", () => {
    // A newly dropped block starts at zero on every side. It used to arrive
    // with a 16 in the bottom box that nobody had typed, which reads as a
    // value somebody chose rather than as a default.
    const css = blockWrapperCss(newBlock("text"), paper);
    expect(css.margin).toBe("0px 0px 0px 0px");
    expect(css.padding).toBe("0px 0px 0px 0px");
  });

  it("still gives a stored block with no margin the one it always had", () => {
    // The other half, and the one that matters: a row saved before today, or
    // written by hand, carried no margin and was rendered with 16. Changing
    // what a NEW block starts at must not move it.
    const stored = normalizeBlocks([{ id: "b1", type: "text", props: { html: "<p>x</p>" } }])[0];
    expect(blockWrapperCss(stored, paper).margin).toBe("0px 0px 16px 0px");
  });

  it("caps the measure at the width that was asked for", () => {
    const px = withStyle("text", { width: "custom", maxWidthValue: 680, maxWidthUnit: "px" });
    expect(blockWrapperCss(px, paper).maxWidth).toBe("680px");

    const pct = withStyle("text", { width: "custom", maxWidthValue: 60, maxWidthUnit: "%" });
    expect(blockWrapperCss(pct, paper).maxWidth).toBe("60%");

    expect(blockWrapperCss(withStyle("text", { width: "auto" }), paper).maxWidth).toBeUndefined();
    expect(blockWrapperCss(withStyle("text", { width: "fit" }), paper).maxWidth).toBe("fit-content");
  });

  it("treats a custom width with no number as no width at all", () => {
    // A max-width of zero collapses the block to nothing, which looks like the
    // block was deleted rather than mis-set.
    const css = blockWrapperCss(withStyle("text", { width: "custom", maxWidthValue: null }), paper);
    expect(css.maxWidth).toBeUndefined();
  });

  it("centres the BOX without centring the words", () => {
    // The whole point of splitting the control. One switch used to do both, so
    // asking for a centred column of text centred every line inside it too.
    const css = blockWrapperCss(
      withStyle("text", { blockAlign: "center", textAlign: "left", width: "custom", maxWidthValue: 680 }),
      paper,
    );
    expect(css.marginLeft).toBe("auto");
    expect(css.marginRight).toBe("auto");
    expect(css.textAlign).toBe("left");
  });

  it("centres the words without moving the box", () => {
    const css = blockWrapperCss(withStyle("text", { blockAlign: "left", textAlign: "center" }), paper);
    expect(css.textAlign).toBe("center");
    expect(css.marginLeft).toBeUndefined();
  });

  it("pushes the box right with one auto margin", () => {
    const css = blockWrapperCss(
      withStyle("text", { blockAlign: "right", width: "custom", maxWidthValue: 400 }),
      paper,
    );
    expect(css.marginLeft).toBe("auto");
    expect(css.marginRight).toBeUndefined();
  });

  it("rounds the corner only when there is a background to round", () => {
    expect(blockWrapperCss(withStyle("text", { radius: 20 }), paper).borderRadius).toBeUndefined();
    const filled = withStyle("text", {
      radius: 20,
      background: { ...newBlock("text").style.background, type: "classic", color: "#eeeeee" },
    });
    expect(blockWrapperCss(filled, paper).borderRadius).toBe("20px");
  });
});

describe("hiding a block at a width", () => {
  // Rewritten to new intent. These were Tailwind classes (`max-md:hidden`,
  // `lg:hidden`), whose rem-based screens move with the reader's font size and
  // start one pixel off DEVICE_MAX. Now they are rules off the block's own
  // selector, on the same boundaries as everything else it emits.
  const rules = (b: Block) => blockRules(b, paper);

  it("says nothing when the block shows everywhere", () => {
    expect(rules(newBlock("text"))).not.toContain("display:none");
  });

  it("emits one band per hidden width", () => {
    const b = newBlock("text");
    const hidden = { ...b, style: { ...b.style, hideMobile: true, hideDesktop: true } };
    const css = rules(hidden);
    expect(css).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-${b.id}.bk-${b.id}{display:none}}`);
    expect(css).toContain(`@media (width > ${DEVICE_MAX.tablet}px){.bk-${b.id}.bk-${b.id}{display:none}}`);
  });

  it("gives the tablet flag a band that touches neither neighbour", () => {
    // The half pixel is the point: (…,767], (767,1023], (1023,…) leave no
    // width belonging to two bands or to none.
    const b = newBlock("text");
    const hidden = { ...b, style: { ...b.style, hideTablet: true } };
    expect(rules(hidden)).toContain(
      `@media (width > ${DEVICE_MAX.mobile}px) and (max-width:${DEVICE_MAX.tablet}px){.bk-${b.id}.bk-${b.id}{display:none}}`,
    );
  });

  it("hides after the frame, so display:none beats the display the frame set", () => {
    const b = newBlock("row");
    const hidden = { ...b, style: { ...b.style, hideMobile: true } };
    const css = rules(hidden);
    expect(css.indexOf("display:none")).toBeGreaterThan(css.indexOf(`.bk-${b.id}.bk-${b.id}{`));
  });
});

describe("colours that come from props are validated", () => {
  const iconlist = (iconColor: unknown): Block => {
    const b = newBlock("iconlist");
    return { ...b, props: { ...b.props, iconColor } };
  };

  it("uses an icon colour someone chose", () => {
    expect(blockColors(iconlist("#008060"), paper).accent).toBe("#008060");
  });

  it("falls back to the band accent when unset", () => {
    expect(blockColors(iconlist(null), navy).accent).toBe(navy.accent);
  });

  it("refuses anything that is not a hex value", () => {
    // props are not schema-checked the way style is, and this lands in a style
    // attribute.
    for (const junk of ["red;background:url(x)", "javascript:1", 42, {}, "expression(alert(1))"]) {
      expect(blockColors(iconlist(junk), paper).accent).toBe(paper.accent);
    }
  });
});

/**
 * Two type settings a designer's file kept needing raw CSS for: the space
 * between paragraphs in a text block, and balanced line breaks. Both are off
 * until someone sets them, so a page saved before they existed must render
 * exactly as it did.
 */
describe("paragraph gap and balanced lines", () => {
  const one = (raw: Record<string, unknown>): Block => normalizeBlocks([raw])[0];
  const text = (extra: Record<string, unknown> = {}) =>
    one({ id: "t1", type: "text", props: { html: "<p>One</p><p>Two</p>" }, ...extra });
  const heading = (extra: Record<string, unknown> = {}) =>
    one({ id: "h1", type: "heading", props: { text: "A heading", tag: "h2" }, ...extra });

  it("leaves a text block that never set either exactly as it was", () => {
    expect(blockRules(text(), paper)).toMatchInlineSnapshot(`".bk-t1.bk-t1{margin:0px 0px 16px 0px;padding:0px 0px 0px 0px;text-align:left;line-height:1.625;color:#16181f}"`);
    expect(blockRules(text({ style: { size: 18 }, responsive: { mobile: { style: { size: 16 } } } }), paper)).toMatchInlineSnapshot(`".bk-t1.bk-t1{margin:0px 0px 16px 0px;padding:0px 0px 0px 0px;text-align:left;line-height:1.625;color:#16181f}@media (width > 1023px){.bk-t1.bk-t1,.bk-t1.bk-t1 :where(h1,h2,h3,h4,h5,h6,p,li,ul,ol,blockquote){font-size:18px}}@media (max-width:767px){.bk-t1.bk-t1,.bk-t1.bk-t1 :where(h1,h2,h3,h4,h5,h6,p,li,ul,ol,blockquote){font-size:16px}}"`);
  });

  it("leaves a heading that never set either exactly as it was", () => {
    expect(blockRules(heading(), paper)).toMatchInlineSnapshot(`".bk-h1.bk-h1{margin:0px 0px 16px 0px;padding:0px 0px 0px 0px;text-align:left;font-size:clamp(1.7rem,3.4vw,2.4rem);font-weight:600;line-height:1.15;letter-spacing:-0.015em;color:#16181f}"`);
    expect(blockRules(heading({ style: { size: 40 }, responsive: { mobile: { style: { size: 28 } } } }), paper)).toMatchInlineSnapshot(`".bk-h1.bk-h1{margin:0px 0px 16px 0px;padding:0px 0px 0px 0px;text-align:left;font-size:clamp(1.7rem,3.4vw,2.4rem);font-weight:600;line-height:1.15;letter-spacing:-0.015em;color:#16181f}@media (width > 1023px){.bk-h1.bk-h1,.bk-h1.bk-h1 :where(h1,h2,h3,h4,h5,h6,p,li,ul,ol,blockquote){font-size:40px}}@media (max-width:767px){.bk-h1.bk-h1,.bk-h1.bk-h1 :where(h1,h2,h3,h4,h5,h6,p,li,ul,ol,blockquote){font-size:28px}}"`);
  });

  it("normalises a block saved before these existed to unset", () => {
    expect(text().style.paragraphGap).toBeNull();
    expect(text().style.balance).toBe(false);
    expect(heading().style.balance).toBe(false);
  });

  it("keeps a sane gap and drops nonsense", () => {
    expect(text({ style: { paragraphGap: 24 } }).style.paragraphGap).toBe(24);
    expect(text({ style: { paragraphGap: 0 } }).style.paragraphGap).toBe(0);
    for (const junk of [-4, 121, 9999, "24", NaN, Infinity, null, {}, true]) {
      expect(text({ style: { paragraphGap: junk } }).style.paragraphGap).toBeNull();
    }
  });

  it("keeps balance only when it is really true", () => {
    expect(heading({ style: { balance: true } }).style.balance).toBe(true);
    for (const junk of ["true", 1, null, {}]) expect(heading({ style: { balance: junk } }).style.balance).toBe(false);
  });

  it("drops a nonsense gap from a device override too", () => {
    const b = text({ style: { paragraphGap: 24 }, responsive: { mobile: { style: { paragraphGap: -1 } } } });
    expect(b.responsive?.mobile.style.paragraphGap).toBeNull();
  });

  it("normalises to the same thing twice", () => {
    const once = normalizeBlocks([
      { id: "t1", type: "text", props: { html: "<p>x</p>" }, style: { paragraphGap: 24, balance: true }, responsive: { mobile: { style: { paragraphGap: 16 } } } },
    ]);
    expect(normalizeBlocks(JSON.parse(JSON.stringify(once)))).toEqual(once);
  });

  it("sets the gap on the block when desktop sets it, and says nothing narrower", () => {
    const css = blockRules(text({ style: { paragraphGap: 24 } }), paper);
    expect(css).toMatch(/\.bk-t1\.bk-t1\{[^}]*--para-gap:24px/);
    expect(css.match(/--para-gap/g)).toHaveLength(1);
  });

  it("gives a phone its own gap when mobile overrides it", () => {
    const b = text({ style: { paragraphGap: 24 }, responsive: { mobile: { style: { paragraphGap: 16 } } } });
    const css = blockRules(b, paper);
    expect(css).toMatch(/\.bk-t1\.bk-t1\{[^}]*--para-gap:24px/);
    expect(css).toContain(`@media (max-width:${DEVICE_MAX.mobile}px){.bk-t1.bk-t1{--para-gap:16px}}`);
    // The canvas draws one width at a time from the same values.
    expect((blockCssAt(b, paper, "desktop") as Record<string, unknown>)["--para-gap"]).toBe("24px");
    expect((blockCssAt(b, paper, "mobile") as Record<string, unknown>)["--para-gap"]).toBe("16px");
  });

  it("is read by the rich-text paragraphs, falling back to today's spacing, and the last one keeps no space below", () => {
    // The stylesheet is the other half of the contract: the variable above is
    // only a gap if `.rich p` reads it.
    const sheet = readFileSync("app/globals.css", "utf8").replace(/\s+/g, " ");
    expect(sheet).toContain(".rich p { margin-bottom: var(--para-gap, 0.75rem); }");
    expect(sheet).toContain(".rich > :last-child { margin-bottom: 0; }");
  });

  it("does not offer a gap to a heading", () => {
    const css = blockRules(heading({ style: { paragraphGap: 24 } }), paper);
    expect(css).not.toContain("--para-gap");
  });

  it("balances a heading's lines when asked, at every width", () => {
    const b = heading({ style: { balance: true } });
    const css = blockRules(b, paper);
    expect(css).toMatch(new RegExp(`@media \\(width > ${DEVICE_MAX.tablet}px\\)\\{[^{]*\\{[^}]*text-wrap:balance`));
    expect(css).toMatch(new RegExp(`@media \\(max-width:${DEVICE_MAX.mobile}px\\)\\{[^{]*\\{[^}]*text-wrap:balance`));
    expect(blockTextRules(b, "mobile")).toContain("text-wrap:balance");
  });

  it("balances a text block's paragraphs when asked", () => {
    expect(blockRules(text({ style: { balance: true } }), paper)).toContain("text-wrap:balance");
  });

  it("emits nothing new when balance is off", () => {
    expect(blockRules(heading({ style: { balance: false } }), paper)).toBe(blockRules(heading(), paper));
    expect(blockRules(heading(), paper)).not.toContain("text-wrap");
  });
});
