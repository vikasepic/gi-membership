"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { cssAtDevice } from "@/lib/css-at-device";
import { saveSectionAction, publishPageAction, discardDraftAction } from "@/app/admin/pages/actions";
import { usePresence, PresenceNote } from "@/components/admin/presence";
import type { StoreRender } from "@/components/page/storefront-blocks";
import { copyToClipboard, readClipboard, onClipboardChange, type Clip } from "@/lib/clipboard";
import { sectionClip, pastedSection } from "@/lib/section-clip";
import { CopyPage } from "@/components/admin/copy-page";
import { ContextMenu, menuAt, type MenuState } from "@/components/admin/context-menu";
import type { PageSource } from "@/lib/pages";
import { SectionBand, type PageMoney } from "@/components/page/sales-page";
import {
  BAND_STYLES,
  sectionDef,
  type SectionRow,
  buildSectionView,
  type BandStyleKey,
} from "@/lib/page-sections";
import { BlockEditor, type GlobalIndex } from "@/components/admin/block-editor";
import { saveGlobalBlocksAction } from "@/app/admin/templates/actions";
import type { SectionEdit } from "@/components/admin/section-settings";
import type { OfferPrice } from "@/lib/offer-prices";
import { DeviceSwitch } from "@/components/admin/device-switch";
import { blocksForSection, isUnconverted } from "@/lib/section-to-blocks";
import { starterBlocks } from "@/lib/page-starter";
import { warnNotBuyable } from "@/lib/page-buyable";
import { DEVICE_CANVAS, type Block, type Device } from "@/lib/blocks";
import { PREVIEW_SCOPE, inlineCss, siteTypographyCssAt, type SitePreview } from "@/lib/site-typography";
import { CheckoutSlots, previewCheckoutSlots } from "@/components/checkout/slots";
import type { OwnerType } from "@/lib/pages";

// The page editor.
//
// Ten rows; open one to edit it and watch it beside the fields. One Save at the
// top writes every section that changed — still one row per section underneath,
// which is what stops saving one of them discarding another.
// The preview renders SectionBand — the same component the live page renders —
// so it cannot show something a buyer would not see. A preview built from a
// separate mock-up goes stale the first time one side changes, and nobody
// notices until it is already wrong in production.

type Draft = Record<string, unknown>;

// Where the list and the section bar pin: straight under the toolbar, whose
// measured height (its 8px of air included) is --editor-bar. 4.25rem is that
// height on one row, for the first paint before it has been measured.
const UNDER_BAR = "top-[var(--editor-bar,4.25rem)]";

// Preview widths come from lib/blocks: the same three the builder edits at and
// the same three the emitted CSS breaks at. A preview on its own list of widths
// is a preview that can disagree with the page.

