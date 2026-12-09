// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { OfferPriceFields } from "@/components/admin/offer-price-fields";
import { newOfferPrice } from "@/lib/offer-prices";
import { pricesField } from "@/lib/prices-field";

const LONG = "Content Engine [IG] + LinkedIn - Monthly (7-day free trial, cancel any time)";

let host: HTMLDivElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

describe("a way to pay's name", () => {
  it("takes a name longer than 40 characters", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<OfferPriceFields prices={[newOfferPrice("p1")]} currency="usd" name="prices" />));

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Label"]')!;
    // -1 is what the DOM reports when no maxlength is set. The browser, not
    // the handler, is what refused the 41st character.
    expect(input.maxLength).toBe(-1);
    act(() => root.unmount());
  });

  it("offers instalments under Bills and shows How many", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<OfferPriceFields prices={[newOfferPrice("p1")]} currency="usd" name="prices" />));
    const bills = host.querySelector<HTMLSelectElement>('select[aria-label="Bills"]')!;
    expect([...bills.options].map((o) => o.textContent)).toContain("In instalments");
    const posted = () => JSON.parse(host!.querySelector<HTMLInputElement>('input[name="prices"]')!.value);
    act(() => {
      bills.value = "plan";
      bills.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector<HTMLInputElement>('input[aria-label="How many"]')!.value).toBe("3");
    expect(posted()[0]).toMatchObject({ billingType: "recurring", interval: "month", installments: 3 });
    act(() => {
      bills.value = "one_time";
      bills.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(posted()[0].installments).toBeNull();
    act(() => root.unmount());
  });

  it("keeps the whole name through the save", () => {
    const raw = JSON.stringify([{ ...newOfferPrice("p1"), label: LONG, priceCents: 2900 }]);
    expect(pricesField.parse(raw)[0].label).toBe(LONG);
  });
});

describe("a first payment and a term (offer prices only)", () => {
  // Founders 2027 before its two settings: 12 monthly payments of $150.
  const plan = () => ({ ...newOfferPrice("p1"), billingType: "recurring" as const, interval: "month" as const, installments: 12, priceCents: 15000 });
  const mount = (termSettings: boolean) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<OfferPriceFields prices={[plan()]} currency="usd" name="prices" termSettings={termSettings} />));
    return root;
  };
  const posted = () => JSON.parse(host!.querySelector<HTMLInputElement>('input[name="prices"]')!.value)[0];
  const type = (el: HTMLInputElement, value: string) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      set.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("posts both when an offer's plan sets them", () => {
    const root = mount(true);
    type(host!.querySelector<HTMLInputElement>('input[aria-label="First payment"]')!, "1500");
    act(() => host!.querySelector<HTMLInputElement>('input[aria-label="Access ends with the term"]')!.click());
    expect(posted()).toMatchObject({ installments: 12, firstPaymentCents: 150000, accessEndsWithTerm: true });
    // And the save accepts exactly what the editor posts.
    expect(pricesField.safeParse(JSON.stringify([posted()])).success).toBe(true);
    act(() => root.unmount());
  });

  it("clears both when the price stops being a plan", () => {
    const root = mount(true);
    type(host!.querySelector<HTMLInputElement>('input[aria-label="First payment"]')!, "1500");
    act(() => host!.querySelector<HTMLInputElement>('input[aria-label="Access ends with the term"]')!.click());
    const bills = host!.querySelector<HTMLSelectElement>('select[aria-label="Bills"]')!;
    act(() => {
      bills.value = "month";
      bills.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(posted()).toMatchObject({ installments: null, firstPaymentCents: null, accessEndsWithTerm: false });
    act(() => {
      bills.value = "one_time";
      bills.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(posted()).toMatchObject({ firstPaymentCents: null, accessEndsWithTerm: false });
    act(() => root.unmount());
  });

  it("blank means no first payment", () => {
    const root = mount(true);
    const first = host!.querySelector<HTMLInputElement>('input[aria-label="First payment"]')!;
    type(first, "1500");
    type(first, "");
    expect(posted().firstPaymentCents).toBeNull();
    act(() => root.unmount());
  });

  it("locks free days while there is a first payment: the two contradict each other", () => {
    const root = mount(true);
    const free = () => host!.querySelector<HTMLInputElement>('input[aria-label="Free trial days"]')!;
    expect(free().disabled).toBe(false);
    type(host!.querySelector<HTMLInputElement>('input[aria-label="First payment"]')!, "1500");
    expect(free().disabled).toBe(true);
    expect(posted().trialDays).toBeNull();
    act(() => root.unmount());
  });

  it("shows neither on a product's plan, which is rendered without the prop", () => {
    const root = mount(false);
    expect(host!.querySelector('input[aria-label="First payment"]')).toBeNull();
    expect(host!.querySelector('input[aria-label="Access ends with the term"]')).toBeNull();
    act(() => root.unmount());
  });

  it("shows neither on an offer price that is not a plan", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<OfferPriceFields prices={[{ ...plan(), installments: null }]} currency="usd" name="prices" termSettings />));
    expect(host.querySelector('input[aria-label="First payment"]')).toBeNull();
    act(() => root.unmount());
  });
});

describe("how long a one-payment price's access lasts (offer prices only)", () => {
  const oneOff = () => ({ ...newOfferPrice("p1"), priceCents: 300000 });
  const mount = (termSettings: boolean, price = oneOff()) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<OfferPriceFields prices={[price]} currency="usd" name="prices" termSettings={termSettings} />));
    return root;
  };
  const posted = () => JSON.parse(host!.querySelector<HTMLInputElement>('input[name="prices"]')!.value)[0];
  const field = () => host!.querySelector<HTMLInputElement>('input[aria-label="Access lasts (months)"]');
  const type = (el: HTMLInputElement, value: string) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      set.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("posts the months, and the save accepts what the editor posts", () => {
    const root = mount(true);
    type(field()!, "12");
    expect(posted().accessMonths).toBe(12);
    expect(pricesField.safeParse(JSON.stringify([posted()])).success).toBe(true);
    act(() => root.unmount());
  });

  it("blank means the buyer keeps it", () => {
    const root = mount(true);
    type(field()!, "12");
    type(field()!, "");
    expect(posted().accessMonths).toBeNull();
    act(() => root.unmount());
  });

  it("goes away, and is cleared, when the price becomes recurring", () => {
    const root = mount(true);
    type(field()!, "12");
    const bills = host!.querySelector<HTMLSelectElement>('select[aria-label="Bills"]')!;
    act(() => {
      bills.value = "month";
      bills.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(field()).toBeNull();
    expect(posted().accessMonths).toBeNull();
    act(() => root.unmount());
  });

  it("is not offered on a product's price", () => {
    const root = mount(false);
    expect(field()).toBeNull();
    act(() => root.unmount());
  });
});
