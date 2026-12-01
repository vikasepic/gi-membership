// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { defaultRows, SECTIONS, sectionDef } from "@/lib/page-sections";

/**
 * What stays on screen while a long section scrolls.
 *
 * Pinning itself is CSS and jsdom lays nothing out, so that part is checked in
 * a real browser at three widths (the numbers are in the commit message). What
 * is tested here is the behaviour around it: the measured offset the pinned
 * parts sit at, the jump to the top of a newly chosen section, and the phone's
 * section picker.
 */

vi.mock("@/app/admin/pages/actions", () => ({
  saveSectionAction: vi.fn(async () => ({})),
  publishPageAction: vi.fn(async () => ({})),
  discardDraftAction: vi.fn(async () => ({ row: defaultRows(SECTIONS)[0] })),
  copyPageAction: vi.fn(async () => ({})),
}));
vi.mock("@/app/admin/templates/actions", () => ({ saveGlobalBlocksAction: vi.fn(), saveTemplateAction: vi.fn() }));
vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));

// The toolbar's height as the browser would report it, and the observer that
// says when it changed. jsdom has neither.
let barHeight = 68;
let resized: (() => void) | null = null;
class FakeResizeObserver {
  constructor(cb: () => void) {
    resized = cb;
  }
  observe() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", FakeResizeObserver);
Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
  configurable: true,
  get(this: HTMLElement) {
    return this.hasAttribute("data-editor-bar") ? barHeight : 0;
  },
});

// Where the section panel and the toolbar are on screen.
let panelTop = 300;
const BAR_BOTTOM = 68;
vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
  const top = this.hasAttribute("data-editor-panel") ? panelTop : 0;
  const bottom = this.hasAttribute("data-editor-bar") ? BAR_BOTTOM : top;
  return { top, bottom, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
});
const scrolled = vi.fn();
HTMLElement.prototype.scrollIntoView = scrolled;

const { PageEditor } = await import("@/components/admin/page-editor");

let host: HTMLDivElement | null = null;
beforeEach(() => {
  barHeight = 68;
  panelTop = 300;
  scrolled.mockClear();
});
afterEach(() => {
  host?.remove();
  host = null;
});

function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  act(() =>
    createRoot(host!).render(
      <PageEditor
        ownerType="product"
        ownerId="11111111-1111-1111-1111-111111111111"
        initial={defaultRows(SECTIONS)}
        money={{ priceLabel: "$9", termsLabel: null }}
        previewHref="/p/x?preview=1"
      />,
    ),
  );
  return host;
}

const offset = (el: HTMLElement) =>
  (el.querySelector("[data-editor-bar]")!.parentElement as HTMLElement).style.getPropertyValue("--editor-bar");

const railButton = (el: HTMLElement, title: string) =>
  [...el.querySelectorAll<HTMLButtonElement>('nav[aria-label="Sections"] button:not([role="switch"])')].find((b) =>
    b.textContent?.includes(title),
  )!;

describe("the offset the pinned parts sit at", () => {
  it("is the toolbar's real height", () => {
    expect(offset(mount())).toBe("68px");
  });

  it("follows the toolbar when it wraps to a second row", () => {
    const el = mount();
    barHeight = 110;
    act(() => resized!());
    expect(offset(el)).toBe("110px");
  });
});

describe("choosing another section", () => {
  it("starts the new one at its top when you had scrolled into the old one", () => {
    const el = mount();
    panelTop = -900;
    act(() => railButton(el, sectionDef("solution")!.title).click());
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect((scrolled.mock.contexts[0] as HTMLElement).hasAttribute("data-editor-panel")).toBe(true);
  });

  it("does not move the page when the section's top is already in view", () => {
    const el = mount();
    panelTop = 300;
    act(() => railButton(el, sectionDef("solution")!.title).click());
    expect(scrolled).not.toHaveBeenCalled();
  });
});

describe("the section picker in the bar (the phone's way to switch)", () => {
  it("lists every section and opens the one chosen", () => {
    const el = mount();
    const picker = el.querySelector<HTMLSelectElement>('select[aria-label="Section"]')!;
    expect(picker.options).toHaveLength(SECTIONS.length);
    expect(picker.value).toBe("hero");
    expect(el.textContent).toContain(sectionDef("hero")!.purpose);

    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    act(() => {
      set.call(picker, "solution");
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(el.textContent).toContain(sectionDef("solution")!.purpose);
    expect(el.textContent).not.toContain(sectionDef("hero")!.purpose);
    expect(el.querySelector<HTMLSelectElement>('select[aria-label="Section"]')!.value).toBe("solution");
  });

  it("says which sections are hidden from the page", () => {
    const el = mount();
    const off = el.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    act(() => off.click());
    const first = el.querySelector<HTMLSelectElement>('select[aria-label="Section"]')!.options[0];
    expect(first.textContent).toContain("hidden");
  });
});

describe("the card that holds the list and the section", () => {
  it("does not hide its overflow, which would stop anything inside it pinning", () => {
    // `overflow: hidden` makes the card the box its children pin against, and
    // the card does not scroll: the list and the section bar would be marked
    // sticky and never stick. `clip` rounds the corners without that.
    const src = readFileSync("components/admin/page-editor.tsx", "utf8");
    const card = src.match(/className="grid grid-cols-1[^"]*"/)?.[0] ?? "";
    expect(card).toContain("overflow-clip");
    expect(card).not.toContain("overflow-hidden");
  });
});
