// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CommunityBanner } from "@/components/library/community-banner";

/**
 * The library's program banner (12 Dec 2026): the program a member holds that
 * lives in Circle, first on the page, one button into Circle in a new tab.
 */
const card = { title: "Founders 2027", href: "/community?o=00cbf8c6-b718-4053-9f2d-beb9d2953b2e", imageUrl: "https://cdn.example.test/founders.webp" };
const doc = (html: string) => new DOMParser().parseFromString(html, "text/html");

describe("the program banner", () => {
  it("opens the community in a new tab, as a plain link that nothing prefetches", () => {
    const d = doc(renderToStaticMarkup(<CommunityBanner card={card} />));
    const links = [...d.querySelectorAll("a")];
    expect(links).toHaveLength(1);
    const a = links[0];
    expect(a.getAttribute("href")).toBe(card.href);
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a.textContent?.trim()).toBe("Open the community");
  });

  it("says what it is, in the agreed words", () => {
    const text = doc(renderToStaticMarkup(<CommunityBanner card={card} />)).body.textContent ?? "";
    expect(text).toContain("Your program");
    expect(text).toContain("Founders 2027");
    expect(text).toContain("Everything for this program is in the community: the live classes, the calls and your group.");
    expect(text).toContain("Opens in a new tab, already signed in. On your phone, the Circle app uses the password from Circle’s own email.");
  });

  it("shows the program picture when there is one", () => {
    const d = doc(renderToStaticMarkup(<CommunityBanner card={card} />));
    const imgs = [...d.querySelectorAll("img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([card.imageUrl]);
    expect(d.querySelector("[data-banner-picture]")).not.toBeNull();
  });

  it("draws without a picture column when there is none, never an empty box", () => {
    const d = doc(renderToStaticMarkup(<CommunityBanner card={{ ...card, imageUrl: null }} />));
    expect(d.querySelector("img")).toBeNull();
    expect(d.querySelector("[data-banner-picture]")).toBeNull();
  });
});
