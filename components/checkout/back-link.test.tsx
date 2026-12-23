// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

/** Next's Link, down to what matters here: a plain click navigates unless onNavigate stops it. */
const went = vi.fn();
vi.mock("next/link", () => ({
  default: ({ href, onNavigate, children }: { href: string; onNavigate?: (e: { preventDefault(): void }) => void; children: ReactNode }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        let stopped = false;
        onNavigate?.({ preventDefault: () => (stopped = true) });
        if (!stopped) went(href);
      }}
    >
      {children}
    </a>
  ),
}));

const { BackLink } = await import("@/components/checkout/back-link");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
let back: ReturnType<typeof vi.spyOn>;

/** How the person reached the checkout, as a browser reports it. */
function arrived(by: { historyLength: number; referrer?: string; canGoBack?: boolean }) {
  vi.spyOn(window.history, "length", "get").mockReturnValue(by.historyLength);
  vi.spyOn(document, "referrer", "get").mockReturnValue(by.referrer ?? "");
  (window as { navigation?: unknown }).navigation =
    by.canGoBack === undefined ? undefined : { canGoBack: by.canGoBack };
}

function click() {
  act(() => root.render(<BackLink href="/o/getting-leads-online">Back</BackLink>));
  act(() => host.querySelector("a")!.click());
}

beforeEach(() => {
  went.mockClear();
  back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("the checkout's back link", () => {
  it("goes back to the page they came from", () => {
    arrived({ historyLength: 3, canGoBack: true });
    click();
    expect(back).toHaveBeenCalledTimes(1);
    expect(went).not.toHaveBeenCalled();
  });

  it("goes back in a browser without the Navigation API", () => {
    arrived({ historyLength: 2, referrer: "https://grow.greaterinside.com/o/getting-leads-online" });
    click();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("goes back to a page on another site that linked straight here", () => {
    arrived({ historyLength: 2, referrer: "https://greaterinside.com/", canGoBack: false });
    click();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("opens the sales page when the checkout was opened from an email", () => {
    arrived({ historyLength: 2, canGoBack: false });
    click();
    expect(back).not.toHaveBeenCalled();
    expect(went).toHaveBeenCalledWith("/o/getting-leads-online");
  });

  it("opens the sales page in a new tab, where there is nothing behind it", () => {
    arrived({ historyLength: 1, referrer: "https://grow.greaterinside.com/", canGoBack: false });
    click();
    expect(back).not.toHaveBeenCalled();
    expect(went).toHaveBeenCalledWith("/o/getting-leads-online");
  });
});
