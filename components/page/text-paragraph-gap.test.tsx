import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { Blocks } from "@/components/page/blocks";
import { bandTheme } from "@/lib/page-sections";
import { normalizeBlocks } from "@/lib/blocks";

/**
 * A text block's Paragraph gap has to win on a real page.
 *
 * The first version set a variable and let the layered `.rich p` rule read it.
 * On a page it did nothing: the site's typography writes `:root p
 * {margin-bottom}` outside any layer, and unlayered CSS beats layered CSS
 * whatever the selectors say. Every unit test passed, because none of them
 * loaded the site's rule beside the block's (found 10 Dec 2026, measuring a
 * page that used the setting and came out 660px too tall).
 *
 * So the text block marks its rich text when the gap is set, and two unlayered
 * rules, more specific than `:root p`, read the variable there.
 */
const theme = bandTheme("paper");
const html = "<p>One.</p><p><strong>Two.</strong></p><p>Three.</p>";
const text = (style: Record<string, unknown>) =>
  normalizeBlocks([{ id: "t1", type: "text", props: { html }, style }, { id: "tail", type: "spacer", props: { height: 8 } }]);
const render = (style: Record<string, unknown>) => renderToStaticMarkup(<Blocks blocks={text(style)} theme={theme} />);

describe("the mark on the rich text", () => {
  it("is there when the block sets a gap", () => {
    expect(render({ paragraphGap: 24 })).toMatch(/<div class="rich" data-gap=""/);
  });

  it("is there for a gap of zero, which is a real answer", () => {
    expect(render({ paragraphGap: 0 })).toMatch(/<div class="rich" data-gap=""/);
  });

  it("is not there for a block that never set one, so its paragraphs are spaced exactly as before", () => {
    const out = render({});
    expect(out).toContain('<div class="rich">');
    expect(out).not.toContain("data-gap");
  });
});

describe("the rules that read it", () => {
  const sheet = readFileSync("app/globals.css", "utf8");
  const flat = sheet.replace(/\s+/g, " ");
  /** Whether `needle` sits inside any `@layer … { }` block of the stylesheet. */
  const layered = (needle: string) => {
    const at = sheet.indexOf(needle);
    expect(at, `${needle} is in the stylesheet`).toBeGreaterThan(-1);
    let depth = 0;
    let inLayer = 0;
    const stack: boolean[] = [];
    for (let i = 0; i < at; i++) {
      if (sheet[i] === "{") {
        const head = sheet.slice(sheet.lastIndexOf("}", i) + 1, i);
        const isLayer = /@layer\s+[\w-]+\s*$/.test(head.trim());
        stack.push(isLayer);
        if (isLayer) inLayer++;
        depth++;
      } else if (sheet[i] === "}") {
        if (stack.pop()) inLayer--;
        depth--;
      }
    }
    return inLayer > 0;
  };

  it("are outside every layer, or the site's own paragraph rule beats them", () => {
    expect(layered(":root .rich[data-gap] p")).toBe(false);
    expect(layered(":root .rich[data-gap] > :last-child")).toBe(false);
  });

  it("space the paragraphs by the block's variable and leave nothing under the last", () => {
    expect(flat).toContain(":root .rich[data-gap] p { margin-bottom: var(--para-gap); }");
    expect(flat).toContain(":root .rich[data-gap] > :last-child { margin-bottom: 0; }");
  });

  it("leave the ordinary rich-text spacing as it was", () => {
    expect(flat).toContain(".rich p { margin-bottom: 0.75rem; }");
  });
});