export function PageEditor({
  ownerType,
  store,
  ownerId,
  initial,
  money,
  previewHref,
  publishNote,
  settingsHasDraft,
  pageSources = [],
  preview,
}: {
  ownerType: OwnerType;
  /** Live catalogue and memberships for the canvas. Home page only. */
  store?: StoreRender;
  ownerId: string;
  initial: SectionRow[];
  money: PageMoney;
  /** The real page with ?preview=1, which shows drafts to an admin. */
  previewHref: string;
  /** Shown after a page publish when the owner itself is not live yet. */
  publishNote?: string;
  /** Whether SEO or custom code have a draft waiting; counts toward "not published". */
  settingsHasDraft?: boolean;
  /** Other pages that could be used as a template. */
  pageSources?: PageSource[];
  /** The store's fonts and site typography, so the preview is not a lie. */
  preview?: SitePreview;
}) {
  const [rows, setRows] = useState<SectionRow[]>(initial);
  const [openKey, setOpenKey] = useState<string | null>(initial[0]?.sectionKey ?? null);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [device, setDevice] = useState<Device>("desktop");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<string | null>(null);
  const [settingsDraft, setSettingsDraft] = useState(!!settingsHasDraft);

  const dirtyKeys = Object.keys(dirty).filter((k) => dirty[k]);
  const draftKeys = rows.filter((r) => r.hasDraft).map((r) => r.sectionKey);

  // What saveAll reads, kept current by hand.
  //
  // The builder's Publish runs `save()` and then `onPublish()` inside ONE
  // click handler. Between the two React has re-rendered, but the handler's
  // `onPublish` is the closure from before the save, whose `rows` still hold
  // the old updated_at and whose `dirty` still says the section is dirty. So
  // the publish saved a second time against a stale baseline and reported
  // "changed by someone else" with nobody else there. Refs see the truth
  // whichever render the caller came from.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const savingRef = useRef(false);
  const unpublished = dirtyKeys.length + draftKeys.length + (settingsDraft ? 1 : 0);

  // The store's type, in the admin, reaching only what wears the class — the
  // admin's own chrome keeps its own.
  //
  // Written for the width being previewed rather than as media queries: this
  // preview is 390px wide inside a 1900px window, so a `max-width:767px` query
  // would never fire and the phone view would quietly show the desktop type.
  // The builder writes its own copy of this for the same reason, at whatever
  // width IT is showing.
  const previewCss = useMemo(
    () =>
      preview
        ? [
            preview.fontCss,
            siteTypographyCssAt(preview.typography, device, `.${PREVIEW_SCOPE}`),
            preview.pageCss ? inlineCss(cssAtDevice(preview.pageCss, device)) : "",
          ]
            .filter(Boolean)
            .join("\n")
        : "",
    [preview, device],
  );

  /**
   * The prices a Ways to pay block can draw in these previews.
   *
   * Third renderer, same blind spot: the live page resolves a named offer
   * server-side per render, and neither this preview nor the block builder has
   * such a pass. Without it a section preview shows "that offer has no price
   * showing" over an offer with three — and the preview's whole claim is that
   * it is the component the live page renders.
   */
  const [byOffer, setByOffer] = useState<PageMoney["byOffer"]>({});
  useEffect(() => {
    let alive = true;
    void fetch("/api/offers")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { offers?: { id: string; currency?: string; prices?: OfferPrice[] }[] } | null) => {
        if (!alive || !j?.offers) return;
        const map: NonNullable<PageMoney["byOffer"]> = {};
        for (const o of j.offers) {
          if (!o.prices?.length) continue;
          map[o.id] = {
            prices: o.prices,
            currency: o.currency ?? "usd",
            buyHref: `/checkout/offer?offer=${o.id}`,
          };
        }
        setByOffer(map);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const moneyWithPrices = useMemo(() => ({ ...money, byOffer }), [money, byOffer]);

  /**
   * One save for the whole page.
   *
   * Still one write per section underneath — that is what stops a save of one
   * section discarding another — but the writer should not have to think about
   * which rows are dirty. Only changed sections are sent.
   */
  /**
   * Write every changed section, and SAY whether it worked.
   *
   * It set an error into state and returned quietly before, which is fine for
   * the button beside the message. The builder needs the answer itself: it
   * closes on success and must stay open on failure, and state set during an
   * await is not readable by the caller that awaited it.
   */
  async function saveAll(): Promise<string | null> {
    const keys = Object.keys(dirtyRef.current).filter((k) => dirtyRef.current[k]);
    if (keys.length === 0 || savingRef.current) return null;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    setPublished(null);
    for (const key of keys) {
      const row = rowsRef.current.find((r) => r.sectionKey === key);
      if (!row) continue;
      const def = sectionDef(row.sectionKey);
      const fd = new FormData();
      fd.append("ownerType", ownerType);
      fd.append("ownerId", ownerId);
      fd.append("sectionKey", row.sectionKey);
      fd.append("enabled", String(row.enabled));
      fd.append("style", row.style);
      fd.append("accent", row.accent ?? "");
      fd.append("variant", row.variant ?? "");
      fd.append("background", row.background ? JSON.stringify(row.background) : "");
      fd.append("cssId", row.cssId ?? "");
      fd.append("cssClass", row.cssClass ?? "");
      fd.append("layout", row.layout ? JSON.stringify(row.layout) : "");
      fd.append("content", JSON.stringify({ ...def?.defaults, ...(row.content as Draft) }));
      // What this editor loaded. The write refuses a row that has moved since,
      // so the second of two people on one section is told rather than
      // silently winning.
      fd.append("baseUpdatedAt", row.updatedAt ?? "");
      const res = await saveSectionAction({}, fd);
      if (res.error) {
        const message = `${def?.title ?? row.sectionKey}: ${res.error}`;
        setSaveError(message);
        savingRef.current = false;
        setSaving(false);
        return message;
      }
      // Move the baseline forward, or the next save compares against a stamp
      // the database has already replaced and reports a conflict with nobody.
      // And it is a draft now, until somebody publishes it. The refs first,
      // so a caller still holding this render's closures sees it too.
      const moved = (r: SectionRow) =>
        r.sectionKey === key ? { ...r, hasDraft: true, updatedAt: res.updatedAt ?? r.updatedAt } : r;
      dirtyRef.current = { ...dirtyRef.current, [key]: false };
      rowsRef.current = rowsRef.current.map(moved);
      setDirty((d) => ({ ...d, [key]: false }));
      setRows((rs) => rs.map(moved));
    }
    savingRef.current = false;
    setSaving(false);
    setSavedAt(Date.now());
    return null;
  }

  /**
   * Save what is dirty, then make it live. One section or the page.
   *
   * Save first, because Publish is the button people press when they are
   * done, and "done" includes the change they just typed. A save that fails
   * stops the publish: nothing half-done goes live.
   */
  async function publish(sectionKey?: string): Promise<string | null> {
    if (publishing) return null;
    setPublishing(true);
    setPublished(null);
    const failed = await saveAll();
    if (failed) {
      setPublishing(false);
      return failed;
    }
    const fd = new FormData();
    fd.append("ownerType", ownerType);
    fd.append("ownerId", ownerId);
    fd.append("sectionKey", sectionKey ?? "");
    const res = await publishPageAction({}, fd);
    setPublishing(false);
    if (res.error) {
      setSaveError(res.error);
      return res.error;
    }
    const stamps = res.updatedAt ?? {};
    setRows((rs) =>
      rs.map((r) =>
        !sectionKey || r.sectionKey === sectionKey
          ? { ...r, hasDraft: false, updatedAt: stamps[r.sectionKey] ?? r.updatedAt }
          : r,
      ),
    );
    if (!sectionKey) setSettingsDraft(false);
    setPublished(sectionKey ? "Section published." : publishNote ? `Page published. ${publishNote}` : "Published.");
    return null;
  }

  /**
   * Save, then open the preview.
   *
   * The tab is opened before the await: a window.open that follows an await
   * is what browsers treat as a popup and block. `alreadySaved` is for the
   * builder, which has just saved through its own button and only needs the
   * tab.
   */
  async function openPreview(hash?: string, opts: { alreadySaved?: boolean } = {}): Promise<void> {
    const w = window.open("about:blank", "_blank");
    if (!opts.alreadySaved) {
      const failed = await saveAll();
      if (failed) {
        w?.close();
        return;
      }
    }
    if (w) w.location.href = `${previewHref}${hash ? `#${hash}` : ""}`;
  }

  async function discard(row: SectionRow) {
    const title = sectionDef(row.sectionKey)?.title ?? row.sectionKey;
    if (!window.confirm(`Throw away the draft of ${title} and go back to what is live?`)) return;
    const fd = new FormData();
    fd.append("ownerType", ownerType);
    fd.append("ownerId", ownerId);
    fd.append("sectionKey", row.sectionKey);
    const res = await discardDraftAction({}, fd);
    if (res.error || !res.row) {
      setSaveError(res.error ?? "Could not discard that draft.");
      return;
    }
    const live = res.row;
    setRows((rs) => rs.map((r) => (r.sectionKey === row.sectionKey ? live : r)));
    setDirty((d) => ({ ...d, [row.sectionKey]: false }));
  }

  // The scroll-into-view that used to run here is gone with the accordion:
  // opening a section no longer collapses another, so nothing jumps and there
  // is nothing to scroll back to.

  const patch = (key: string, next: Partial<SectionRow>) => {
    setRows((rs) => rs.map((r) => (r.sectionKey === key ? { ...r, ...next } : r)));
    setDirty((d) => ({ ...d, [key]: true }));
  };

  // True only while nothing has been written anywhere on this page — the
  // starter fills every band at once, and offering it over work someone has
  // already done would be a button that destroys a page.
  const pageIsBlank = rows.every((r) => {
    const v = buildSectionView(r);
    return !v || blocksForSection(v).length === 0;
  });

  function fillFromStarter() {
    const starter = starterBlocks();
    setRows((rs) =>
      rs.map((r) => {
        const blocks = starter[r.sectionKey] ?? [];
        if (blocks.length === 0) return r;
        return { ...r, content: { ...(r.content as Record<string, unknown>), blocks } };
      }),
    );
    setDirty(Object.fromEntries(rows.filter((r) => (starter[r.sectionKey] ?? []).length > 0).map((r) => [r.sectionKey, true])));
  }

  // A page whose every button goes to a link is a page nobody can buy from. It
  // renders perfectly and converts at zero, and nothing else in the system
  // notices — the blocks are valid and the page is valid; only the money is
  // missing. Computed from what is on screen, so it clears the moment you fix
  // it rather than after a save.
  const notBuyable = warnNotBuyable(rows);
  const openRow = rows.find((r) => r.sectionKey === openKey) ?? null;
  const openDef = openRow ? sectionDef(openRow.sectionKey) : null;

  // Per section, not per page. Two people on different bands of the same page
  // are not in each other's way, and a warning that fires when nothing is
  // wrong is a warning everyone learns to scroll past.
  const editors = usePresence(
    "section",
    openKey ? `${ownerType}:${ownerId}:${openKey}` : null,
  );

  // A section copied in another product's editor has to be pasteable here
  // without a reload — that is the whole point of copying it.
  const [clip, setClip] = useState<Clip | null>(null);
  useEffect(() => {
    const sync = () => setClip(readClipboard());
    sync();
    return onClipboardChange(sync);
  }, []);

  const [menu, setMenu] = useState<MenuState>(null);

  // What stays on screen while a long section scrolls: the toolbar, and under
  // it the section list and the section's own bar. The toolbar wraps on a
  // narrow screen, so its height is not a number anyone can write down; the
  // parts that pin under it read the real one from --editor-bar.
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    const bar = barRef.current;
    if (!root || !bar) return;
    const measure = () => root.style.setProperty("--editor-bar", `${bar.offsetHeight}px`);
    measure();
    // Measured once is still right until the bar wraps; a browser (or a test
    // environment) with no observer just does not hear about that.
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(bar);
    return () => watch.disconnect();
  }, []);

  // The list is on screen wherever you are now, so it gets pressed from the
  // middle of a long section. Left alone, the next section opens at that same
  // scroll position: halfway down it, or past its end. If the panel's top has
  // gone under the toolbar, bring it back.
  const select = (key: string) => {
    setOpenKey(key);
    const panel = panelRef.current;
    const bar = barRef.current;
    if (panel && bar && panel.getBoundingClientRect().top < bar.getBoundingClientRect().bottom) {
      panel.scrollIntoView({ block: "start" });
    }
  };

  /** The same three things, whether you right-clicked the rail or the bar. */
  const sectionMenu = (e: React.MouseEvent, row: SectionRow) =>
    setMenu(
      menuAt(e, [
        { label: "Copy this section", onSelect: () => copyToClipboard(sectionClip(row)) },
        {
          label: clip?.kind === "section" ? `Paste ${clip.label} here` : "Paste section",
          onSelect: () => clip && patch(row.sectionKey, pastedSection(clip, row)),
          disabled: clip?.kind === "section" ? undefined : "Nothing copied yet",
          // It REPLACES this section — every block in it goes, and the page
          // editor has no undo. Delete-a-block is marked in the same menu; the
          // one action that destroys more than a block should not look safer.
          danger: true,
        },
        {
          label: "Discard draft",
          onSelect: () => void discard(row),
          disabled: row.hasDraft ? undefined : "Nothing saved that is not live",
          danger: true,
        },
        {
          label: row.enabled ? "Hide this section" : "Show this section",
          onSelect: () => patch(row.sectionKey, { enabled: !row.enabled }),
        },
      ]),
    );

  const editor = (
    <div ref={rootRef} className="flex flex-col gap-4">
      {previewCss && <style dangerouslySetInnerHTML={{ __html: previewCss }} />}
      {notBuyable && (
        <div className="flex flex-col gap-1 rounded-2xl border border-primary/45 bg-primary/5 px-5 py-4">
          <span className="font-medium text-fg">Nothing on this page can be bought</span>
          <p className="max-w-2xl text-sm text-muted">
            Every button here goes to a link. Open a section, select a button and set{" "}
            <b className="font-medium text-fg">What it does</b> to <b className="font-medium text-fg">Buy</b>{" "}
            — or drag in a <b className="font-medium text-fg">Buy button</b>, which starts that way. A price
            card with a button label counts too.
          </p>
        </div>
      )}
      <ContextMenu state={menu} onClose={() => setMenu(null)} />
      {/* Pinned, with 8px of the page's own background above and below it
          (.editor-bar, globals.css). The bar used to float 8px down with
          nothing behind that gap, so a preview scrolling past showed through
          it; with the list and the section bar pinned underneath as well, it
          would have shown through the gap between them too. The negative
          margin gives those 16px back to the layout. */}
      <div ref={barRef} data-editor-bar className="editor-bar sticky top-0 z-30 -my-2 py-2">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface/95 px-3 py-2 backdrop-blur max-sm:gap-2">
        <span className="text-xs text-muted" aria-live="polite">
          {saveError
            ? saveError
            : published
              ? published
              : savedAt
                ? `Last saved ${new Date(savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                : `${rows.length} sections`}
          {unpublished > 0 && !saveError && <> · {unpublished} not published</>}
        </span>
        <PresenceNote editors={editors} what={openDef ? `the ${openDef.title} section` : "this section"} />
        <CopyPage
          ownerType={ownerType}
          ownerId={ownerId}
          sources={pageSources}
          hasSections={rows.some((r) => {
            const view = buildSectionView(r);
            return !!view && blocksForSection(view).length > 0;
          })}
        />
        {pageIsBlank && (
          <button
            type="button"
            onClick={fillFromStarter}
            className="rounded-lg border border-border px-3 py-1.5 text-xs hover:border-fg"
            title="Fills every band with the layout and copy we built against the reference page. Nothing is saved until you press Save."
          >
            Start from the template
          </button>
        )}
        <DeviceSwitch device={device} onChange={setDevice} className="ml-auto" />
        {/* The GHL order, which is the one people already know: look, keep,
            ship. Save keeps a draft; only Publish page moves anything live. */}
        <button
          type="button"
          onClick={() => void openPreview()}
          aria-label="Preview the page with drafts"
          title="Preview the page with drafts"
          className="rounded-lg border border-border px-2.5 py-1.5 text-sm transition-colors hover:border-fg max-sm:px-2"
        >
          👁
        </button>
        <button
          type="button"
          onClick={() => void saveAll()}
          disabled={saving || dirtyKeys.length === 0}
          aria-label="Save draft"
          title={
            dirtyKeys.length
              ? `Save ${dirtyKeys.length} change${dirtyKeys.length > 1 ? "s" : ""} as a draft`
              : "Save draft"
          }
          className="rounded-lg border border-border px-2.5 py-1.5 text-sm transition-colors hover:border-fg disabled:opacity-50 max-sm:px-2"
        >
          {saving ? "…" : "💾"}
        </button>
        <button
          type="button"
          onClick={() => void publish()}
          disabled={publishing || saving || unpublished === 0}
          className="rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-primary-fg transition-colors hover:bg-primary-hover disabled:opacity-50 max-sm:px-3"
        >
          {/* "Publish" on a phone, where the full label pushed this button
              onto a third row of a bar that never leaves the screen. */}
          {publishing ? "Publishing…" : <>Publish<span className="max-sm:hidden"> page</span></>}
        </button>
      </div>
      </div>

      {/* The spine: every section at once on the left, the selected one filling
          the rest. The accordion showed one band and hid eleven, so where you
          were in the page was something you had to remember. */}
      {/* overflow-clip, not hidden: `hidden` makes this card the box its
          children pin against, and the card does not scroll, so nothing in it
          would ever stick. Side by side from tablet width, which is where
          there is room for both and where the list can pin. */}
      <div className="grid grid-cols-1 overflow-clip rounded-2xl border border-border bg-surface md:grid-cols-[13.5rem_minmax(0,1fr)]">
        <SectionRail
          rows={rows}
          openKey={openKey}
          onContext={sectionMenu}
          dirty={dirty}
          savedAt={savedAt}
          onSelect={select}
          onToggle={(key, enabled) => patch(key, { enabled })}
        />

        {openRow && openDef ? (
          <SectionPanel
            panelRef={panelRef}
            sections={rows}
            onSelect={select}
            row={openRow}
            money={moneyWithPrices}
            owner={ownerType}
            // An offer's page IS that offer, so a Ways to pay block on it can
            // list its prices without anybody naming the offer again.
            ownerOfferId={ownerType === "offer" ? ownerId : undefined}
            store={store}
            onChange={(next) => patch(openRow.sectionKey, next)}
            device={device}
            clip={clip}
            onContext={sectionMenu}
            preview={preview}
            // Thrown rather than returned, because the builder's button reads
            // "did this finish" and nothing else.
            onSave={async () => {
              const failed = await saveAll();
              if (failed) throw new Error(failed);
            }}
            onPublish={async () => {
              const failed = await publish(openRow.sectionKey);
              if (failed) throw new Error(failed);
            }}
            onPreview={() => openPreview(openRow.cssId || `section-${openRow.sectionKey}`, { alreadySaved: true })}
            lastSavedAt={savedAt}
          />
        ) : (
          <p className="p-6 text-sm text-muted">Pick a section on the left.</p>
        )}
      </div>
    </div>
  );

  // The checkout's blocks read a live order out of context, and in here there
  // is none — so without this a dropped Pay button draws nothing and reads as
  // broken. A sample order, plainly a sample, wrapped around the whole editor
  // so the canvas and the band preview both get it.
  return ownerType === "checkout" ? (
    <CheckoutSlots value={previewCheckoutSlots()}>{editor}</CheckoutSlots>
  ) : (
    editor
  );
}

/**
 * Every section, always on screen.
 *
 * Twelve rows of name, band colour, state and a switch — in the height the
 * accordion spent on two. The number counts from one in the order they appear:
 * the stored numbering describes the framework these sections came from, and
 * on screen "1 + 2, 3 … 9, 9, +, 10, +" reads as a bug.
 */
function SectionRail({
  rows,
  openKey,
  dirty,
  savedAt,
  onSelect,
  onToggle,
  onContext,
}: {
  rows: SectionRow[];
  openKey: string | null;
  dirty: Record<string, boolean>;
  savedAt: number | null;
  onSelect: (key: string) => void;
  onToggle: (key: string, enabled: boolean) => void;
  /** Right-click anywhere on a row, not only on its name. */
  onContext: (e: React.MouseEvent, row: SectionRow) => void;
}) {
  return (
    // Beside the section from tablet width, and pinned under the toolbar there.
    // Its own height, not the card's (self-start), or there is nothing to pin;
    // the line between the two columns is the panel's border for that reason.
    // On a window too short for twelve rows it scrolls inside itself.
    <nav
      className={`flex flex-col border-b border-border md:self-start md:border-b-0 tall:md:sticky ${UNDER_BAR} tall:md:max-h-[calc(100dvh-var(--editor-bar,4.25rem)-0.5rem)] tall:md:overflow-y-auto`}
      aria-label="Sections"
    >
      {rows.map((row, i) => {
        const def = sectionDef(row.sectionKey);
        if (!def) return null;
        const on = openKey === row.sectionKey;
        const isDirty = dirty[row.sectionKey];
        const view = buildSectionView(row);
        const empty = !view || blocksForSection(view).length === 0;

        return (
          <div
            key={row.sectionKey}
            onContextMenu={(e) => onContext(e, row)}
            className={`flex items-center gap-2.5 border-b border-border/60 px-3 py-2.5 text-sm last:border-b-0 ${
              on ? "bg-surface-2 shadow-[inset_2px_0_0_var(--primary)]" : "hover:bg-surface-2"
            }`}
          >
            <button
              type="button"
              onClick={() => onSelect(row.sectionKey)}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
            >
              <span className="w-4 shrink-0 font-mono text-[0.65rem] text-muted">{i + 1}</span>
              {/* Ringed, or a white band reads as an empty checkbox — which is
                  what it looked like next to a name. */}
              <span
                aria-hidden
                title={`Band: ${row.style ?? "paper"}`}
                className="size-3 shrink-0 rounded-full ring-1 ring-inset ring-black/20"
                style={{ background: BAND_STYLES[(row.style as BandStyleKey) ?? "paper"]?.bg }}
              />
              <span
                className={`min-w-0 flex-1 truncate ${
                  on ? "font-medium text-primary" : row.enabled ? "" : "text-muted line-through"
                }`}
              >
                {def.title}
              </span>
              {isDirty ? (
                <span className="size-1.5 shrink-0 rounded-full bg-primary" title="Unsaved" />
              ) : row.hasDraft ? (
                <span
                  className="shrink-0 rounded bg-primary/10 px-1 text-[0.62rem] font-medium text-primary"
                  title="Saved, not published"
                >
                  Draft
                </span>
              ) : empty ? (
                <span className="shrink-0 text-[0.62rem] text-muted" title="Empty — it will not render">
                  Empty
                </span>
              ) : savedAt !== null ? (
                <span className="size-1.5 shrink-0 rounded-full bg-navy/30" title="Saved" />
              ) : null}
            </button>

            {/* Green for shown, grey for hidden — the brand colour is what
                actions are, and this is a state. The knob used to sit exactly
                on the track's right edge and spill out of it. */}
            <button
              type="button"
              role="switch"
              aria-checked={row.enabled}
              aria-label={`Show ${def.title}`}
              title={row.enabled ? "Shown on the page" : "Hidden from the page"}
              onClick={() => onToggle(row.sectionKey, !row.enabled)}
              className={`relative h-[18px] w-8 shrink-0 rounded-full transition-colors ${
                row.enabled ? "bg-[#3f9b6d]" : "bg-border"
              }`}
            >
              <span
                className={`absolute left-0.5 top-0.5 size-3.5 rounded-full bg-white shadow-sm transition-transform ${
                  row.enabled ? "translate-x-3.5" : "translate-x-0"
                }`}
              />
            </button>
          </div>
        );
      })}
    </nav>
  );
}

function SectionPanel({
  panelRef,
  sections,
  onSelect,
  row,
  money,
  onChange,
  device,
  clip,
  onContext,
  preview,
  owner,
  store,
  onSave,
  onPublish,
  onPreview,
  lastSavedAt,
  ownerOfferId,
}: {
  /** The whole panel, so choosing a section can bring its top back into view. */
  panelRef: React.Ref<HTMLDivElement>;
  /** Every section, for the picker the bar carries on a phone. */
  sections: SectionRow[];
  onSelect: (key: string) => void;
  row: SectionRow;
  money: PageMoney;
  onChange: (next: Partial<SectionRow>) => void;
  device: Device;
  clip: Clip | null;
  onContext: (e: React.MouseEvent, row: SectionRow) => void;
  preview?: SitePreview;
  owner: OwnerType;
  ownerOfferId?: string;
  store?: StoreRender;
  /** Writes every changed section as a draft. Handed to the builder so it can finish. */
  onSave: () => Promise<void>;
  /** Saves, then publishes this one section. */
  onPublish: () => Promise<void>;
  /** Opens the preview at this section; the builder has already saved. */
  onPreview: () => Promise<void>;
  lastSavedAt: number | null;
}) {
  const def = sectionDef(row.sectionKey)!;
  const content = useMemo<Draft>(
    () => ({ ...def.defaults, ...(row.content as Draft) }),
    [def.defaults, row.content],
  );

  const setField = (key: string, value: unknown) =>
    onChange({ content: { ...(row.content as Draft), [key]: value } });

  return (
    // Not a form any more: one save at the top collects every dirty section, so
    // there is nothing here to submit.
    <div
      ref={panelRef}
      data-editor-panel
      className="flex min-w-0 scroll-mt-[var(--editor-bar,4.25rem)] flex-col md:border-l md:border-border"
    >
      {/* One bar: what this section is for, and the way in. The old panel spent
          a 420px column on a purpose sentence, a block count, a hint about
          dragging, a note that changes are kept as you type, and one button.
          Pinned under the toolbar, so Edit blocks is still there at the bottom
          of a long section. */}
      <div
        onContextMenu={(e) => onContext(e, row)}
        className={`z-20 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface-2 px-4 py-2.5 tall:sticky ${UNDER_BAR}`}
      >
        {/* On a phone the twelve-row list sits above the section and cannot
            pin: it would be most of the screen. The section's name is the
            picker there instead, so the list is one tap away from anywhere. */}
        <select
          aria-label="Section"
          value={row.sectionKey}
          onChange={(e) => onSelect(e.target.value)}
          // The one part of the bar that gives: it takes what Copy and Edit
          // blocks leave, so the bar stays one row on the narrowest phone.
          className="min-w-[6rem] flex-1 rounded-md border border-border bg-surface px-2 py-1 text-sm font-medium md:hidden"
        >
          {sections.map((s, i) => (
            <option key={s.sectionKey} value={s.sectionKey}>
              {i + 1}. {sectionDef(s.sectionKey)?.title ?? s.sectionKey}
              {s.enabled ? "" : " (hidden)"}
            </option>
          ))}
        </select>
        <b className="text-sm max-md:hidden">{def.title}</b>
        {/* Which step of the framework this band is. It is real information and
            it does not belong on twelve rows — "1 + 2, 3 … 9, 9, +, 10, +"
            reads as a bug in a numbered list. Here it is context. */}
        <span className="font-mono text-[0.6rem] text-muted max-md:hidden" title="Step in the sales-page framework">
          step {def.n}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted max-md:hidden" title={def.purpose}>
          {def.purpose}
        </span>
        {/* Everything that acts on this section, together on the right. */}
        <SectionClip row={row} clip={clip} onChange={onChange} />

        {/* One editor. The typed fields were a form; this is the editor. A
            section that has never been opened here converts its stored fields
            into blocks on the way in, so nothing is retyped — see
            sectionToBlocks. Nothing is written until Save. */}
        <BlockCanvasField
          row={row}
          title={`${def.title}`}
          section={{
            style: row.style ?? null,
            accent: row.accent ?? null,
            variant: row.variant ?? null,
            enabled: row.enabled,
            background: (row.background as never) ?? null,
            cssId: row.cssId ?? null,
            cssClass: row.cssClass ?? null,
            sectionKey: row.sectionKey,
            layout: row.layout ?? null,
            onChange,
          }}
          onChange={(next) => setField("blocks", next)}
          preview={preview}
          money={money}
          owner={owner}
          ownerOfferId={ownerOfferId}
          store={store}
          onSave={onSave}
          onPublish={onPublish}
          onPreview={onPreview}
          lastSavedAt={lastSavedAt}
        />

      </div>

      {/* The whole width for the preview now that the fields column is a bar.
          The hero goes side-by-side at 768px, so anything narrower previewed
          every section as its phone layout. */}
      <div className="bg-bg p-4">
        <div className="flex flex-col gap-2">
          <span className="kicker text-muted">
            Preview — this section only
            {DEVICE_CANVAS[device] ? ` · ${DEVICE_CANVAS[device]}px` : ""}
          </span>
          <div className="overflow-hidden rounded-xl border border-border">
            <div
              className={`${PREVIEW_SCOPE} mx-auto transition-[max-width] duration-200`}
              style={{ maxWidth: DEVICE_CANVAS[device] ?? undefined }}
            >
              {/* `store` too. The band preview is a second render path from the
                  block editor's canvas, and fixing only the canvas left the
                  Catalogue block drawing nothing here — a section that reports
                  "1 block" above an empty box. */}
              <SectionBand row={{ ...row, content }} money={money} preview at={device} store={store} />
            </div>
          </div>
          <p className="text-xs text-muted">
            The component the live page renders, not a mock-up — so it cannot drift from what buyers
            see.
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * The block canvas for one section.
 *
 * A launcher rather than an inline canvas: a palette, a canvas and an inspector
 * do not fit in a 420px column beside the section list, and the builder needs
 * the whole viewport to be a builder rather than another form.
 *
 * It edits in place and writes back through the same setField as every other
 * field, so the one Save at the top of the page still covers it.
 */
function BlockCanvasField({
  row,
  title,
  section,
  onChange,
  preview,
  money,
  owner,
  onSave,
  onPublish,
  onPreview,
  lastSavedAt,
  ownerOfferId,
  store,
}: {
  row: SectionRow;
  title: string;
  section: SectionEdit;
  money: PageMoney;
  onChange: (next: Block[]) => void;
  preview?: SitePreview;
  /** Passed through to the tray: the storefront blocks are one page's only. */
  owner: OwnerType;
  ownerOfferId?: string;
  /**
   * The real catalogue and memberships, for the canvas inside the builder.
   *
   * It arrived here and went no further: declared, never destructured, never
   * handed to BlockEditor — so CanvasStore held undefined and Catalogue,
   * Memberships and Featured drew nothing the moment you pressed Edit blocks.
   * The section preview below this launcher renders the same blocks from the
   * same payload and drew them fine, so a band read "1 block" beside a picture
   * of its content and opened onto an empty canvas.
   */
  store?: StoreRender;
  onSave: () => Promise<void>;
  onPublish: () => Promise<void>;
  onPreview: () => Promise<void>;
  lastSavedAt: number | null;
}) {
  const [open, setOpen] = useState(false);
  // The global designs this store has, so a pointer on the canvas draws what it
  // points at rather than a placeholder. Fetched when the builder opens rather
  // than on mount: a page with twelve sections has twelve of these launchers,
  // and eleven of them are never opened.
  //
  // Deliberately NOT threaded down from the server. The nested editor inside
  // the builder — the one that edits a global's own blocks — must be given no
  // index at all, so a pointer inside a global stays a pointer. Fetching here,
  // at the one launcher a page opens, keeps that distinction where it is
  // readable.
  const [globals, setGlobals] = useState<GlobalIndex>(new Map());
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void fetch("/api/templates")
      .then((r) => (r.ok ? r.json() : { templates: [] }))
      .then((j: { templates?: { id: string; name: string; blocks: Block[] }[] }) => {
        if (!alive) return;
        setGlobals(
          new Map(
            (j.templates ?? [])
              .filter((t) => t.id.startsWith("global:"))
              .map((t) => [t.id.slice("global:".length), { name: t.name, blocks: t.blocks }]),
          ),
        );
      })
      // A canvas that could not read them draws pointers as pointers, which is
      // honest — and not a reason to refuse to open the builder.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open]);
  const view = useMemo(() => buildSectionView(row), [row]);
  // Stored blocks if there are any; otherwise the section's typed content,
  // converted. That conversion is what makes this one editor rather than two.
  const blocks = useMemo(() => (view ? blocksForSection(view) : []), [view]);
  const converted = view ? isUnconverted(view) : false;

  return (
    <>
      {/* The button alone. Its heading, block count and hint all repeated what
          the section bar beside it already says. */}
      <span className="flex items-center gap-2.5">
        <span className="text-xs text-muted max-sm:hidden">
          {blocks.length === 0
            ? "No blocks yet"
            : `${blocks.length} block${blocks.length === 1 ? "" : "s"}`}
          {converted && blocks.length > 0 && " · from what it already had"}
        </span>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-primary-fg transition-colors hover:bg-primary-hover"
        >
          {blocks.length === 0 ? "Start building" : "Edit blocks"}
        </button>
      </span>
      {open && view && (
        <BlockEditor
          blocks={blocks}
          theme={view.theme}
          title={title}
          section={section}
          onChange={onChange}
          onClose={() => setOpen(false)}
          onSave={onSave}
          onPublish={onPublish}
          onPreview={onPreview}
          lastSavedAt={lastSavedAt}
          preview={preview}
          money={money}
          store={store}
          owner={owner}
          ownerOfferId={ownerOfferId}
          globals={globals}
          onSaveGlobal={async (id, next) => {
            const fd = new FormData();
            fd.append("id", id);
            fd.append("blocks", JSON.stringify(next));
            const res = await saveGlobalBlocksAction({}, fd);
            if (res.error) throw new Error(res.error);
            // Keep the canvas showing what was just saved. Without this the
            // nested editor closes onto the copy it was opened with, and the
            // design appears to have reverted.
            setGlobals((prev) => {
              const was = prev.get(id);
              return was ? new Map(prev).set(id, { ...was, blocks: next }) : prev;
            });
          }}
        />
      )}
    </>
  );
}


function SectionClip({
  row,
  clip,
  onChange,
}: {
  row: SectionRow;
  clip: Clip | null;
  onChange: (next: Partial<SectionRow>) => void;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <span className="flex shrink-0 items-center gap-2">
      <button
        type="button"
        onClick={() => {
          copyToClipboard(sectionClip(row));
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2500);
        }}
        className="rounded-md border border-border px-2 py-1 text-[0.66rem] text-muted transition-colors hover:border-fg hover:text-fg"
        title="Copy this section — paste it into any section on any page"
      >
        {copied ? "Copied" : "Copy"}
      </button>
      {clip?.kind === "section" && (
        <button
          type="button"
          onClick={() => onChange(pastedSection(clip, row))}
          className="rounded-md border border-primary/50 px-2 py-1 text-[0.66rem] text-primary transition-colors hover:bg-primary/10"
          title={`Replace this section with the copied ${clip.label}`}
        >
          Paste {clip.sectionKey === row.sectionKey ? "" : clip.label}
        </button>
      )}
    </span>
  );
}
