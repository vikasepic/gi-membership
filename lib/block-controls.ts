import { ALL_ZONES, describeDeadline, evergreenMinutes } from "@/lib/countdown";
import { LIST_ICONS } from "@/lib/list-icons";
import { priceLabel, type OfferPrice } from "@/lib/offer-prices";
import {
  BLOCK_TYPES,
  MAX_COLUMNS,
  CHECKOUT_TYPES,
  STOREFRONT_TYPES,
  clearAt,
  iconlistHasLabels,
  propsFor,
  renderedStyle,
  setAt,
  setColumnCount,
  setPropsAt,
  styleFor,
  type Block,
  type BlockType,
  type ColumnLayout,
  type Device,
} from "@/lib/blocks";

// What the inspector shows for each block.
//
// Data, not JSX — the same decision `SECTIONS` made, and for the same reasons.
// A schema can be tested (every key it edits really exists, no control writes
// somewhere nothing reads), and the panel stays one generic renderer instead of
// eleven hand-written forms that drift apart.
//
// `scope` says where a control writes. Universal look — spacing, colour,
// background — lives in `style` and is shared by every block. Anything only one
// block understands — an aspect ratio, a slide count — lives in `props`.

export type ControlScope = "props" | "style";

type Base = {
  key: string;
  label: string;
  hint?: string;
  scope?: ControlScope;
  when?: (b: Block) => boolean;
  /**
   * Whether this control holds a value per device.
   *
   * Every `style` control does — spacing and type are what a phone changes.
   * Props are layout for some blocks and content for others, and a heading that
   * said something different on mobile would be a page nobody could proofread,
   * so props opt in one at a time.
   */
  responsive?: boolean;
};

export type Control =
  | (Base & { kind: "text"; placeholder?: string })
  | (Base & { kind: "textarea"; rows?: number; mono?: boolean })
  | (Base & { kind: "richtext" })
  | (Base & { kind: "image" })
  | (Base & { kind: "select"; options: [string, string][] })
  /** One of the store's published products, by slug. Empty means the first in the catalogue. */
  | (Base & { kind: "product" })
  /**
   * Several of a list, or none of it.
   *
   * Stores an array of ids. EMPTY MEANS ALL, which is the only default that
   * can be right: a block that stored "all of them" as a list would silently
   * stop showing a price added afterwards, and nobody would connect the new
   * price missing from a page to a checkbox they ticked months earlier.
   */
  | (Base & { kind: "checks"; options: [string, string][]; emptyLabel?: string })
  /**
   * `invert` shows the opposite of what is stored.
   *
   * `hideMobile` is true when a block is hidden, so a switch on it is on when
   * the block is gone. A switch whose "on" means "off" cannot be coloured
   * honestly and cannot be read at a glance — so the label says "Show on
   * mobile" and the value is flipped on the way in and out.
   */
  | (Base & { kind: "toggle"; invert?: boolean })
  /** The nine named spots, or a percentage pair. See PositionPicker. */
  | (Base & { kind: "position" })
  | (Base & { kind: "number"; min: number; max: number; step: number; unit?: string })
  | (Base & { kind: "color" })
  /** A calendar and a clock, not a string somebody types in the right shape. */
  | (Base & { kind: "datetime" })
  /** Every Font Awesome free icon. Stores the chosen PATH, not a name — see
   *  components/admin/icon-picker.tsx for why that matters. */
  | (Base & { kind: "icon" })
  | (Base & { kind: "dim" })
  | (Base & { kind: "list"; item: ListField[]; addLabel: string })
  // Rows only. Both need the block itself — how many columns there are, and how
  // wide each one is — which a key and a value cannot express.
  | (Base & { kind: "columns"; max: number })
  | (Base & { kind: "widths" })
  | { kind: "group"; label: string; when?: (b: Block) => boolean };

export const isGroup = (c: Control): c is { kind: "group"; label: string } => c.kind === "group";

/** A control's scope, with the default applied. */
export function scopeOf(c: Control): ControlScope {
  if (isGroup(c)) return "props";
  return c.scope ?? "props";
}

const group = (label: string, when?: (b: Block) => boolean): Control => ({ kind: "group", label, ...(when ? { when } : {}) });
const style = <T extends Control>(c: T): T => ({ ...c, scope: "style" as const });

// Which half of the container schema a row is showing. Read off desktop props
// deliberately: Container is not per-device, so there is one answer.
const isGrid = (b: Block) => b.props.containerType === "grid";
const notGrid = (b: Block) => !isGrid(b);

// --- shared typography, offered by anything that renders words ---------------
const TYPOGRAPHY: Control[] = [
  group("Typography"),
  // Options are filled in by controlsFor from what is actually installed —
  // offering a family the site does not have produces text in the fallback and
  // no explanation.
  style({
    kind: "select",
    key: "fontFamily",
    label: "Font",
    options: [["", "Page default"]],
    hint: "Add fonts in Site settings → Typography.",
  }),
  style({ kind: "number", key: "size", label: "Size", min: 10, max: 96, step: 1, unit: "px", hint: "Unset inherits the page's scale." }),
  style({ kind: "number", key: "lineHeight", label: "Line height", min: 0.9, max: 2.4, step: 0.05 }),
  style({ kind: "number", key: "letterSpacing", label: "Letter spacing", min: -3, max: 8, step: 0.1, unit: "px" }),
  // "Page default" first, the way fontFamily has one. Without it the unset
  // value (null) matched no option, so a select rendered the FIRST one — a
  // heading whose tablet weight comes from Site settings read "Regular" on the
  // Tablet tab, which is a concrete number nothing draws, and picking it to
  // confirm what the field said wrote a real 400 override.
  style({ kind: "select", key: "weight", label: "Weight", options: [["", "Page default"], ["400", "Regular"], ["500", "Medium"], ["600", "Semibold"], ["700", "Bold"], ["800", "Heavy"]] }),
  style({ kind: "select", key: "transform", label: "Case", options: [["none", "As typed"], ["uppercase", "UPPER"], ["lowercase", "lower"], ["capitalize", "Title"]] }),
  style({ kind: "color", key: "color", label: "Colour", hint: "Unset follows the section's band." }),
];

// Offered on headings and text only, after the shared typography so its order
// does not move for every other block that uses it.
const BALANCE: Control = style({
  kind: "toggle",
  key: "balance",
  label: "Balance lines",
  hint: "Evens out line lengths. Lines may break narrower than the box.",
});
const PARAGRAPH_GAP: Control = style({
  kind: "number",
  key: "paragraphGap",
  label: "Paragraph gap",
  min: 0,
  max: 120,
  step: 1,
  unit: "px",
  hint: "Space between paragraphs. Unset keeps the default.",
});

// Bold text's own colour and weight. Beside the block's Typography on the
// blocks that hold inline bold: text, headings and lists.
const BOLD: Control[] = [
  style({ kind: "color", key: "strongColor", label: "Bold colour", hint: "Unset keeps bold text the colour of the text around it." }),
  style({ kind: "number", key: "strongWeight", label: "Bold weight", min: 100, max: 900, step: 100, hint: "Unset keeps the browser's bold." }),
];

/**
 * Where the block's box sits — one object, listed in two tabs.
 *
 * It used to be two entries on the same `style.blockAlign`: "Align" on the
 * button's own Style tab, guarded on `fullWidth`, and "Block position" under
 * Advanced with no guard at all. Two names for one value read as two settings
 * that might disagree, so they became one object.
 *
 * The `fullWidth` guard came with it and has now gone, because it was built on
 * a belief the hint below disproves. Every block wrapper is a flex item of the
 * column that holds it (`Blocks` in components/page/blocks.tsx), and a flex
 * item with an auto cross-axis margin is not stretched — it shrink-to-fits.
 * So a full-width button set to Centre draws a wrapper the width of its label
 * (the anchor's `width:100%` resolves against that wrapper) sitting in the
 * middle of the row. `blockAlign` visibly moves a full-width button, and with
 * the guard in place there was no field in either tab to see that or clear it:
 * anyone holding that combination had a page the panel could not change.
 *
 * Listed twice rather than moved, for the reason the duplicate was added:
 * nobody looks under Advanced to centre a button. One object means the label
 * and the hint cannot drift apart again.
 */
const BLOCK_POSITION: Control = style({
  kind: "select",
  key: "blockAlign",
  label: "Block position",
  options: [["left", "Left"], ["center", "Centre"], ["right", "Right"]],
  hint: "Where the box sits. Centre and Right shrink it to its contents and move it — including a full-width button.",
});

const RATIOS: [string, string][] = [["16/9", "16:9"], ["4/3", "4:3"], ["1/1", "1:1"], ["3/4", "3:4"], ["21/9", "21:9"]];

/**
 * Every ratio in that list crops. This one does not.
 *
 * A screenshot, a mockup, a chart — anything where the edges are the content —
 * has no correct entry in a list of fixed shapes, and picking the nearest one
 * quietly cuts something off. First in the list because it is the honest
 * default for an image nobody has thought about yet.
 *
 * Only offered for an image. A video needs a box before it loads, so an embed
 * with no ratio would collapse to nothing and then jump.
 */
const IMAGE_RATIOS: [string, string][] = [["auto", "Original — no crop"], ...RATIOS];

export type BlockControls = { content: Control[]; style: Control[] };

/** One field of a list item. `showWhen` reads the BLOCK's props, so a field can follow a sibling setting. */
export type ListField = {
  key: string;
  label: string;
  kind: "text" | "textarea" | "image";
  showWhen?: (props: Record<string, unknown>) => boolean;
};

/** The item fields a list should draw, given the block's own props. */
export function visibleItemFields(
  control: { item: ListField[] },
  props: Record<string, unknown>,
): ListField[] {
  return control.item.filter((f) => !f.showWhen || f.showWhen(props));
}

export const BLOCK_CONTROLS: Record<BlockType, BlockControls> = {
  // A pointer has nothing of its own to style — whatever it points at brings
  // its own typography, spacing and band. The builder shows a panel of its own
  // for one of these: what it is linked to, edit it globally, or unlink.
  global: { content: [], style: [] },
  heading: {
    content: [
      { kind: "textarea", key: "text", label: "Heading", rows: 2 },
      {
        kind: "select",
        key: "tag",
        label: "Tag",
        hint: "Semantics and size. One h1 per page — the rest describe the outline.",
        options: [["h1", "H1"], ["h2", "H2"], ["h3", "H3"], ["h4", "H4"], ["h5", "H5"], ["h6", "H6"]],
      },
    ],
    style: [...TYPOGRAPHY, ...BOLD, BALANCE],
  },

  text: {
    content: [{ kind: "richtext", key: "html", label: "Text" }],
    style: [...TYPOGRAPHY, ...BOLD, PARAGRAPH_GAP, BALANCE],
  },

  image: {
    content: [
      { kind: "image", key: "url", label: "Image" },
      { kind: "text", key: "alt", label: "Alt text", hint: "What the image shows. This is what someone using a screen reader gets instead of the picture." },
      { kind: "text", key: "caption", label: "Caption" },
      { kind: "text", key: "link", label: "Links to", placeholder: "https://…" },
    ],
    style: [
      { kind: "select", key: "ratio", label: "Ratio", options: IMAGE_RATIOS },
      { kind: "number", key: "maxWidth", label: "Max width", min: 10, max: 100, step: 5, unit: "%" },
      style({ kind: "number", key: "radius", label: "Corner", min: 0, max: 60, step: 2, unit: "px" }),
    ],
  },

  video: {
    content: [
      { kind: "select", key: "source", label: "Source", options: [["youtube", "YouTube"], ["vimeo", "Vimeo"], ["file", "File"]] },
      { kind: "text", key: "url", label: "Link", placeholder: "https://youtu.be/…", hint: "Only YouTube, Vimeo and https files are embedded. Anything else shows the poster." },
      { kind: "image", key: "poster", label: "Poster" },
      { kind: "toggle", key: "controls", label: "Controls" },
      { kind: "toggle", key: "autoplay", label: "Autoplay", hint: "Autoplay is always muted — browsers block it otherwise." },
      { kind: "toggle", key: "mute", label: "Muted" },
      { kind: "toggle", key: "loop", label: "Loop" },
    ],
    style: [
      { kind: "select", key: "ratio", label: "Ratio", options: RATIOS },
      style({ kind: "number", key: "radius", label: "Corner", min: 0, max: 60, step: 2, unit: "px" }),
    ],
  },

  button: {
    content: [
      { kind: "text", key: "text", label: "Label" },
      {
        kind: "select",
        key: "action",
        label: "What it does",
        hint: "Buy uses this page's own checkout — a link on the sales page, one click after checkout. The label stays yours.",
        options: [["buy", "Buy"], ["link", "Go to a link"]],
      },
      { kind: "text", key: "link", label: "Links to", placeholder: "https://…", when: (b) => b.props.action !== "buy" },
      {
        kind: "select",
        key: "variant",
        label: "Style",
        hint: "An outline button is the one for a reader who is not ready yet — it must not compete with the buy.",
        options: [["solid", "Solid"], ["outline", "Outline"]],
      },
      { kind: "toggle", key: "fullWidth", label: "Full width", responsive: true },
      {
        kind: "toggle",
        key: "ownLook",
        label: "Use this block's look",
        hint: "Draws the page's buy button with this block's colour, corner, padding, type and width. Off keeps the store's own button.",
        when: (b) => b.props.action === "buy",
      },
      { kind: "color", key: "hoverColor", label: "Hover colour", hint: "The button's colour under a pointer. Unset keeps its colour.", when: (b) => b.props.action === "buy" && b.props.ownLook === true },
      { kind: "toggle", key: "hoverLift", label: "Lift on hover", hint: "Rises 1px over a soft shadow.", when: (b) => b.props.action === "buy" && b.props.ownLook === true },
    ],
    style: [
      group("Layout"),
      // The same object the Advanced tab lists — see BLOCK_POSITION.
      BLOCK_POSITION,
      group("Colour"),
      style({ kind: "color", key: "background.color", label: "Background", hint: "Unset uses the band's accent. The label recolours itself to stay readable." }),
      style({ kind: "color", key: "color", label: "Label" }),
      group("Shape"),
      style({ kind: "number", key: "radius", label: "Corner", min: 0, max: 999, step: 4, unit: "px" }),
      group("Typography"),
      style({ kind: "number", key: "size", label: "Size", min: 10, max: 40, step: 1, unit: "px" }),
      // "Page default" for the same reason as the shared list above.
      style({ kind: "select", key: "weight", label: "Weight", options: [["", "Page default"], ["400", "Regular"], ["600", "Semibold"], ["700", "Bold"]] }),
    ],
  },

  iconlist: {
    content: [
      {
        kind: "list",
        key: "items",
        label: "Lines",
        // A per-line picture, so one line can carry its own mark. Empty on a
        // line means the list's own marker, which is what almost every line
        // wants.
        item: [
          { key: "text", label: "Line", kind: "text" },
          { key: "image", label: "Its own mark", kind: "image" },
          { key: "label", label: "Label", kind: "text" },
        ],
        addLabel: "Add a line",
      },
      { kind: "select", key: "layout", label: "Layout", options: [["stacked", "Stacked"], ["inline", "Inline"]] },
    ],
    style: [
      group("Mark"),
      {
        kind: "select",
        key: "marker",
        label: "Mark",
        hint: "Drawn in the page, so it costs no request and cannot fail to load.",
        options: [
          ...LIST_ICONS.map((i) => [i.id, i.label] as [string, string]),
          ["fa", "A Font Awesome icon"],
          ["image", "A picture of my own"],
          ["none", "None"],
        ],
      },
      {
        kind: "icon",
        key: "markerIcon",
        label: "The icon",
        hint: "Searched and drawn from the free set. Only this admin ever loads it — the page draws the icon you picked.",
        when: (b) => b.props.marker === "fa",
      },
      {
        kind: "image",
        key: "markerImage",
        label: "The picture",
        hint: "SVG or PNG. Used on every line that has none of its own.",
        when: (b) => b.props.marker === "image",
      },
      { kind: "color", key: "iconColor", label: "Mark colour", hint: "Unset follows the band accent. A picture keeps its own colours.", when: (b) => b.props.marker !== "none" },
      { kind: "number", key: "iconSize", label: "Mark size", min: 8, max: 64, step: 1, unit: "px", responsive: true, when: (b) => b.props.marker !== "none" },
      { kind: "number", key: "iconGap", label: "Mark to text", min: 0, max: 48, step: 1, unit: "px", responsive: true, when: (b) => b.props.marker !== "none" },
      group("Lines"),
      { kind: "number", key: "gap", label: "Between lines", min: 0, max: 48, step: 1, unit: "px", responsive: true },
      { kind: "toggle", key: "divider", label: "Line between items", hint: "A hairline over every item but the first. The gap is split around it." },
      { kind: "color", key: "dividerColor", label: "Line colour", hint: "Unset uses the band's hairline.", when: (b) => b.props.divider === true },
      // A line with a label is drawn in two columns: the label, then the mark
      // and the words. Shown once any line has one.
      group("Labels"),
      { kind: "number", key: "labelWidth", label: "Label column", min: 0, max: 90, step: 1, unit: "%", responsive: true, hint: "The label's share of the line. 0 sets the label over the text.", when: iconlistHasLabels },
      { kind: "number", key: "labelGap", label: "Label to text", min: 0, max: 96, step: 1, unit: "px", responsive: true, when: iconlistHasLabels },
      { kind: "select", key: "labelFont", label: "Label font", options: [["", "Page default"]], when: iconlistHasLabels },
      { kind: "number", key: "labelSize", label: "Label size", min: 8, max: 64, step: 1, unit: "px", when: iconlistHasLabels },
      { kind: "number", key: "labelLineHeight", label: "Label line height", min: 0.9, max: 2.4, step: 0.05, when: iconlistHasLabels },
      { kind: "select", key: "labelWeight", label: "Label weight", options: [["", "Inherit"], ...["400", "500", "600", "700", "800"].map((w) => [w, w] as [string, string])], when: iconlistHasLabels },
      { kind: "color", key: "labelColor", label: "Label colour", when: iconlistHasLabels },
      ...TYPOGRAPHY,
      ...BOLD,
    ],
  },

  countdown: {
    content: [
      {
        kind: "select",
        key: "kind",
        label: "Counts to",
        options: [["date", "A date and time"], ["evergreen", "A length, per visitor"]],
      },
      { kind: "datetime", key: "due", label: "Deadline", when: (b) => b.props.kind !== "evergreen" },
      {
        kind: "select",
        key: "zone",
        label: "Timezone",
        // The date above is a wall clock, not a moment, until this is applied.
        // Elementor stores the editor's own zone and prints it as a caption,
        // which is how one deadline comes to mean different instants.
        hint: "The date is read in this zone, so every visitor counts to the same second.",
        // A length has no timezone. Two days is two days wherever you are, and
        // offering a zone beside it says otherwise.
        when: (b) => b.props.kind !== "evergreen",
        options: [
          ["", "UTC"],
          ...ALL_ZONES.filter((z) => z !== "UTC").map(
            (z) => [z, z.replace(/_/g, " ")] as [string, string],
          ),
        ],
      },
      // Evergreen. Days as well as hours and minutes — Elementor stops at
      // hours, which makes a three-day window a 72 in a box marked Hours.
      { kind: "number", key: "evDays", label: "Days", min: 0, max: 90, step: 1, when: (b) => b.props.kind === "evergreen" },
      { kind: "number", key: "evHours", label: "Hours", min: 0, max: 23, step: 1, when: (b) => b.props.kind === "evergreen" },
      { kind: "number", key: "evMinutes", label: "Minutes", min: 0, max: 59, step: 1, when: (b) => b.props.kind === "evergreen" },
      {
        kind: "number",
        key: "evRestartDays",
        label: "Comes round again after",
        min: 0,
        max: 365,
        step: 1,
        unit: "days",
        hint: "0 never. Above zero, somebody who returns later than that gets a new window — a monthly opening rather than a reset on every visit.",
        when: (b) => b.props.kind === "evergreen",
      },
      group("Which units"),
      { kind: "toggle", key: "showDays", label: "Days" },
      { kind: "toggle", key: "showHours", label: "Hours" },
      { kind: "toggle", key: "showMinutes", label: "Minutes" },
      { kind: "toggle", key: "showSeconds", label: "Seconds" },
      group("Labels"),
      { kind: "toggle", key: "showLabel", label: "Show labels" },
      { kind: "toggle", key: "customLabels", label: "Write my own", when: (b) => b.props.showLabel !== false },
      ...(["Days", "Hours", "Minutes", "Seconds"] as const).flatMap((u) => [
        { kind: "text" as const, key: `label${u}`, label: `${u} — more than one`, when: (b: Block) => b.props.showLabel !== false && b.props.customLabels === true },
        { kind: "text" as const, key: `label${u.slice(0, -1)}`, label: `${u} — exactly one`, when: (b: Block) => b.props.showLabel !== false && b.props.customLabels === true },
      ]),
      group("Reading"),
      { kind: "toggle", key: "leadingZero", label: "Leading zero", hint: "07 rather than 7." },
      { kind: "text", key: "separator", label: "Between the boxes", hint: "Left empty there is none. A colon reads as a clock." },
      group("When it reaches zero"),
      {
        kind: "select",
        key: "onExpire",
        label: "Then",
        options: [["keep", "Keep showing zero"], ["hide", "Hide the block"], ["message", "Show a message"], ["redirect", "Send them to a page"]],
      },
      { kind: "textarea", key: "expiredMessage", label: "Message", rows: 2, when: (b) => b.props.onExpire === "message" },
      { kind: "text", key: "redirectTo", label: "Page", hint: "Start with / or https://", when: (b) => b.props.onExpire === "redirect" },
    ],
    style: [
      group("Boxes"),
      { kind: "select", key: "layout", label: "Layout", options: [["start", "Together"], ["stretch", "Spread out"]], responsive: true },
      { kind: "number", key: "boxGap", label: "Space between", min: 0, max: 80, step: 1, unit: "px", responsive: true },
      { kind: "number", key: "boxPadding", label: "Padding", min: 0, max: 80, step: 1, unit: "px", responsive: true },
      { kind: "color", key: "boxBackground", label: "Background", hint: "Unset follows the band." },
      { kind: "number", key: "boxRadius", label: "Corner", min: 0, max: 60, step: 1, unit: "px" },
      { kind: "number", key: "boxBorderWidth", label: "Border", min: 0, max: 12, step: 1, unit: "px" },
      { kind: "color", key: "boxBorderColor", label: "Border colour", when: (b) => Number(b.props.boxBorderWidth ?? 0) > 0 },
      { kind: "number", key: "boxMinWidth", label: "Least wide", min: 0, max: 240, step: 1, unit: "px", responsive: true, hint: "0 lets each box fit its digits. A number keeps them equal as the numbers change." },
      { kind: "number", key: "boxShadowY", label: "Shadow drop", min: -40, max: 40, step: 1, unit: "px" },
      { kind: "number", key: "boxShadowBlur", label: "Shadow blur", min: 0, max: 80, step: 1, unit: "px" },
      { kind: "color", key: "boxShadowColor", label: "Shadow colour", when: (b) => Number(b.props.boxShadowBlur ?? 0) > 0 || Number(b.props.boxShadowY ?? 0) !== 0 },
      group("Digits"),
      { kind: "select", key: "digitFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "digitSize", label: "Size", min: 10, max: 120, step: 1, unit: "px", responsive: true },
      { kind: "select", key: "digitWeight", label: "Weight", options: [["", "Inherit"], ...["400", "500", "600", "700", "800"].map((w) => [w, w] as [string, string])] },
      { kind: "color", key: "digitColor", label: "Colour" },
      { kind: "number", key: "digitLineHeight", label: "Line height", min: 0.8, max: 2, step: 0.05 },
      { kind: "number", key: "digitLetterSpacing", label: "Letter spacing", min: -3, max: 8, step: 0.1, unit: "px" },
      group("Labels", (b) => b.props.showLabel !== false),
      { kind: "number", key: "labelSize", label: "Size", min: 8, max: 40, step: 1, unit: "px", responsive: true, when: (b) => b.props.showLabel !== false },
      { kind: "select", key: "labelWeight", label: "Weight", options: [["", "Inherit"], ...["400", "500", "600", "700"].map((w) => [w, w] as [string, string])], when: (b) => b.props.showLabel !== false },
      { kind: "color", key: "labelColor", label: "Colour", when: (b) => b.props.showLabel !== false },
      { kind: "select", key: "labelFont", label: "Font", options: [["", "Page default"]], when: (b) => b.props.showLabel !== false },
      { kind: "select", key: "labelCase", label: "Case", options: [["", "As typed"], ["uppercase", "UPPERCASE"], ["lowercase", "lowercase"], ["capitalize", "Capitalized"]], when: (b) => b.props.showLabel !== false },
      { kind: "number", key: "labelLetterSpacing", label: "Letter spacing", min: -2, max: 10, step: 0.1, unit: "px", when: (b) => b.props.showLabel !== false },
    ],
  },

  prices: {
    content: [
      {
        kind: "select",
        key: "offerId",
        label: "Sells",
        hint: "Blank means whatever this page is already selling. Name one to put any offer's prices on any page.",
        options: [["", "This page's own"]],
      },
      {
        kind: "checks",
        key: "priceIds",
        label: "Which prices",
        options: [],
        emptyLabel: "All of them",
        hint: "Tick the ways to pay this page offers. None ticked shows every live price — including any added later, which a ticked list would silently leave out.",
      },
      { kind: "text", key: "heading", label: "Heading", hint: "Optional — a line above the choices." },
      { kind: "textarea", key: "note", label: "Note", rows: 2, hint: "Under the button. Blank draws nothing." },
      { kind: "text", key: "acceptLabel", label: "Button" },
      { kind: "toggle", key: "showTerms", label: "Show the terms under each price" },
      { kind: "toggle", key: "showCompareAt", label: "Show the was-price" },
      { kind: "toggle", key: "showSaving", label: "Show what the longer term saves" },
      {
        kind: "toggle",
        key: "showDueToday",
        label: "Show what is due today",
        hint: "Under the button. Worth saying on a checkout; on a sales page it is a figure with no question behind it.",
      },
    ],
    style: [
      group("Layout"),
      BLOCK_POSITION,
      group("Each option"),
      { kind: "color", key: "optionBg", label: "Background", hint: "Unset follows the band." },
      { kind: "color", key: "optionBorder", label: "Border", hint: "Unset follows the band." },
      { kind: "number", key: "optionRadius", label: "Corner", min: 0, max: 40, step: 1, unit: "px" },
      { kind: "color", key: "selectedColor", label: "When chosen", hint: "The border and the price on the picked one." },
      { kind: "color", key: "selectedBg", label: "Chosen background", hint: "Unset tints the colour above." },
      { kind: "color", key: "selectedTextColor", label: "Chosen text", hint: "The terms and label on the picked one. Unset keeps them as they are." },
      { kind: "color", key: "labelColor", label: "Price", hint: "Unset follows the band." },
      { kind: "number", key: "priceSize", label: "Price size", min: 10, max: 48, step: 1, unit: "px" },
      { kind: "color", key: "termsColor", label: "Terms", hint: "Unset follows the band." },
      { kind: "number", key: "termsSize", label: "Terms size", min: 8, max: 32, step: 1, unit: "px" },
      group("Words"),
      {
        kind: "select",
        key: "align",
        label: "Align",
        hint: "The heading, note and decline link. The option rows stay left — a radio lives on the left, and centring the words beside it opens a gap between the control and what it controls.",
        options: [["left", "Left"], ["center", "Centre"], ["right", "Right"]],
      },
      { kind: "color", key: "headingColor", label: "Heading", hint: "Unset follows the band." },
      { kind: "number", key: "headingSize", label: "Heading size", min: 10, max: 48, step: 1, unit: "px" },
      { kind: "color", key: "noteColor", label: "Note", hint: "Unset follows the band." },
      { kind: "number", key: "noteSize", label: "Note size", min: 8, max: 32, step: 1, unit: "px" },
      // The decline link. It only DRAWS on a page that has somewhere to decline
      // to — the upsell — so on a product's sales page these two do nothing,
      // which is why the hint says where to look for the result.
      {
        kind: "color",
        key: "declineColor",
        label: "“No thanks” link",
        hint: "Only drawn on the upsell, where declining goes somewhere. The offer page editor previews it so you can style it here.",
      },
      { kind: "number", key: "declineSize", label: "“No thanks” size", min: 8, max: 32, step: 1, unit: "px" },

      // Its own, not the terms'. They are different sentences in different
      // places — the terms describe an option, this says what pressing the
      // button does — and sharing a colour meant restyling one restyled both.
      {
        kind: "color",
        key: "dueTodayColor",
        label: "“Due today” line",
        hint: "The line under the button. Hide it entirely with “Show what is due today” under Content.",
      },
      { kind: "number", key: "dueTodaySize", label: "“Due today” size", min: 8, max: 32, step: 1, unit: "px" },

      group("Saving badge"),
      { kind: "color", key: "badgeBg", label: "Background" },
      { kind: "color", key: "badgeColor", label: "Text" },
      group("Button"),
      { kind: "color", key: "buttonBg", label: "Background", hint: "Unset uses the band's accent." },
      { kind: "color", key: "buttonColor", label: "Label", hint: "Unset picks whatever reads on it." },
      { kind: "number", key: "buttonRadius", label: "Corner", min: 0, max: 999, step: 4, unit: "px" },
      { kind: "number", key: "buttonSize", label: "Label size", min: 10, max: 32, step: 1, unit: "px" },
      ...TYPOGRAPHY,
    ],
  },

  stickybar: {
    content: [
      { kind: "text", key: "text", label: "Line", hint: "Left of the button. Blank shows the price instead." },
      { kind: "text", key: "buttonLabel", label: "Button" },
      {
        kind: "text",
        key: "scrollTo",
        label: "Scrolls to",
        hint: "Blank aims at the first Ways to pay block, and then at the first buy button — which is the call to action on nearly every page. To send it somewhere else, put a CSS id on that block or section (Advanced tab) and type it here.",
      },
      { kind: "toggle", key: "showPrice", label: "Show the price beside the button" },
      {
        kind: "select",
        key: "position",
        label: "Sits at the",
        options: [["bottom", "Bottom"], ["top", "Top"]],
      },
    ],
    style: [
      group("Bar"),
      { kind: "color", key: "background", label: "Background", hint: "Unset follows the band." },
      { kind: "color", key: "textColor", label: "Text", hint: "Unset follows the band." },
      group("Button"),
      { kind: "color", key: "buttonBg", label: "Background", hint: "Unset uses the band's accent." },
      { kind: "color", key: "buttonColor", label: "Label" },
      { kind: "number", key: "buttonRadius", label: "Corner", min: 0, max: 999, step: 4, unit: "px" },
      ...TYPOGRAPHY,
    ],
  },

  catalog: {
    content: [
      { kind: "text", key: "title", label: "Heading", hint: "Left empty there is no heading — the products start straight away." },
      { kind: "number", key: "columns", label: "In a row", min: 1, max: 4, step: 1, responsive: true },
      { kind: "number", key: "limit", label: "How many", min: 0, max: 24, step: 1, hint: "0 shows everything published." },
      { kind: "toggle", key: "showPrice", label: "Show the price" },
    ],
    style: [],
  },

  memberships: {
    content: [
      { kind: "text", key: "title", label: "Heading", hint: "Left empty there is no heading." },
      {
        kind: "select",
        key: "layout",
        label: "Layout",
        options: [["cards", "Full cards"], ["tiles", "Row of tiles"]],
        hint: "Full cards tell each one as a product, one under another. Tiles put them side by side, three to a row.",
      },
      {
        kind: "select",
        key: "billing",
        label: "Show",
        options: [["all", "Everything"], ["recurring", "Monthly plans only"], ["one_time", "One-time tools only"]],
        hint: "Which offers appear, and in what order, is each offer's Home order.",
      },
      {
        kind: "toggle",
        key: "showOwned",
        label: "Show ones they have",
        hint: "On, a member sees their subscription marked Active with a link into it. Off, it is hidden from them — never re-offered either way.",
      },
    ],
    style: [],
  },

  steps: {
    content: [
      { kind: "text", key: "title", label: "Heading", hint: "The steps themselves are in Settings › Home steps. Each offer and product picks its step on its own page." },
      { kind: "text", key: "note", label: "Line beside it" },
      {
        kind: "text",
        key: "otherTitle",
        label: "Heading over the rest",
        hint: "Anything with no step, or a step since removed, shows under this. Empty hides the heading, never the products.",
      },
    ],
    style: [],
  },

  staircase: {
    content: [
      {
        kind: "number",
        key: "max",
        label: "Pictures per step",
        min: 1,
        max: 6,
        step: 1,
        hint: "More than this shows as \"+2 more\", linking down to the step.",
      },
    ],
    style: [],
  },

  featured: {
    content: [
      { kind: "product", key: "product", label: "Which product", hint: "Left at the first in the catalogue, it follows the catalogue's order." },
      { kind: "text", key: "tag", label: "Tag on the card", placeholder: "Featured" },
      { kind: "text", key: "line", label: "Line under the name", hint: "Empty uses the product's own tagline." },
      { kind: "text", key: "title", label: "Heading" },
      { kind: "text", key: "note", label: "Line under it" },
    ],
    style: [],
  },

  // ---------------------------------------------------------------------------
  // The checkout five
  // ---------------------------------------------------------------------------

  buyerdetails: {
    content: [
      { kind: "text", key: "title", label: "Heading", hint: "Left empty the fields start straight away." },
      { kind: "text", key: "namePlaceholder", label: "Name field" },
      { kind: "text", key: "emailPlaceholder", label: "Email field" },
      { kind: "text", key: "countryPlaceholder", label: "Country field" },
      {
        kind: "text",
        key: "note",
        label: "Line under them",
        hint: "Worth keeping. A typo in the email is the most expensive mistake available on this page — the receipt and the access link both follow it.",
      },
    ],
    style: [
      { kind: "number", key: "titleSize", label: "Heading size", min: 10, max: 32, step: 1, responsive: true },
      { kind: "color", key: "titleColor", label: "Heading" },
      { kind: "color", key: "inputBg", label: "Fields" },
      { kind: "color", key: "inputBorder", label: "Field border" },
      { kind: "color", key: "inputColor", label: "Typed text" },
      { kind: "number", key: "radius", label: "Corners", min: 0, max: 30, step: 1 },
      { kind: "number", key: "noteSize", label: "Note size", min: 9, max: 20, step: 1, responsive: true },
      { kind: "color", key: "noteColor", label: "Note" },
    ],
  },

  orderbump: {
    content: [
      { kind: "text", key: "title", label: "Heading", hint: "Above the offer. Left empty there is no heading — the offer stands alone." },
    ],
    style: [
      { kind: "number", key: "titleSize", label: "Heading size", min: 10, max: 32, step: 1, responsive: true },
      { kind: "color", key: "titleColor", label: "Heading" },
    ],
  },

  ordersummary: {
    content: [
      { kind: "text", key: "title", label: "Heading", hint: "Left empty there is no heading." },
      { kind: "toggle", key: "showThumb", label: "Show the cover" },
      { kind: "toggle", key: "showLines", label: "List what is in the order", hint: "Off shows only the total. The bump and any upsell are lines here." },
      { kind: "toggle", key: "showTax", label: "Show tax as its own line", hint: "Only ever drawn where tax is actually charged." },
    ],
    style: [
      { kind: "number", key: "titleSize", label: "Heading size", min: 11, max: 40, step: 1, responsive: true },
      { kind: "number", key: "textSize", label: "Line size", min: 10, max: 24, step: 1, responsive: true },
      { kind: "color", key: "labelColor", label: "What it is" },
      { kind: "color", key: "valueColor", label: "What it costs" },
      { kind: "color", key: "ruleColor", label: "Rules" },
    ],
  },

  coupon: {
    content: [
      { kind: "text", key: "label", label: "Label", hint: "Left empty the field stands on its own." },
      { kind: "text", key: "placeholder", label: "Placeholder" },
      { kind: "text", key: "buttonLabel", label: "Button" },
    ],
    style: [
      { kind: "color", key: "labelColor", label: "Label" },
      { kind: "color", key: "inputBg", label: "Field" },
      { kind: "color", key: "inputBorder", label: "Field border" },
      { kind: "color", key: "inputColor", label: "Typed text" },
      { kind: "color", key: "buttonBg", label: "Button" },
      { kind: "color", key: "buttonColor", label: "Button text" },
      { kind: "number", key: "radius", label: "Corners", min: 0, max: 999, step: 1 },
    ],
  },

  cardfields: {
    content: [
      { kind: "text", key: "heading", label: "Heading", hint: "Left empty the fields start straight away." },
    ],
    style: [
      { kind: "number", key: "headingSize", label: "Heading size", min: 11, max: 40, step: 1, responsive: true },
      { kind: "color", key: "headingColor", label: "Heading" },
      {
        kind: "select",
        key: "theme",
        label: "Field style",
        hint: "Stripe draws these fields in a frame of its own, so this is the only thing that reaches inside them.",
        options: [
          ["stripe", "Stripe's own"],
          ["flat", "Flat"],
          ["night", "Dark"],
        ],
      },
      { kind: "color", key: "accent", label: "Focus" },
      { kind: "number", key: "radius", label: "Corners", min: 0, max: 30, step: 1 },
      { kind: "number", key: "fontSize", label: "Text size", min: 12, max: 22, step: 1 },
    ],
  },

  duetoday: {
    content: [
      { kind: "text", key: "label", label: "Label" },
      {
        kind: "toggle",
        key: "showTerms",
        label: "Say what happens next",
        hint: "The renewal date and amount, on anything recurring. Off is safe only on a one-off — a subscription that never states its terms is how a first charge becomes a dispute.",
      },
    ],
    style: [
      { kind: "number", key: "labelSize", label: "Label size", min: 10, max: 30, step: 1, responsive: true },
      { kind: "number", key: "amountSize", label: "Amount size", min: 14, max: 56, step: 1, responsive: true },
      { kind: "color", key: "labelColor", label: "Label" },
      { kind: "color", key: "amountColor", label: "Amount" },
      { kind: "number", key: "termsSize", label: "Terms size", min: 9, max: 20, step: 1, responsive: true },
      { kind: "color", key: "termsColor", label: "Terms" },
    ],
  },

  paybutton: {
    content: [
      { kind: "text", key: "label", label: "Words on it" },
      {
        kind: "text",
        key: "trialLabel",
        label: "Words when it is a trial",
        hint: "Used instead wherever the order starts a free trial — \"Pay now\" on a button that charges nothing today is a surprise nobody wants.",
      },
      { kind: "text", key: "note", label: "Line under it", hint: "Left empty there is nothing under the button." },
      { kind: "toggle", key: "fullWidth", label: "Full width" },
    ],
    style: [
      { kind: "color", key: "bg", label: "Button" },
      { kind: "color", key: "color", label: "Button text" },
      { kind: "number", key: "size", label: "Text size", min: 12, max: 30, step: 1, responsive: true },
      { kind: "number", key: "radius", label: "Corners", min: 0, max: 999, step: 1 },
      { kind: "number", key: "noteSize", label: "Note size", min: 9, max: 20, step: 1, responsive: true },
      { kind: "color", key: "noteColor", label: "Note" },
    ],
  },

  slides: {
    content: [
      {
        kind: "list",
        key: "items",
        label: "Slides",
        hint: "Only quotes you have permission to publish. Never invented names or results.",
        item: [
          // The result above the quote. A testimonial usually earns its place
          // through this line rather than the sentence, and without a slot of
          // its own it had to be folded into the quote, where it lands inside
          // the quotation marks and reads as something the person said.
          { key: "result", label: "Result line", kind: "text" },
          { key: "quote", label: "Quote", kind: "textarea" },
          { key: "name", label: "Name", kind: "text" },
          { key: "role", label: "Role", kind: "text" },
          // Portrait lays it behind the quote; the panelled styles show it as
          // a small circle beside the name, and only with Avatars on. Kept on
          // the slide either way, so switching styles hides the picture rather
          // than throwing it away.
          { key: "image", label: "Photograph", kind: "image" },
        ],
        addLabel: "Add a slide",
      },
      { kind: "number", key: "perView", label: "Shown at once", min: 1, max: 6, step: 1, responsive: true, hint: "Set it lower on a phone — six portraits side by side is six slivers." },
      // These two had been props since the block was written and had no
      // controls and no renderer. The strip could always be scrolled and had
      // no way of saying so, which is how three slides that happen to fit look
      // like three cards and the fourth stays a secret.
      { kind: "toggle", key: "arrows", label: "Arrows" },
      // The arrow had one shape and no way to say otherwise: a filled circle
      // in the accent. "Solid" is that circle and stays the default, so no
      // slider already saved moves; the reference design is "Bare".
      {
        kind: "select",
        key: "arrowStyle",
        label: "Arrow shape",
        options: [["solid", "Filled circle"], ["bare", "Chevron only"], ["outline", "Outlined circle"]],
        when: (b) => b.props.arrows !== false,
      },
      {
        kind: "color",
        key: "arrowColor",
        label: "Arrow colour",
        hint: "Unset follows the band's accent, which is what it has always used.",
        when: (b) => b.props.arrows !== false,
      },
      {
        kind: "number",
        key: "arrowSize",
        label: "Arrow size",
        min: 16,
        max: 96,
        step: 2,
        unit: "px",
        hint: "Unset is 36, the size it has always been.",
        when: (b) => b.props.arrows !== false,
      },
      // Per direction, because a left arrow and a right arrow are two pictures
      // and nothing here can flip one into the other. A side with none set
      // keeps whatever the shape above says.
      {
        kind: "image",
        key: "arrowPrevImage",
        label: "Back arrow picture",
        hint: "Replaces the drawn chevron on that side only.",
        when: (b) => b.props.arrows !== false,
      },
      {
        kind: "image",
        key: "arrowNextImage",
        label: "Forward arrow picture",
        hint: "Replaces the drawn chevron on that side only.",
        when: (b) => b.props.arrows !== false,
      },
      {
        kind: "select",
        key: "arrowPlacement",
        label: "Arrow position",
        options: [["overlay", "Over the rail"], ["below", "Under it, beside the dots"]],
        hint: "Over the rail is where they have always been, and suits a strip of cards. Under it reads better for one quote at a time.",
        when: (b) => b.props.arrows !== false,
      },
      { kind: "toggle", key: "dots", label: "Dots" },
      {
        kind: "toggle",
        key: "initials",
        label: "Initials when there is no photograph",
        hint: "Draws the speaker's initials in a circle instead. Off leaves a slide with no picture as the plain line it has always been.",
      },
      {
        kind: "select",
        key: "quoteMarks",
        label: "Quote marks",
        options: [["curly", "Curly \u201c \u201d"], ["straight", 'Straight " "'], ["none", "None"]],
        hint: "The marks around each quote. Match the approved copy: a design written with straight quotes should show straight ones.",
      },
      { kind: "toggle", key: "quoteItalic", label: "Italic quote", hint: "Slants the quote. The name and role stay upright." },
      {
        kind: "toggle",
        key: "avatars",
        label: "Avatars",
        hint: "Shows each slide's photograph as a small circle beside the name. Portrait lays it behind the quote instead, so this does nothing there.",
      },
      // The speaker's name is a heading and their role is a subheading, and
      // neither could be touched — three skins drew the pair, each with its
      // own hardcoded size and weight. Declared the way the cards block
      // declares its own spacing: unset is whatever the skin already drew.
      group("The name and the role"),
      { kind: "number", key: "nameSize", label: "Name size", min: 8, max: 72, step: 1, unit: "px", hint: "Unset keeps the size it has." },
      { kind: "select", key: "nameWeight", label: "Name weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "color", key: "nameColor", label: "Name colour", hint: "Unset follows the skin." },
      { kind: "number", key: "roleSize", label: "Role size", min: 8, max: 72, step: 1, unit: "px", hint: "Unset keeps the size it has." },
      { kind: "select", key: "roleWeight", label: "Role weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "color", key: "roleColor", label: "Role colour", hint: "Unset follows the skin, which mutes it." },
      {
        kind: "select",
        key: "skin",
        label: "Style",
        options: [
          ["card", "Card"],
          ["plain", "Plain"],
          ["bordered", "Bordered"],
          ["portrait", "Portrait — quote over the photograph"],
        ],
        hint: "Portrait lays the quote over each slide's photograph. Slides without one fall back to a plain panel.",
      },
    ],
    style: [
      group("Card"),
      style({ kind: "color", key: "background.color", label: "Background" }),
      style({ kind: "number", key: "radius", label: "Corner", min: 0, max: 40, step: 2, unit: "px" }),
      ...TYPOGRAPHY,
    ],
  },

  spacer: {
    content: [{ kind: "number", key: "height", label: "Height", min: 4, max: 240, step: 4, unit: "px" }],
    style: [],
  },

  divider: {
    content: [
      { kind: "number", key: "thickness", label: "Thickness", min: 1, max: 12, step: 1, unit: "px" },
      { kind: "number", key: "width", label: "Width", min: 10, max: 100, step: 5, unit: "%" },
    ],
    style: [style({ kind: "color", key: "color", label: "Colour", hint: "Unset uses the band's hairline." })],
  },

  html: {
    content: [
      {
        kind: "textarea",
        key: "code",
        label: "HTML",
        rows: 10,
        mono: true,
        hint: "Layout markup only. Scripts, frames and forms are removed on save — this page also carries the payment form.",
      },
    ],
    style: [],
  },

  stats: {
    content: [
      {
        kind: "list",
        key: "items",
        label: "Figures",
        hint: "Only figures you can stand behind, and could evidence if asked.",
        item: [
          { key: "value", label: "Figure", kind: "text" },
          { key: "label", label: "Label", kind: "text" },
          { key: "detail", label: "Detail", kind: "textarea" },
        ],
        addLabel: "Add a figure",
      },
      { kind: "select", key: "layout", label: "Layout", options: [["strip", "Strip"], ["boxed", "Boxed"], ["card", "Stacked card"]], hint: "Boxed puts each figure in its own outlined box." },
      { kind: "toggle", key: "countUp", label: "Count up on scroll", hint: "Each figure counts from zero when it comes into view. The words around the number stay. Still for visitors who ask for less motion." },
      // Per device, the same way cards are: four across on a laptop is two by
      // two on a phone. "As many as there are" is what every strip drew before
      // this existed, so an old block keeps its shape.
      {
        kind: "select",
        key: "columns",
        label: "In a row",
        hint: "How many sit side by side. Set it again on tablet and phone if four should become two.",
        options: [["0", "As many as there are"], ["1", "1"], ["2", "2"], ["3", "3"], ["4", "4"], ["5", "5"], ["6", "6"]],
        responsive: true,
        when: (b) => b.props.layout !== "card",
      },
    ],
    style: [...TYPOGRAPHY],
  },

  timeline: {
    content: [
      {
        kind: "list",
        key: "items",
        label: "Entries",
        hint: "One per session, in the order they happen.",
        item: [
          { key: "label", label: "Word above the number", kind: "text" },
          { key: "number", label: "Number", kind: "text" },
          { key: "date", label: "Date", kind: "text" },
          { key: "title", label: "Title", kind: "text" },
          { key: "text", label: "Text", kind: "textarea" },
        ],
        addLabel: "Add an entry",
      },
      group("Line and dots"),
      { kind: "color", key: "lineColor", label: "Line colour" },
      { kind: "number", key: "lineWidth", label: "Line thickness", min: 0, max: 8, step: 1, unit: "px", responsive: true },
      { kind: "number", key: "rail", label: "Line from the left", min: 20, max: 300, step: 1, unit: "px", responsive: true, hint: "Where the line runs. The dots sit on it." },
      { kind: "color", key: "dotColor", label: "Dot colour" },
      { kind: "color", key: "lastDotColor", label: "Last dot colour", hint: "Unset keeps the last dot the colour of the rest." },
      { kind: "number", key: "dotSize", label: "Dot size", min: 0, max: 40, step: 1, unit: "px", responsive: true },
      { kind: "number", key: "dotTop", label: "Dot from the top", min: 0, max: 80, step: 1, unit: "px", responsive: true, hint: "Of each entry. Move it to sit beside the date." },
      group("Spacing"),
      { kind: "number", key: "numberWidth", label: "Number column", min: 30, max: 200, step: 1, unit: "px", responsive: true, hint: "The width the word and number are centred in." },
      { kind: "number", key: "numberTop", label: "Number from the top", min: 0, max: 80, step: 1, unit: "px", responsive: true },
      { kind: "number", key: "gap", label: "Line to text", min: 0, max: 200, step: 1, unit: "px", responsive: true },
      { kind: "number", key: "itemGap", label: "Between entries", min: 0, max: 200, step: 1, unit: "px", responsive: true },
      group("Word above the number"),
      { kind: "select", key: "eyebrowFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "eyebrowSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true },
      { kind: "select", key: "eyebrowWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "color", key: "eyebrowColor", label: "Colour" },
      group("Number"),
      { kind: "select", key: "numberFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "numberSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true },
      { kind: "select", key: "numberWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "toggle", key: "numberItalic", label: "Italic" },
      { kind: "color", key: "numberColor", label: "Colour" },
      group("Date"),
      { kind: "select", key: "dateFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "dateSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true },
      { kind: "select", key: "dateWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "toggle", key: "dateItalic", label: "Italic" },
      { kind: "color", key: "dateColor", label: "Colour" },
      group("Title"),
      { kind: "select", key: "titleFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "titleSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true },
      { kind: "select", key: "titleWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "toggle", key: "titleItalic", label: "Italic" },
      { kind: "color", key: "titleColor", label: "Colour" },
      group("Rule under the title"),
      { kind: "number", key: "ruleWidth", label: "Width", min: 0, max: 400, step: 1, unit: "px", responsive: true, hint: "0 removes it." },
      { kind: "number", key: "ruleThickness", label: "Thickness", min: 1, max: 8, step: 1, unit: "px", responsive: true },
      { kind: "color", key: "ruleColor", label: "Colour" },
      group("Text"),
      { kind: "select", key: "textFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "textSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true },
      { kind: "select", key: "textWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "toggle", key: "textItalic", label: "Italic" },
      { kind: "color", key: "textColor", label: "Colour" },
      { kind: "number", key: "textLineHeight", label: "Text line height", min: 1, max: 2.4, step: 0.05 },
    ],
    style: [],
  },

  pricing: {
    content: [
      {
        kind: "list",
        key: "items",
        label: "Lines",
        hint: "For a comparison, what they would otherwise pay. For a value stack, what each part is worth.",
        item: [
          { key: "label", label: "Line", kind: "text" },
          { key: "amount", label: "Amount", kind: "text" },
          { key: "note", label: "Note", kind: "text" },
        ],
        addLabel: "Add a line",
      },
      { kind: "toggle", key: "highlightLast", label: "Highlight the last line", hint: "For a comparison, where yours goes last." },
      { kind: "text", key: "totalLabel", label: "Total row" },
      { kind: "text", key: "totalAmount", label: "Total amount" },
      group("Header row"),
      { kind: "text", key: "headLabel", label: "Left", hint: "e.g. “What you get”. Blank draws no header." },
      { kind: "text", key: "headAmount", label: "Right", hint: "e.g. “Value”." },
      { kind: "select", key: "headFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "headSize", label: "Size", min: 8, max: 72, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has." },
      { kind: "color", key: "headColor", label: "Left colour", hint: "Unset follows the band." },
      { kind: "color", key: "headAmountColor", label: "Right colour", hint: "Unset matches the left." },
      group("Rows"),
      { kind: "number", key: "rowPadY", label: "Row padding, top and bottom", min: 0, max: 80, step: 1, unit: "px", responsive: true, hint: "Unset keeps the 12px it has." },
      { kind: "number", key: "rowPadX", label: "Row padding, sides", min: 0, max: 80, step: 1, unit: "px", responsive: true, hint: "Unset keeps the 16px it has." },
      { kind: "number", key: "ruleWidth", label: "Rule between rows", min: 0, max: 8, step: 1, unit: "px", responsive: true, hint: "Unset draws the band's hairline." },
      { kind: "color", key: "ruleColor", label: "Rule colour", hint: "Unset follows the band." },
      group("Line text"),
      { kind: "select", key: "labelFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "labelSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has." },
      { kind: "select", key: "labelWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "color", key: "labelColor", label: "Colour", hint: "Unset follows the band." },
      group("Amounts"),
      { kind: "select", key: "amountFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "amountSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has." },
      { kind: "select", key: "amountWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "color", key: "amountColor", label: "Colour", hint: "Unset follows the band." },
      group("Total row"),
      { kind: "select", key: "totalFont", label: "Font", options: [["", "Page default"]] },
      { kind: "number", key: "totalLabelSize", label: "Label size", min: 8, max: 72, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has." },
      { kind: "number", key: "totalAmountSize", label: "Amount size", min: 8, max: 96, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has." },
      { kind: "select", key: "totalWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "color", key: "totalColor", label: "Colour", hint: "Unset follows the band." },
      { kind: "number", key: "totalRuleWidth", label: "Rule above", min: 0, max: 8, step: 1, unit: "px", responsive: true, hint: "Unset keeps the 2px it has." },
    ],
    style: [...TYPOGRAPHY],
  },

  faq: {
    content: [
      {
        kind: "list",
        key: "items",
        label: "Questions",
        hint: "The objections worth answering before the price lands.",
        item: [
          { key: "q", label: "Question", kind: "text" },
          { key: "a", label: "Answer", kind: "textarea" },
        ],
        addLabel: "Add a question",
      },
      {
        kind: "select",
        key: "layout",
        label: "Layout",
        hint: "Closed until asked, or all open in two columns.",
        options: [["accordion", "Open and close"], ["open", "All open, two columns"]],
      },
    ],
    style: [...TYPOGRAPHY],
  },

  cards: {
    content: [
      {
        kind: "list",
        key: "items",
        label: "Cards",
        item: [
          { key: "title", label: "Title", kind: "text" },
          { key: "body", label: "Body", kind: "textarea" },
          { key: "amount", label: "Amount", kind: "text" },
          // Each follows the Media setting below: a field that draws nothing
          // on the card is clutter on the panel.
          { key: "icon", label: "Icon (SVG or image URL)", kind: "textarea", showWhen: (p) => (p.media ?? "icon") === "icon" },
          { key: "image", label: "Image", kind: "image", showWhen: (p) => p.media === "image" && !p.sharedImage },
        ],
        addLabel: "Add a card",
      },
      // Both fields keep their VALUE on every card whichever of them is shown —
      // a switch that emptied the one it turns off would make trying the other
      // look like a way to lose what you typed. Only the row hides, in
      // `forBlock`, so a card set to Image is not offering a dead SVG box.
      {
        kind: "select",
        key: "media",
        label: "Media",
        hint: "Which of the two fields on each card is shown in the tile.",
        options: [["icon", "Icon"], ["image", "Image"], ["none", "None"]],
      },
      {
        kind: "image",
        key: "sharedImage",
        label: "One image on every card",
        hint: "Set, it replaces each card's own picture. Clear it to pick per card again.",
        when: (b) => b.props.media === "image",
      },
      // Shown only on the skin that renders them. Every one of these fields was
      // visible on all five skins with a hint explaining when it applied, which
      // is a note asking the reader to do the filtering the panel should do —
      // and on four of the five they stored text nothing ever drew.
      // The heading above the group. Two fields for one idea, and that is not
      // tidiness: `title` is the only one the one-card skin has ever drawn and
      // `caption` the only one the grids draw, so reading either in the other
      // place would print a forgotten string onto a live page. One label, one
      // visible at a time.
      {
        kind: "text",
        key: "title",
        label: "Heading",
        hint: "The small heading above the rows.",
        when: isOneCard,
      },
      {
        kind: "text",
        key: "caption",
        label: "Heading",
        hint: "The line above the cards.",
        when: (b) => !isOneCard(b),
      },
      {
        kind: "textarea",
        key: "subheading",
        label: "Text under the heading",
        rows: 2,
        hint: "A sentence between the heading and the cards. Blank draws nothing.",
      },
      {
        kind: "textarea",
        key: "note",
        label: "Closing note",
        rows: 3,
        hint: "A panel under the rows, in the same card.",
        when: isOneCard,
      },
      // Per device: three across is a grid on a laptop and three slivers on a
      // phone, and the container query underneath only knows how wide the band
      // is, not which screen is reading it.
      // Hidden on the one-card skin, which stacks its rows inside a single box
      // by design and has never read this. It was a slider that moved and
      // changed nothing.
      // A segmented picker rather than a number spinner. "Across: 4" in a
      // stepper is a value you have to already know exists to go looking for —
      // the four choices are the whole control, so show all four. `coerce`
      // turns the option value back into the number the renderer stores.
      {
        kind: "select",
        key: "columns",
        label: "In a row",
        hint: "How many sit side by side. Set it again on tablet and phone if four should become two.",
        // Up to six, the ceiling a row of columns already has. Five and six
        // are for a strip of marks rather than for cards with words in them —
        // capped at four, a row of six logos wrapped 4 + 2.
        options: [["1", "1"], ["2", "2"], ["3", "3"], ["4", "4"], ["5", "5"], ["6", "6"]],
        responsive: true,
        when: (b) => !isOneCard(b),
      },
      {
        kind: "toggle",
        key: "carousel",
        label: "Scrolling shelf",
        hint: "Side by side in a strip you can swipe, instead of a grid that wraps. Across becomes how many are visible at once.",
      },
      // Only on a shelf: a grid has nothing to scroll, so an arrow on one
      // would point at nothing.
      {
        kind: "toggle",
        key: "arrows",
        label: "Arrows",
        hint: "A shelf that scrolls has no other way of saying so on a desktop, where the scrollbar is hidden.",
        when: (b) => b.props.carousel === true,
      },
      {
        kind: "select",
        key: "arrowStyle",
        label: "Arrow shape",
        options: [["solid", "Filled circle"], ["bare", "Chevron only"], ["outline", "Outlined circle"]],
        when: (b) => b.props.carousel === true && b.props.arrows === true,
      },
      {
        kind: "select",
        key: "arrowPlacement",
        label: "Arrow position",
        options: [["overlay", "Over the shelf"], ["below", "Under it"]],
        when: (b) => b.props.carousel === true && b.props.arrows === true,
      },
      {
        kind: "toggle",
        key: "numbered",
        label: "Numbered",
        hint: "Only when they are a real sequence — numbering a set of alternatives claims an order that is not there.",
      },
      {
        kind: "select",
        key: "skin",
        label: "Skin",
        hint: "Boxed for a set of things, plain for a sequence — a page where every section is boxed reads as one section repeated.",
        options: [["boxed", "Boxed"], ["tinted", "Tinted"], ["bordered", "Outlined"], ["plain", "Plain"], ["list", "One card, compact rows"]],
      },
      { kind: "select", key: "numberStyle", label: "Number", options: [["eyebrow", "Small, above"], ["inline", "Before the title"], ["circle", "Circle"]] },
      {
        kind: "toggle",
        key: "divider",
        label: "Rule between cards",
        hint: "A hairline instead of a box, for a list read top to bottom. With more than one across it draws across the rows too.",
      },

      group("Spacing"),
      // Both empty by default, and empty is not zero. Each skin pads its cards
      // differently on purpose and Plain pads not at all, so there is no one
      // figure that could stand here without repainting every card ever saved.
      // Four sides, not one figure. A card is a box like any other and its top
      // rarely wants what its sides want; the chain ties them back together for
      // anyone who only wanted one number. A stored number still means all four.
      { kind: "dim", key: "cardPadding", label: "Card padding", hint: "Unset follows the skin. The chain ties all four together." },
      { kind: "number", key: "cardGap", label: "Gap between cards", min: 0, max: 96, step: 2, unit: "px", hint: "Unset follows the skin." },
      { kind: "number", key: "cardRadius", label: "Card corner", min: 0, max: 64, step: 1, unit: "px", hint: "Unset follows the skin." },
      // The one gap inside a card, as opposed to the gap between cards above.
      // Labelled by the two things it separates rather than by the box it is
      // in, because "Text gap" in a panel that already has three gaps says
      // nothing about which one it moves.
      { kind: "number", key: "cardTextGap", label: "Title to text", min: 0, max: 48, step: 1, unit: "px", hint: "Unset follows the skin.", responsive: true },

      group("Heading above the cards"),
      // The face is filled in from the site's own fonts — see FONT_KEYS.
      { kind: "select", key: "headingFont", label: "Heading font", options: [["", "Page default"]] },
      { kind: "number", key: "headingSize", label: "Heading size", min: 8, max: 72, step: 1, unit: "px", hint: "Unset keeps the size it has." },
      { kind: "select", key: "headingWeight", label: "Heading weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "color", key: "headingColor", label: "Heading colour", hint: "Unset follows the band." },
      { kind: "select", key: "subheadingFont", label: "Text font", options: [["", "Page default"]] },
      { kind: "number", key: "subheadingSize", label: "Text size", min: 8, max: 48, step: 1, unit: "px", hint: "Unset keeps the size it has." },
      { kind: "select", key: "subheadingWeight", label: "Text weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "color", key: "subheadingColor", label: "Text colour", hint: "Unset follows the band." },

      group("Colour"),
      // Three lines, three controls, each named after what is on screen.
      // "Title" alone meant a card's title to this file and the line above the
      // cards to everybody reading the panel, which is the sort of label that
      // makes a working control look broken.
      { kind: "color", key: "cardTitleColor", label: "Card title", hint: "The bold line on each card. Unset follows the band." },
      { kind: "color", key: "cardBodyColor", label: "Card text", hint: "The copy under it, and the closing note. Unset follows the band." },
      // Colour was all either line had. On the ruled case-study design the
      // card's title IS a person's name and its body is what they do, and
      // there was no way to make the name bigger than the sentence under it.
      { kind: "number", key: "cardTitleSize", label: "Card title size", min: 8, max: 72, step: 1, unit: "px", hint: "Unset keeps the size the skin gives it." },
      { kind: "select", key: "cardTitleWeight", label: "Card title weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },
      { kind: "number", key: "cardBodySize", label: "Card text size", min: 8, max: 48, step: 1, unit: "px", hint: "Unset keeps the size the skin gives it." },
      { kind: "select", key: "cardBodyWeight", label: "Card text weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])] },

      group("Icon tile", (b) => b.props.media !== "none"),
      { kind: "select", key: "iconShape", label: "Shape", options: [["square", "Square"], ["rounded", "Rounded"], ["circle", "Circle"]], when: (b) => b.props.media !== "none" },
      { kind: "select", key: "iconPlace", label: "Position", options: [["above", "Above"], ["beside", "Beside"]], when: (b) => b.props.media !== "none" },
      { kind: "number", key: "iconBox", label: "Tile size", min: 16, max: 160, step: 2, unit: "px", when: (b) => b.props.media !== "none" },
      { kind: "number", key: "iconSize", label: "Icon size", min: 8, max: 160, step: 2, unit: "px", when: (b) => b.props.media !== "none" },
      { kind: "color", key: "iconBg", label: "Tile colour", hint: "Unset follows the section's accent.", when: (b) => b.props.media !== "none" },
      // Only reaches a pasted SVG that draws itself in currentColor, and an
      // image never. Said here rather than discovered by trying it on a PNG.
      { kind: "color", key: "iconColor", label: "Icon colour", hint: "Only an SVG using currentColor takes this.", when: (b) => b.props.media === "icon" },
    ],
    style: [...TYPOGRAPHY],
  },

  pricecard: {
    content: [
      { kind: "text", key: "eyebrow", label: "Eyebrow", hint: "e.g. “After trial”." },
      { kind: "text", key: "price", label: "Price", hint: "Leave empty to show the offer's real price. A typed price is a claim; the offer's price is a fact." },
      { kind: "text", key: "period", label: "Per", hint: "e.g. “/per month”." },
      { kind: "text", key: "altPrice", label: "Second price", hint: "Leave empty to show this placement's real second price, if it has one. A typed figure outlives the price it was copied from." },
      { kind: "text", key: "altPeriod", label: "Second per" },
      { kind: "text", key: "badge", label: "Badge", hint: "e.g. “40% off”. Only if it is true." },
      { kind: "text", key: "ctaLabel", label: "Button" },
      { kind: "textarea", key: "note", label: "Small print", rows: 2, hint: "{trial} becomes the offer's real trial length — “{trial} free, cancel any time”." },
      { kind: "text", key: "secureNote", label: "Security line" },
      group("Card"),
      {
        kind: "select",
        key: "skin",
        label: "Layout",
        options: [["classic", "Classic"], ["panel", "Two-tone panel"]],
        hint: "The panel adds a title, a struck regular price, a label over the price, and a darker footer for the button.",
      },
      { kind: "text", key: "title", label: "Title", hint: "The line at the top, e.g. “Join Digital Product Business System”.", when: (b) => b.props.skin === "panel" },
      { kind: "text", key: "compareLabel", label: "Regular price label", hint: "e.g. “Regular Price”. Blank hides the struck price.", when: (b) => b.props.skin === "panel" },
      { kind: "text", key: "comparePrice", label: "Regular price", hint: "Leave empty to show the offer's own compare-at price. Struck through.", when: (b) => b.props.skin === "panel" },
      { kind: "text", key: "priceLabel", label: "Price label", hint: "e.g. “Early Access Price”.", when: (b) => b.props.skin === "panel" },
      { kind: "text", key: "altPrefix", label: "Before the second price", hint: "e.g. “Or”. The second price is the offer's payment plan when it has one.", when: (b) => b.props.skin === "panel" },
      { kind: "toggle", key: "altItalic", label: "Second price in italics", when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "cardColor", label: "Card colour", hint: "Unset follows the band.", when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "cardRadius", label: "Corner", min: 0, max: 64, step: 1, unit: "px", responsive: true, hint: "Unset keeps 20px.", when: (b) => b.props.skin === "panel" },
      { kind: "dim", key: "cardPadding", label: "Card padding", hint: "Unset keeps what it has.", when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "footerColor", label: "Footer colour", hint: "Behind the button and small print. Unset draws no footer.", when: (b) => b.props.skin === "panel" },
      { kind: "dim", key: "footerPadding", label: "Footer padding", when: (b) => b.props.skin === "panel" },
      group("Badge", (b) => b.props.skin === "panel"),
      { kind: "select", key: "badgePlace", label: "Place", options: [["inline", "Under the price"], ["top", "On the top edge"]], when: (b) => b.props.skin === "panel" },
      { kind: "toggle", key: "badgeUpper", label: "UPPERCASE", when: (b) => b.props.skin === "panel" },
      { kind: "select", key: "badgeFont", label: "Font", options: [["", "Page default"]], when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "badgeSize", label: "Size", min: 8, max: 40, step: 1, unit: "px", responsive: true, when: (b) => b.props.skin === "panel" },
      { kind: "select", key: "badgeWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])], when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "badgeBg", label: "Fill", hint: "Unset uses the band accent.", when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "badgeColor", label: "Text colour", when: (b) => b.props.skin === "panel" },
      group("Title", (b) => b.props.skin === "panel"),
      { kind: "select", key: "titleFont", label: "Font", options: [["", "Page default"]], when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "titleSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has.", when: (b) => b.props.skin === "panel" },
      { kind: "select", key: "titleWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])], when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "titleColor", label: "Colour", hint: "Unset follows the band.", when: (b) => b.props.skin === "panel" },
      group("Labels over the prices", (b) => b.props.skin === "panel"),
      { kind: "select", key: "labelFont", label: "Font", options: [["", "Page default"]], when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "labelSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has.", when: (b) => b.props.skin === "panel" },
      { kind: "select", key: "labelWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])], when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "labelColor", label: "Colour", hint: "Unset follows the band.", when: (b) => b.props.skin === "panel" },
      group("Regular price, struck", (b) => b.props.skin === "panel"),
      { kind: "select", key: "compareFont", label: "Font", options: [["", "Page default"]], when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "compareSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has.", when: (b) => b.props.skin === "panel" },
      { kind: "select", key: "compareWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])], when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "compareColor", label: "Colour", hint: "Unset follows the band.", when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "compareLabelSize", label: "Regular price label size", min: 8, max: 72, step: 1, unit: "px", responsive: true, hint: "Unset matches the labels.", when: (b) => b.props.skin === "panel" },
      group("Price", (b) => b.props.skin === "panel"),
      { kind: "select", key: "priceFont", label: "Font", options: [["", "Page default"]], when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "priceSize", label: "Size", min: 8, max: 160, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has.", when: (b) => b.props.skin === "panel" },
      { kind: "select", key: "priceWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])], when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "priceColor", label: "Colour", hint: "Unset follows the band.", when: (b) => b.props.skin === "panel" },
      group("Terms under the price", (b) => b.props.skin === "panel"),
      { kind: "select", key: "termsFont", label: "Font", options: [["", "Page default"]], when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "termsSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has.", when: (b) => b.props.skin === "panel" },
      { kind: "select", key: "termsWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])], when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "termsColor", label: "Colour", hint: "Unset follows the band.", when: (b) => b.props.skin === "panel" },
      group("Small print", (b) => b.props.skin === "panel"),
      { kind: "select", key: "noteFont", label: "Font", options: [["", "Page default"]], when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "noteSize", label: "Size", min: 8, max: 120, step: 1, unit: "px", responsive: true, hint: "Unset keeps the size it has.", when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "noteColor", label: "Colour", hint: "Unset follows the band.", when: (b) => b.props.skin === "panel" },
      group("Button", (b) => b.props.skin === "panel"),
      { kind: "color", key: "buttonColor", label: "Fill", hint: "Unset uses the band accent.", when: (b) => b.props.skin === "panel" },
      { kind: "color", key: "buttonInk", label: "Text colour", when: (b) => b.props.skin === "panel" },
      { kind: "select", key: "buttonFont", label: "Font", options: [["", "Page default"]], when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "buttonSize", label: "Size", min: 8, max: 40, step: 1, unit: "px", responsive: true, when: (b) => b.props.skin === "panel" },
      { kind: "select", key: "buttonWeight", label: "Weight", options: [["", "Inherit"], ...["300", "400", "500", "600", "700", "800", "900"].map((w) => [w, w] as [string, string])], when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "buttonRadius", label: "Corner", min: 0, max: 64, step: 1, unit: "px", responsive: true, when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "buttonPadX", label: "Padding, sides", min: 0, max: 80, step: 1, unit: "px", responsive: true, when: (b) => b.props.skin === "panel" },
      { kind: "number", key: "buttonPadY", label: "Padding, top and bottom", min: 0, max: 60, step: 1, unit: "px", responsive: true, when: (b) => b.props.skin === "panel" },
    ],
    style: [...TYPOGRAPHY],
  },

  row: {
    content: [
      // Structural, so not per device: the columns are where content lives, and
      // a phone that had fewer of them would have nowhere to put it. What
      // changes per device is how wide they are and what order they come in.
      { kind: "columns", key: "columnCount", label: "Columns", max: MAX_COLUMNS },
      // Hidden on a grid: the track list is the widths there, and two controls
      // claiming to set one thing is a container drawn one way and edited
      // another — the same reason `structure` was folded into `widths`.
      { kind: "widths", key: "widths", label: "Column widths", when: notGrid, responsive: true, hint: "% of the row" },
      {
        kind: "select",
        key: "stack",
        label: "Stack into one",
        options: [
          ["mobile", "On mobile"],
          ["tablet", "On tablet and mobile"],
          ["none", "Never — keep them side by side"],
        ],
        // Names neither "Column widths" nor the track list: whichever of the two
        // this container is showing, an explicit width for that device wins.
        hint: "A width set for that device overrides this",
      },

      group("Layout"),
      // Structural for the same reason the column count is: the two halves of
      // this schema below are different settings, and a container that was a
      // grid on a laptop and a flex line on a phone would show the panel one
      // set and render the other. What varies per device is the tracks.
      {
        kind: "select",
        key: "containerType",
        label: "Container",
        options: [["flex", "Flex"], ["grid", "Grid"]],
        hint: "Grid places the same columns on a track list instead of a flowing line.",
      },
      // Reversed is still the painting order and not the markup order, so the
      // words on the page stay in the order they are read out and the drop
      // targets stay where they were dropped.
      {
        kind: "select",
        key: "direction",
        label: "Direction",
        when: notGrid,
        responsive: true,
        options: [
          ["row", "Row"],
          ["column", "Column"],
          ["row-reverse", "Row reversed"],
          ["column-reverse", "Column reversed"],
        ],
        hint: "Reversed changes the order they are painted in, not the order they are written in.",
      },
      {
        kind: "select",
        key: "justify",
        label: "Justify content",
        responsive: true,
        options: [
          ["flex-start", "Start"],
          ["center", "Centre"],
          ["flex-end", "End"],
          ["space-between", "Space between"],
          ["space-around", "Space around"],
          ["space-evenly", "Space evenly"],
        ],
        // Not "the direction above": Direction is hidden on a grid, and a hint
        // pointing at a control that is not on screen reads as a missing field.
        hint: "Where the columns sit along the container. It only has room to do anything once they leave some.",
      },
      // The same property Align used to be, renamed rather than joined by a
      // second control: two keys writing align-items is a row drawn one way and
      // edited as another. Start/End rather than Top/Bottom because in a column
      // direction align-items runs across the page, not down it.
      {
        kind: "select",
        key: "verticalAlign",
        label: "Align items",
        responsive: true,
        options: [["stretch", "Stretch"], ["flex-start", "Start"], ["center", "Centre"], ["flex-end", "End"]],
      },
      { kind: "number", key: "gap", label: "Gap", min: 0, max: 80, step: 4, unit: "px", responsive: true },
      {
        kind: "select",
        key: "wrap",
        label: "Wrap",
        when: notGrid,
        responsive: true,
        options: [["wrap", "Wrap"], ["nowrap", "No wrap"]],
        hint: "No wrap keeps every column on one line, however narrow that makes them.",
      },
      {
        kind: "select",
        key: "alignContent",
        label: "Align content",
        responsive: true,
        // Hidden with wrapping off because that is the only time it does
        // anything: align-content places the LINES, and there is one line.
        when: (b) => isGrid(b) || b.props.wrap !== "nowrap",
        options: [
          ["", "Default"],
          ["flex-start", "Start"],
          ["center", "Centre"],
          ["flex-end", "End"],
          ["space-between", "Space between"],
          ["space-around", "Space around"],
          ["space-evenly", "Space evenly"],
        ],
        // "Lines", not "wrapped lines": on a grid there is no Wrap control at
        // all, and the lines are the grid's own rows.
        hint: "Where the lines of columns sit, once there is more than one.",
      },

      // Only shown on a grid, because none of it has any effect on a flex line
      // — a control that silently does nothing is worse than no control.
      group("Grid", isGrid),
      {
        kind: "text",
        key: "gridColumns",
        // Not "Columns": the column count above is already called that, and one
        // panel with two "Columns" is a container edited by guesswork.
        label: "Column tracks",
        when: isGrid,
        responsive: true,
        placeholder: "3",
        hint: "A count for equal columns, or a track list: 200px 1fr 400px. Anything else falls back to equal ones.",
      },
      {
        kind: "text",
        key: "gridRows",
        label: "Row tracks",
        when: isGrid,
        responsive: true,
        placeholder: "auto",
        hint: "Same again, down the page. Empty lets the rows size themselves.",
      },
      { kind: "number", key: "columnGap", label: "Column gap", min: 0, max: 80, step: 4, unit: "px", when: isGrid, responsive: true, hint: "Unset uses the Gap above." },
      { kind: "number", key: "rowGap", label: "Row gap", min: 0, max: 80, step: 4, unit: "px", when: isGrid, responsive: true, hint: "Unset uses the Gap above." },
      {
        kind: "select",
        key: "autoFlow",
        label: "Auto flow",
        when: isGrid,
        responsive: true,
        options: [["row", "Row"], ["column", "Column"]],
        hint: "Which way anything past the named tracks is filled in.",
      },
      // The other axis of Align items above, which is align-items on a grid as
      // well — so it is not repeated here, or one property would have two
      // controls and the container would be drawn one way and edited another.
      {
        kind: "select",
        key: "justifyItems",
        label: "Justify items",
        when: isGrid,
        responsive: true,
        options: [["", "Default"], ["start", "Start"], ["center", "Centre"], ["end", "End"], ["stretch", "Stretch"]],
        hint: "Where the contents sit inside each cell, across the page.",
      },

      group("Size"),
      {
        kind: "number",
        key: "minHeight",
        label: "Min height",
        min: 0,
        max: 1200,
        step: 10,
        responsive: true,
        hint: "Unset is as tall as what is in it.",
      },
      {
        kind: "select",
        key: "minHeightUnit",
        label: "Unit",
        responsive: true,
        options: [["px", "px"], ["vh", "vh"]],
        hint: "vh is per-cent of the screen's height, so a full-screen band is 100.",
      },
      {
        kind: "select",
        key: "contentWidth",
        label: "Content width",
        responsive: true,
        options: [["full", "Full"], ["boxed", "Boxed"]],
        hint: "Boxed holds the columns to a measure and centres them.",
      },
      // The same pair the section's Width panel offers, one level down: a
      // measure you can actually set, and a unit for it. Boxed meant 1040 and
      // only 1040 before this, which on a full-width band left no way to
      // narrow the content at all.
      {
        kind: "number",
        key: "contentMaxWidth",
        label: "Measure",
        responsive: true,
        min: 1,
        max: 2400,
        step: 20,
        when: (b) => String(b.props.contentWidth ?? "full") === "boxed",
        hint: "Blank is the page's own measure.",
      },
      {
        kind: "select",
        key: "contentMaxWidthUnit",
        label: "Unit",
        responsive: true,
        options: [["px", "px"], ["%", "%"]],
        when: (b) => String(b.props.contentWidth ?? "full") === "boxed",
      },
      {
        kind: "select",
        key: "overflow",
        label: "Overflow",
        responsive: true,
        options: [["visible", "Default"], ["hidden", "Hidden"], ["auto", "Auto"]],
        hint: "Hidden clips anything sticking out — needed before a corner can round a column.",
      },
    ],
    style: [],
  },
};

// --- Advanced, identical for every block ------------------------------------

/**
 * The one-card skin renders its items as compact rows inside a single box.
 *
 * It reads a title and a closing note that the other four skins ignore, and it
 * ignores the column count that the other four read. Naming the question once
 * keeps the two halves of that from drifting apart. A declaration rather than a
 * const so it can be used above where it is written, beside the controls it
 * describes.
 */
function isOneCard(b: Block): boolean {
  return (typeof b.props.skin === "string" ? b.props.skin : "boxed") === "list";
}

const bgIs = (t: string) => (b: Block) => b.style.background.type === t;
const colIs = <K extends keyof ColumnLayout>(key: K, v: ColumnLayout[K]) => (b: Block) =>
  b.style[key] === v;

/**
 * What a column can be given.
 *
 * The same background machinery every block already has, plus the two things a
 * column is for: room around its contents, and a corner. Deliberately not the
 * whole Advanced tab — a column has no typography of its own, and offering it
 * would suggest otherwise.
 */
export const COLUMN_CONTROLS: Control[] = [
  group("Background"),
  style({
    kind: "select",
    key: "background.type",
    label: "Type",
    hint: "Classic is a colour, an image, or both. Gradient is two colours.",
    options: [["none", "None"], ["classic", "Classic"], ["gradient", "Gradient"]],
  }),
  style({ kind: "color", key: "background.color", label: "Colour", when: bgIs("classic") }),
  style({ kind: "image", key: "background.image", label: "Image", when: bgIs("classic") }),
  style({ kind: "select", key: "background.size", label: "Size", options: [["cover", "Cover"], ["contain", "Contain"], ["auto", "Auto"]], when: bgIs("classic") }),
  style({ kind: "position", key: "background.position", label: "Position", when: bgIs("classic") }),
  style({ kind: "select", key: "background.repeat", label: "Repeat", options: [["no-repeat", "No"], ["repeat", "Tile"]], when: bgIs("classic") }),
  // An image behind words needs the words to stay readable, and a wash is how
  // that is done without editing the picture. Declared once: two entries sharing
  // a key are two fields labelled "Darken" and a duplicate React key beside them.
  style({ kind: "number", key: "background.overlay", label: "Darken", min: 0, max: 90, step: 5, unit: "%", when: bgIs("classic") }),
  style({ kind: "color", key: "background.from", label: "Colour one", when: bgIs("gradient") }),
  style({ kind: "color", key: "background.to", label: "Colour two", when: bgIs("gradient") }),
  style({ kind: "number", key: "background.angle", label: "Angle", min: 0, max: 360, step: 15, unit: "°", when: bgIs("gradient") }),

  group("Spacing"),
  style({ kind: "dim", key: "padding", label: "Padding" }),
  style({ kind: "number", key: "radius", label: "Corner", min: 0, max: 60, step: 2, unit: "px" }),
  style({ kind: "number", key: "borderWidth", label: "Border", min: 0, max: 24, step: 1, unit: "px", hint: "0 is no line." }),
  style({ kind: "color", key: "borderColor", label: "Border colour", hint: "Unset follows the band.", when: (b) => b.style.borderWidth > 0 }),
  style({
    kind: "select",
    key: "borderSides",
    label: "Edges",
    options: [
      ["all", "All four"],
      ["top", "Top"],
      ["right", "Right"],
      ["bottom", "Bottom"],
      ["left", "Left"],
      ["x", "Left and right"],
      ["y", "Top and bottom"],
    ],
    hint: "One edge is a rule between things rather than a box around one.",
    when: (b) => b.style.borderWidth > 0,
  }),

  // Offset first, blur second, because the two shapes people actually want are
  // told apart by the blur: leave it at 0 and the offset draws a hard second
  // edge behind the box; raise it and the same offset becomes a soft lift.
  group("Shadow"),
  style({ kind: "number", key: "shadowX", label: "Across", min: -64, max: 64, step: 1, unit: "px" }),
  style({ kind: "number", key: "shadowY", label: "Down", min: -64, max: 64, step: 1, unit: "px" }),
  style({ kind: "number", key: "shadowBlur", label: "Blur", min: 0, max: 128, step: 1, unit: "px", hint: "0 is a hard edge — a second card behind this one." }),
  style({ kind: "color", key: "shadowColor", label: "Colour", hint: "Unset follows the band." }),
  // Which column lies on top where two of them overlap. Blank leaves it to
  // paint order, which is what it was before — and paint order is exactly what
  // cannot be relied on, because the editor wraps every block in positioned
  // chrome and reverses it.
  style({
    kind: "number",
    key: "zIndex",
    label: "Layer",
    min: -10,
    max: 100,
    step: 1,
    hint: "Higher sits on top. Blank leaves it to the order they are in.",
  }),

  // How the column sits in its row, as opposed to what is drawn on it. Every
  // default here emits no CSS, so a column that already had a background keeps
  // rendering exactly what it rendered before these existed.
  group("Layout"),
  style({
    kind: "select",
    key: "colWidth",
    label: "Width",
    options: [["full", "Full"], ["custom", "Custom"]],
    hint: "Full keeps the share of the row set beside the other columns.",
  }),
  // "Custom width", not "Size": the flex sizing below is also a Size, and two
  // fields with one label in one group is a panel nobody can read.
  style({ kind: "number", key: "colWidthValue", label: "Custom width", min: 1, max: 2000, step: 1, when: colIs("colWidth", "custom") }),
  style({
    kind: "select",
    key: "colWidthUnit",
    label: "Unit",
    options: [["px", "px"], ["%", "%"], ["vw", "vw"]],
    when: colIs("colWidth", "custom"),
    hint: "% is of the row, so it holds up on a phone. vw is of the window.",
  }),
  style({
    kind: "select",
    key: "colAlignSelf",
    label: "Align self",
    options: [
      ["", "Inherit"],
      ["flex-start", "Start"],
      ["center", "Center"],
      ["flex-end", "End"],
      ["stretch", "Stretch"],
    ],
    hint: "Inherit follows the row's own vertical alignment.",
  }),
  style({
    kind: "select",
    key: "colOrder",
    label: "Order",
    options: [["", "Default"], ["start", "First"], ["end", "Last"], ["custom", "Custom"]],
    hint: "Moves the column on screen only — it stays where it is for a reader.",
  }),
  style({ kind: "number", key: "colOrderValue", label: "Position", min: -99, max: 99, step: 1, when: colIs("colOrder", "custom") }),
  style({
    kind: "select",
    key: "colSize",
    label: "Size",
    options: [["none", "None"], ["grow", "Grow"], ["shrink", "Shrink"], ["custom", "Custom"]],
    hint: "Grow takes the space left over. Shrink gives space up first.",
  }),
  style({ kind: "number", key: "colGrow", label: "Grow", min: 0, max: 10, step: 1, when: colIs("colSize", "custom") }),
  style({ kind: "number", key: "colShrink", label: "Shrink", min: 0, max: 10, step: 1, when: colIs("colSize", "custom") }),
  // Per device like every column setting: on while the columns sit side by
  // side, off where they stack.
  style({ kind: "toggle", key: "colSticky", label: "Stay in view on scroll", hint: "The column holds its place while the rest of its row scrolls past. Switch it off on the widths where the columns stack." }),
  style({ kind: "number", key: "colStickyTop", label: "From the top", min: 0, max: 400, step: 1, unit: "px", when: (b) => b.style.colSticky === true }),
];

/**
 * The column panel, with the guards each control declares actually applied.
 *
 * `COLUMN_CONTROLS` does not go through `controlsFor` — a column has no content
 * or advanced tab and no fonts — and every `when` on it was therefore inert:
 * the panel showed a classic background's fields and a gradient's side by side,
 * an image picker on a column with no background, and three flex settings on a
 * grid item that ignores them.
 */
const FLEX_ONLY = new Set(["colSize", "colGrow", "colShrink"]);

export function columnControls(col: Block, parentIsGrid: boolean): Control[] {
  return COLUMN_CONTROLS.filter(
    (c) =>
      (!c.when || c.when(col)) &&
      // flex-grow and flex-shrink do nothing at all to a grid item, and a
      // control that silently does nothing is worse than no control.
      !(parentIsGrid && !isGroup(c) && FLEX_ONLY.has(c.key)),
  );
}

export const ADVANCED_CONTROLS: Control[] = [
  group("Layout"),
  style({ kind: "dim", key: "margin", label: "Margin" }),
  style({ kind: "dim", key: "padding", label: "Padding" }),
  // What lies on top of what. Same reasoning as the column's — see there.
  style({
    kind: "number",
    key: "zIndex",
    label: "Layer",
    min: -10,
    max: 100,
    step: 1,
    hint: "Higher sits on top. Blank leaves it to the order they are in.",
  }),
  // Two choices, because there are two things anyone wants: the whole column,
  // or a number. "Hug content" is a third answer to a question nobody asked of
  // a paragraph. It is added back by `forBlock` for the few blocks already
  // saved with it, so a select never shows a value it cannot express.
  style({
    kind: "select",
    key: "width",
    label: "Width",
    options: [["auto", "Fill"], ["custom", "Custom"]],
    hint: "Fill takes the whole column. Custom sets a maximum.",
  }),
  style({
    kind: "number",
    key: "maxWidthValue",
    label: "Max width",
    min: 1,
    max: 2000,
    step: 1,
    when: (b) => b.style.width === "custom",
  }),
  style({
    kind: "select",
    key: "maxWidthUnit",
    label: "Unit",
    options: [["%", "%"], ["px", "px"]],
    when: (b) => b.style.width === "custom",
    hint: "% is of the column it sits in, so it holds up on a phone.",
  }),
  BLOCK_POSITION,
  style({
    kind: "select",
    key: "textAlign",
    label: "Text",
    options: [["left", "Left"], ["center", "Centre"], ["right", "Right"]],
    hint: "Where the words sit inside the box.",
  }),

  group("Background"),
  style({
    kind: "select",
    key: "background.type",
    label: "Type",
    // Every colour and image field below is hidden until this says Classic, so
    // a block showing "None" looks like a block with no image option at all.
    hint: "Classic is a colour, an image, or both. Gradient is two colours.",
    options: [["none", "None"], ["classic", "Classic"], ["gradient", "Gradient"]],
  }),
  style({ kind: "color", key: "background.color", label: "Colour", when: bgIs("classic") }),
  style({ kind: "image", key: "background.image", label: "Image", when: bgIs("classic") }),
  style({ kind: "select", key: "background.size", label: "Size", options: [["cover", "Cover"], ["contain", "Contain"], ["auto", "Auto"]], when: bgIs("classic") }),
  style({ kind: "position", key: "background.position", label: "Position", when: bgIs("classic") }),
  style({ kind: "select", key: "background.repeat", label: "Repeat", options: [["no-repeat", "No"], ["repeat", "Tile"]], when: bgIs("classic") }),
  style({ kind: "color", key: "background.from", label: "Colour one", when: bgIs("gradient") }),
  style({ kind: "number", key: "background.fromAt", label: "Location", min: 0, max: 100, step: 1, unit: "%", when: bgIs("gradient") }),
  style({ kind: "color", key: "background.to", label: "Colour two", when: bgIs("gradient") }),
  style({ kind: "number", key: "background.toAt", label: "Location", min: 0, max: 100, step: 1, unit: "%", when: bgIs("gradient") }),
  style({ kind: "select", key: "background.shape", label: "Shape", options: [["linear", "Linear"], ["radial", "Radial"]], when: bgIs("gradient") }),
  style({
    kind: "number",
    key: "background.angle",
    label: "Angle",
    min: 0,
    max: 360,
    step: 5,
    unit: "deg",
    when: (b) => b.style.background.type === "gradient" && b.style.background.shape === "linear",
  }),
  // The corner applies to a fill OR to a border — an outlined box with no
  // background still has corners to round, and gating this on a fill alone is
  // what made an outlined panel unroundable.
  style({ kind: "number", key: "radius", label: "Corner", min: 0, max: 80, step: 2, unit: "px", when: (b) => b.style.background.type !== "none" || b.style.borderWidth > 0 }),

  // A line around the box, and not under Background: an outlined box usually
  // has no fill at all, and hiding the border behind "Type: Classic" is what
  // sent an outlined stat panel to Custom CSS in the first place. The corner
  // above is gated on a fill for the same reason it always was; this one is
  // not, and applies the corner itself when a border is set.
  group("Border"),
  style({ kind: "number", key: "borderWidth", label: "Border", min: 0, max: 24, step: 1, unit: "px", hint: "0 is no line." }),
  style({ kind: "color", key: "borderColor", label: "Colour", hint: "Unset follows the band's own hairline.", when: (b) => b.style.borderWidth > 0 }),
  style({
    kind: "select",
    key: "borderSides",
    label: "Edges",
    options: [
      ["all", "All four"],
      ["top", "Top"],
      ["right", "Right"],
      ["bottom", "Bottom"],
      ["left", "Left"],
      ["x", "Left and right"],
      ["y", "Top and bottom"],
    ],
    hint: "One edge is a rule between things rather than a box around one.",
    when: (b) => b.style.borderWidth > 0,
  }),

  // On the column too, for the same reason the border is: a set of cards side
  // by side is a row of columns, and the card is the column.
  group("Shadow"),
  style({ kind: "number", key: "shadowX", label: "Across", min: -64, max: 64, step: 1, unit: "px" }),
  style({ kind: "number", key: "shadowY", label: "Down", min: -64, max: 64, step: 1, unit: "px" }),
  style({ kind: "number", key: "shadowBlur", label: "Blur", min: 0, max: 128, step: 1, unit: "px", hint: "0 is a hard edge — a second card behind this one." }),
  style({ kind: "color", key: "shadowColor", label: "Colour", hint: "Unset follows the band." }),

  group("Visibility"),
  style({ kind: "toggle", key: "hideDesktop", label: "Show on desktop", invert: true }),
  style({ kind: "toggle", key: "hideTablet", label: "Show on tablet", invert: true }),
  style({ kind: "toggle", key: "hideMobile", label: "Show on mobile", invert: true }),

  group("Attributes"),
  style({ kind: "text", key: "cssId", label: "CSS id", placeholder: "pricing" }),
  style({ kind: "text", key: "cssClass", label: "CSS class", placeholder: "promo highlight" }),

  group("Custom CSS"),
  style({
    kind: "textarea",
    key: "customCss",
    label: "CSS",
    rows: 6,
    mono: true,
    hint: "`selector` = this block",
  }),
];

/** The three tabs for one block, with controls that do not apply left out. */
export function controlsFor(
  block: Block,
  /** Families installed on this site, for the Font select. */
  fonts: readonly string[] = [],
  /** The store's offers, for a block that names which one it sells. */
  offers: readonly { id: string; name: string; currency?: string; prices?: OfferPrice[] }[] = [],
  /** The offer this PAGE belongs to, for a block that names none of its own. */
  ownerOfferId?: string,
): { content: Control[]; style: Control[]; advanced: Control[] } {
  const defs = BLOCK_CONTROLS[block.type];
  const keep = (list: Control[]) => list.filter((c) => !c.when || c.when(block));
  const shape = (c: Control) =>
    withPrices(withOffers(withFonts(forBlock(c, block), fonts), offers), block, offers, ownerOfferId);
  return {
    content: keep(defs.content).map(shape),
    style: keep(defs.style).map(shape),
    advanced: keep(ADVANCED_CONTROLS).map(shape),
  };
}

/** The Font select, filled in with what the site actually has. */
const FONT_KEYS = new Set([
  "fontFamily", "digitFont", "labelFont", "headingFont", "subheadingFont",
  // The schedule's five lines, each its own face.
  "eyebrowFont", "numberFont", "dateFont", "titleFont", "textFont",
  // The price table's rows and the price card's parts.
  "amountFont", "headFont", "totalFont", "badgeFont", "compareFont", "priceFont", "termsFont", "noteFont", "buttonFont",
]);

/**
 * The offer select, filled in with what the store has.
 *
 * Same shape as the font one: the control is declared with a single "the page's
 * own" option, and the list arrives when it is handed out. A block cannot
 * import the database, and a select that offered nothing would look like a
 * store with no offers.
 */
function withOffers(c: Control, offers: readonly { id: string; name: string }[]): Control {
  if (isGroup(c) || c.kind !== "select" || c.key !== "offerId") return c;
  return {
    ...c,
    options: [["", "This page's own"], ...offers.map((o) => [o.id, o.name] as [string, string])],
  };
}

/**
 * The price picker, filled in from the offer the block is actually selling.
 *
 * Which offer that is depends on the block AND the page: a Ways to pay block
 * with no offer named sells whatever the page sells, and on an offer's own page
 * that is the page's owner. Without the second half the picker would be empty
 * on the commonest page of all — the one selling a single offer.
 */
function withPrices(
  c: Control,
  block: Block,
  offers: readonly { id: string; name: string; currency?: string; prices?: OfferPrice[] }[],
  ownerOfferId?: string,
): Control {
  if (isGroup(c) || c.kind !== "checks" || c.key !== "priceIds") return c;
  const id = String(block.props.offerId ?? "") || ownerOfferId || "";
  const offer = offers.find((o) => o.id === id);
  const live = (offer?.prices ?? []).filter((p) => !p.archived);
  return {
    ...c,
    options: live.map((p) => [p.id, priceLabel(p, offer?.currency ?? "usd")] as [string, string]),
  };
}

function withFonts(c: Control, fonts: readonly string[]): Control {
  // Every font picker, not just the block-level one. The countdown has two of
  // its own — digits and labels are the first block here to want separate
  // faces — and a picker that offered nothing but "Page default" would look
  // like the store had no fonts installed.
  if (isGroup(c) || c.kind !== "select" || !FONT_KEYS.has(c.key)) return c;
  return { ...c, options: [["", "Page default"], ...fonts.map((f) => [f, f] as [string, string])] };
}

/**
 * The two places a control's shape depends on the block in front of it.
 *
 * Done when the control is handed out rather than by defining a second control:
 * two entries sharing one key is a collision, and the one that renders last
 * silently wins.
 *
 *  - A max width in per-cent cannot sensibly run to 2000, or the slider spends
 *    nineteen twentieths of its travel on values that overflow the column.
 *  - "Hug content" is offered only to a block already set to it.
 *  - A card shows the artwork field its Media setting actually renders. A list
 *    item's fields have no `when` of their own, and the alternative was every
 *    card carrying an SVG box that nothing on the page reads.
 */
function forBlock(c: Control, block: Block): Control {
  if (isGroup(c)) return c;
  if (c.kind === "list" && c.key === "items" && block.type === "cards") {
    // Defaulted the way the renderer defaults it, or a card saved before the
    // setting existed would offer the picture field it does not draw.
    const media = block.props.media ?? "icon";
    // Neither is hidden at "none": nothing is drawn either way, so there is no
    // field to call the live one and hiding one would just lose an editor.
    return {
      ...c,
      item: c.item.filter((f) =>
        f.key === "icon" ? media !== "image" : f.key === "image" ? media !== "icon" : true,
      ),
    };
  }
  if (c.kind === "number" && c.key === "maxWidthValue") {
    return block.style.maxWidthUnit === "%" ? { ...c, max: 100 } : { ...c, max: 1600 };
  }
  if (c.kind === "select" && c.key === "width" && block.style.width === "fit") {
    return { ...c, options: [...c.options, ["fit", "Hug content"]] };
  }
  // What the countdown actually resolves to, said in words under the fields
  // that set it. Three numbers that add up are three numbers somebody has to
  // add up; a deadline in a zone is a moment nobody can picture. Both are the
  // same failure — the panel knowing something the reader does not.
  if (block.type === "countdown" && c.kind === "datetime" && c.key === "due") {
    const said = describeDeadline(
      typeof block.props.due === "string" ? block.props.due : "",
      (typeof block.props.zone === "string" && block.props.zone) || "UTC",
    );
    return said ? { ...c, hint: `Ends ${said}` } : c;
  }
  if (block.type === "countdown" && c.kind === "number" && c.key === "evMinutes") {
    const n = (k: string) => (typeof block.props[k] === "number" ? (block.props[k] as number) : 0);
    const total = evergreenMinutes(n("evDays"), n("evHours"), n("evMinutes"));
    const d = Math.floor(total / 1440);
    const h = Math.floor((total % 1440) / 60);
    const m = total % 60;
    const part = (v: number, one: string) => (v === 0 ? "" : `${v} ${v === 1 ? one : one + "s"}`);
    const words = [part(d, "day"), part(h, "hour"), part(m, "minute")].filter(Boolean).join(" ");
    return { ...c, hint: `Every visitor gets ${words}, counted from their first visit.` };
  }
  return c;
}

/**
 * Read a control's current value, following a dotted key such as background.color.
 *
 * `renderedStyle`, not `styleFor`: what a field shows has to be what the width
 * beside it draws. They differ for the three keys a narrow width no longer
 * inherits — see the comment there.
 */
export function readControl(block: Block, c: Control, device: Device = "desktop"): unknown {
  if (isGroup(c)) return undefined;
  const root: Record<string, unknown> =
    scopeOf(c) === "style"
      ? (renderedStyle(block, deviceOf(c, device)) as unknown as Record<string, unknown>)
      : propsFor(block, deviceOf(c, device));
  return c.key.split(".").reduce<unknown>((acc, part) => {
    if (acc === null || acc === undefined || typeof acc !== "object") return undefined;
    return (acc as Record<string, unknown>)[part];
  }, root);
}

/**
 * The device a control actually writes at.
 *
 * A control that does not hold a value per device always writes desktop, so
 * switching to Mobile and typing into it edits the one value there is rather
 * than quietly forking the block's content by screen size.
 */
export function deviceOf(c: Control, device: Device): Device {
  if (isGroup(c) || device === "desktop") return "desktop";
  return scopeOf(c) === "style" || c.responsive === true ? device : "desktop";
}

/**
 * A block with one control's value changed.
 *
 * Immutable all the way down the dotted path, because the editor holds this in
 * React state — writing through the path in place would not re-render.
 */
export function writeControl(block: Block, c: Control, value: unknown, device: Device = "desktop"): Block {
  if (isGroup(c)) return block;
  // The column count is the one control that changes the block's shape rather
  // than one of its values, and it has to move content rather than drop it.
  if (c.kind === "columns") return setColumnCount(block, Number(value));

  const at = deviceOf(c, device);
  const path = c.key.split(".");
  const scope = scopeOf(c);

  // A dotted key still lands as ONE top-level override: `background.color` on
  // mobile stores the whole background, because a per-device patch has no room
  // to say "this half is set and that half is not".
  //
  // `styleFor`, deliberately NOT the `renderedStyle` that `readControl` uses.
  // Reading has to show what the width beside it draws; writing has to merge
  // onto what is STORED, or the three keys `renderedStyle` blanks at a narrow
  // width would be baked into the patch as site defaults the moment anyone
  // edited a sibling field. The two disagree on purpose. It costs nothing
  // today because `current` is only consulted for dotted keys and every dotted
  // key is `background.*`, which no narrow width blanks — if a dotted key ever
  // lands in SITE_DEFAULTED_KEYS, that is the line to look at.
  const current =
    scope === "style"
      ? (styleFor(block, at) as unknown as Record<string, unknown>)
      : propsFor(block, at);
  const next = setIn(current, path, value);
  return setAt(block, at, scope, { [path[0]]: next[path[0]] });
}

/**
 * Give a control back to the wider device.
 *
 * Only meaningful on a control that holds a value per device, away from
 * desktop — everything else has nowhere to fall back to.
 */
export function clearControl(block: Block, c: Control, device: Device): Block {
  if (isGroup(c)) return block;
  const at = deviceOf(c, device);
  if (at === "desktop") return block;
  return clearAt(block, at, c.key.split(".")[0], scopeOf(c));
}

function setIn(obj: Record<string, unknown>, path: string[], value: unknown): Record<string, unknown> {
  const [head, ...rest] = path;
  if (rest.length === 0) return { ...obj, [head]: value };
  const child = obj[head];
  const base = child && typeof child === "object" && !Array.isArray(child) ? (child as Record<string, unknown>) : {};
  return { ...obj, [head]: setIn(base, rest, value) };
}

/**
 * Finished looks for a Cards block, one press each.
 *
 * PRESENTATION ONLY, and that is the contract rather than a description: a
 * template names no content key, so applying one to a filled block cannot lose
 * a title, a body, an icon or a picture. A chooser is a thing people press to
 * see what happens, so pressing it has to be safe.
 *
 * Two things a template deliberately does NOT set:
 * - a colour. Every colour here defaults to null so the band paints it, and a
 *   template that froze white or a tint would be the one card set on the page
 *   that ignores its section.
 * - `media` and `numbered`. Which of the two artwork fields is shown, and
 *   whether the cards are a numbered sequence, are things somebody decided
 *   about this content. A layout is not entitled to overrule them.
 */
export type CardTemplate = {
  id: string;
  label: string;
  hint: string;
  /** Desktop props. Empty means the template changes nothing. */
  props: Record<string, unknown>;
  /** Per device — Across is the only value that differs by width. */
  at?: Partial<Record<Exclude<Device, "desktop">, Record<string, unknown>>>;
};

export const CARD_TEMPLATES: CardTemplate[] = [
  {
    id: "tiles",
    label: "Tiles",
    hint: "Boxed cards in a grid, icon above the copy. Four across, two on a tablet, one on a phone.",
    props: {
      skin: "boxed",
      columns: 4,
      cardPadding: 20,
      cardGap: 16,
      cardRadius: 12,
      divider: false,
      iconShape: "rounded",
      iconPlace: "above",
      // Back to null rather than to a figure: null is what "the size it has
      // always been" means here, and a template's job is to undo the last one.
      iconBox: null,
      iconSize: null,
      iconBg: null,
      iconColor: null,
      numberStyle: "eyebrow",
    },
    at: { tablet: { columns: 2 }, mobile: { columns: 1 } },
  },
  {
    id: "rows",
    label: "Rows",
    hint: "One column, no box, a round icon beside the copy and a hairline between.",
    props: {
      skin: "plain",
      columns: 1,
      // No box means no padding of its own; the air comes from the gap, which
      // the divider then mirrors underneath the rule.
      cardPadding: null,
      cardGap: 28,
      cardRadius: null,
      divider: true,
      iconShape: "circle",
      iconPlace: "beside",
      iconBox: null,
      iconSize: null,
      iconBg: null,
      iconColor: null,
      numberStyle: "inline",
    },
  },
];

/**
 * Which template this block currently matches, or null for none.
 *
 * The picker had a third button labelled "Keep what I have" whose own tooltip
 * read "Changes nothing" — a control that announces its own uselessness, sitting
 * beside two that do something. It was there because two buttons with neither
 * marked reads as "you must pick one".
 *
 * Saying which one you are ON answers that properly: nothing to press, and the
 * question "what am I looking at" gets an answer it never had. Null is a real
 * state — a block someone has adjusted by hand is on neither template, and
 * "Custom" is information rather than an instruction.
 */
export function matchedCardTemplate(block: Block): string | null {
  for (const t of CARD_TEMPLATES) {
    const same = Object.entries(t.props).every(
      ([k, v]) => JSON.stringify(block.props[k] ?? null) === JSON.stringify(v ?? null),
    );
    if (same) return t.id;
  }
  return null;
}

/**
 * Apply a template, or return the block untouched.
 *
 * Across is cleared at tablet and mobile unless the template sets it there.
 * Otherwise "two across on a tablet" survives from the template before it — an
 * override nothing on screen mentions, on a value the panel shows as one.
 */
export function applyCardTemplate(block: Block, id: string): Block {
  const t = CARD_TEMPLATES.find((x) => x.id === id);
  if (!t || Object.keys(t.props).length === 0) return block;
  let out: Block = { ...block, props: { ...block.props, ...t.props } };
  for (const device of ["tablet", "mobile"] as const) {
    const at = t.at?.[device];
    out = at ? setPropsAt(out, device, at) : clearAt(out, device, "columns", "props");
  }
  return out;
}

/** Every block type, in the order the palette offers them. */
/**
 * What you can add, and what it starts as.
 *
 * `props` presets a block rather than introducing a type. "Buy button" and
 * "Button" are the same block with a different starting `action`: a second
 * block type would mean a second renderer, a second control list and a second
 * thing every converter has to know about, to express one dropdown.
 */
export const PALETTE: { type: BlockType; label: string; props?: Record<string, unknown> }[] = [
  { type: "heading", label: "Heading" },
  { type: "text", label: "Text" },
  { type: "image", label: "Image" },
  { type: "video", label: "Video" },
  // First, because on a sales page it is the one you almost always want. The
  // plain Button is for anchors and secondary links.
  { type: "button", label: "Buy button", props: { action: "buy", text: "Get instant access" } },
  { type: "button", label: "Button", props: { action: "link" } },
  { type: "iconlist", label: "List" },
  // The choice itself, and the bar that points at it. Together in the tray
  // because one is nearly always why the other is there.
  { type: "prices", label: "Ways to pay" },
  { type: "stickybar", label: "Sticky bar" },
  { type: "slides", label: "Slides" },
  // "Container", not "Columns": the block is a flex container with a direction,
  // a justify and a min height of its own, and columns are only what is in it.
  // The stored type stays "row" — renaming that would orphan every block saved.
  { type: "row", label: "Container" },
  { type: "cards", label: "Cards" },
  { type: "stats", label: "Figures" },
  { type: "timeline", label: "Schedule" },
  { type: "pricing", label: "Price table" },
  { type: "pricecard", label: "Price card" },
  { type: "faq", label: "FAQ" },
  { type: "countdown", label: "Countdown" },
  { type: "spacer", label: "Spacer" },
  { type: "divider", label: "Divider" },
  { type: "html", label: "HTML" },
  // Storefront only. `paletteFor` keeps them off every other page — a product's
  // own sales page embedding the whole catalogue is a way out of the page it is
  // selling from.
  { type: "catalog", label: "Catalogue" },
  { type: "memberships", label: "Memberships" },
  { type: "featured", label: "Featured" },
  { type: "steps", label: "Step sections" },
  { type: "staircase", label: "Step staircase" },
  // Checkout only, and for the same reason: nothing else can supply an order.
  { type: "buyerdetails", label: "Their details" },
  { type: "orderbump", label: "Order bump" },
  { type: "ordersummary", label: "Order summary" },
  { type: "coupon", label: "Coupon field" },
  { type: "cardfields", label: "Card fields" },
  { type: "duetoday", label: "Due today" },
  { type: "paybutton", label: "Pay button" },
];

/**
 * The palette for one kind of page.
 *
 * The storefront blocks read live data — the catalogue, the subscriptions, who
 * owns what — and the home page is the only page that supplies it. Offering
 * them elsewhere would put a block in the tray that renders nothing wherever it
 * is dropped, which is a worse answer than not offering it.
 */
/**
 * Whose page the builder is pointed at.
 *
 * The same four as `OwnerType`, restated here because that one lives in a
 * server-only module and the builder is a client component.
 */
export type BuilderOwner = "product" | "offer" | "store" | "checkout";

export function paletteFor(owner: BuilderOwner): typeof PALETTE {
  // Two live-data families, each offered on exactly the page that can supply
  // it. Everything else is offered everywhere.
  const hide: readonly BlockType[] =
    owner === "store"
      ? CHECKOUT_TYPES
      : owner === "checkout"
        ? STOREFRONT_TYPES
        : [...STOREFRONT_TYPES, ...CHECKOUT_TYPES];
  return PALETTE.filter((p) => !hide.includes(p.type));
}

/**
 * Which selects are better as a row of buttons than as a dropdown.
 *
 * A dropdown hides its options until you open it, so choosing between three
 * alignments means click, read three words, click again. Four or fewer options
 * fit as buttons, and two of them — alignment and case — are faster still as
 * pictures, because you stop reading once you have learnt the shapes.
 */
/** Icons for the two where a picture beats a word. Keyed on the control's key. */
const TEXT_ALIGN_ICONS = {
  left: "M3 5h18v2H3V5Zm0 4h12v2H3V9Zm0 4h18v2H3v-2Zm0 4h12v2H3v-2Z",
  center: "M3 5h18v2H3V5Zm3 4h12v2H6V9Zm-3 4h18v2H3v-2Zm3 4h12v2H6v-2Z",
  right: "M3 5h18v2H3V5Zm6 4h12v2H9V9Zm-6 4h18v2H3v-2Zm6 4h12v2H9v-2Z",
};

export const SEGMENT_ICONS: Record<string, Record<string, string>> = {
  align: TEXT_ALIGN_ICONS,
  textAlign: TEXT_ALIGN_ICONS,
  // A box against its container, not lines of text — otherwise the two
  // controls sit next to each other wearing the same picture and the whole
  // point of separating them is lost at a glance.
  blockAlign: {
    left: "M3 4h2v16H3V4Zm4 4h9v8H7V8Z",
    center: "M11 4h2v16h-2V4ZM6 8h12v8H6V8Z",
    right: "M19 4h2v16h-2V4ZM8 8h9v8H8V8Z",
  },
};

// Six, since "In a row" now offers six. The count was never the real limit —
// the two length rules below are, and they are what stopped "Stretch / Top /
// Middle / Bottom" rendering as "Bottc". Six single digits total six
// characters, which is a third of what already fits.
export const SEGMENT_MAX = 6;

/**
 * A row of buttons only where the words actually fit in one.
 *
 * Counting options was not enough. "On tablet and mobile" and "Never — keep
 * them side by side" are three options and became a four-line block of wrapped
 * text taller than the rest of the panel put together; "Stretch / Top / Middle
 * / Bottom" is four short ones and still ran out of room, so Bottom rendered as
 * "Bottc". A dropdown holds any length, which is the whole reason to keep it
 * for the long ones.
 *
 * Icons are exempt: a glyph is a glyph however long its name is.
 */
const SEGMENT_LABEL_MAX = 8;
const SEGMENT_TOTAL_MAX = 20;

export function asSegment(c: Control): boolean {
  if (isGroup(c) || c.kind !== "select") return false;
  if (SEGMENT_ICONS[c.key.split(".").pop() ?? ""]) return true;
  if (c.options.length > SEGMENT_MAX) return false;
  const labels = c.options.map(([, l]) => l);
  return (
    labels.every((l) => l.length <= SEGMENT_LABEL_MAX) &&
    labels.reduce((n, l) => n + l.length, 0) <= SEGMENT_TOTAL_MAX
  );
}


/**
 * The controls of one tab, split into the sections its group markers describe.
 *
 * The markers were already there and rendered as a bare heading in a flat
 * scroll. Partitioning on them is what lets a section collapse, which is the
 * difference between a block with twenty settings being a panel and being a
 * wall. Anything before the first marker is its own opening section.
 */
export function sections(controls: Control[]): { title: string | null; controls: Control[] }[] {
  const out: { title: string | null; controls: Control[] }[] = [];
  for (const c of controls) {
    if (isGroup(c)) out.push({ title: c.label, controls: [] });
    else {
      if (out.length === 0) out.push({ title: null, controls: [] });
      out[out.length - 1].controls.push(c);
    }
  }
  // A marker with nothing under it would render as an empty box someone opens
  // once and never again.
  return out.filter((s) => s.controls.length > 0);
}

/**
 * The palette, grouped.
 *
 * Seventeen names in one flat list is a list you read every time. Three groups
 * and a search box means you either know where it lives or you type its name,
 * and neither involves reading the other fourteen.
 */
export const PALETTE_GROUPS: { title: string; types: string[] }[] = [
  { title: "Basic", types: ["Heading", "Text", "Image", "Video", "Buy button", "Button", "List", "Slides"] },
  { title: "Layout", types: ["Container", "Divider", "Spacer"] },
  { title: "Sales", types: ["Ways to pay", "Cards", "Figures", "Schedule", "Price card", "Price table", "FAQ", "Countdown", "Sticky bar", "HTML"] },
  { title: "Storefront", types: ["Catalogue", "Memberships", "Featured", "Step sections", "Step staircase"] },
  {
    title: "Checkout",
    types: ["Their details", "Order bump", "Order summary", "Coupon field", "Card fields", "Due today", "Pay button"],
  },
];

/** One glyph per block type, so you learn the shapes and stop reading. */
export const BLOCK_ICON: Record<BlockType, string> = {
  // A clock face with a hand — the only block that keeps its own time.
  countdown: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 10.6 4 2.3-1 1.7-5-2.9V6h2v6.6Z",
  // Two links of a chain — the same idea the Unlink button undoes.
  global: "M9.5 13.5a4 4 0 0 1 0-5.7l2.1-2.1a4 4 0 0 1 5.7 5.7l-1 1-1.4-1.4 1-1a2 2 0 0 0-2.9-2.9l-2.1 2.1a2 2 0 0 0 0 2.9l-1.4 1.4Zm5 -3a4 4 0 0 1 0 5.7l-2.1 2.1a4 4 0 0 1-5.7-5.7l1-1 1.4 1.4-1 1a2 2 0 0 0 2.9 2.9l2.1-2.1a2 2 0 0 0 0-2.9l1.4-1.4Z",
  // Two stacked options with a dot beside each — a choice, not a list.
  prices: "M4 5h16v6H4V5Zm2 2v2h12V7H6Zm-2 6h16v6H4v-6Zm2 2v2h12v-2H6Z",
  // A bar pinned to the foot of a frame.
  stickybar: "M3 4h18v12H3V4Zm2 2v8h14V6H5Zm-2 12h18v3H3v-3Z",
  catalog: "M3 4h8v7H3V4Zm10 0h8v7h-8V4ZM3 13h8v7H3v-7Zm10 0h8v7h-8v-7Z",
  memberships: "M3 6h18v12H3V6Zm2 2v8h14V8H5Zm2 2h6v2H7v-2Zm0 3h4v2H7v-2Z",
  featured: "M12 2.6l2.6 5.6 6.1.8-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9l6.1-.8L12 2.6Z",
  // Three bands, one under another: a step's words beside its products.
  steps: "M3 4h6v4H3V4Zm8 0h10v4H11V4ZM3 10h6v4H3v-4Zm8 0h10v4H11v-4ZM3 16h6v4H3v-4Zm8 0h10v4H11v-4Z",
  // Three columns rising left to right.
  staircase: "M3 20v-5h5v5H3Zm6.5 0V10h5v10h-5ZM16 20V4h5v16h-5Z",
  // A receipt with two lines and a torn foot.
  // A person's head and shoulders.
  buyerdetails: "M12 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 10c4.4 0 8 2.2 8 5v3H4v-3c0-2.8 3.6-5 8-5Z",
  // A box with a plus on it — the thing offered on the way past.
  orderbump: "M4 6h16v12H4V6Zm2 2v8h12V8H6Zm5 1h2v2h2v2h-2v2h-2v-2H9v-2h2V9Z",
  ordersummary: "M5 3h14v16.5l-2.3-1.4-2.4 1.4-2.3-1.4-2.4 1.4L7 18.1 5 19.5V3Zm3 4h8v2H8V7Zm0 4h8v2H8v-2Z",
  // A ticket with a notch out of each side.
  coupon: "M3 6h18v3.2a2.8 2.8 0 0 0 0 5.6V18H3v-3.2a2.8 2.8 0 0 0 0-5.6V6Zm6 2v8h2V8H9Z",
  // A card with a magnetic stripe.
  cardfields: "M3 5h18v14H3V5Zm2 3v2h14V8H5Zm0 5v4h6v-4H5Z",
  // A price tag with its hole.
  duetoday: "M11.6 2.6 21 12l-8.4 8.4-9.4-9.4V2.6h8.4ZM7 5.6a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2Z",
  // A pill with an arrow leaving it.
  paybutton: "M3 8h11v8H3V8Zm2 2v4h7v-4H5Zm11.6-2.4 4.4 4.4-4.4 4.4-1.4-1.4 2-2H14v-2h3.2l-2-2 1.4-1.4Z",
  heading: "M4 4h2v7h8V4h2v16h-2v-7H6v7H4V4Z",
  text: "M3 5h18v2H3V5Zm0 5h18v2H3v-2Zm0 5h12v2H3v-2Z",
  image: "M4 5h16v14H4V5Zm2 2v7l3.5-3.5L13 14l3-3 2 2V7H6Z",
  video: "M4 5h16v14H4V5Zm6 3.5v7l6-3.5-6-3.5Z",
  button: "M3 8h18v8H3V8Zm2 2v4h14v-4H5Z",
  iconlist: "M4 6h2v2H4V6Zm4 0h12v2H8V6ZM4 11h2v2H4v-2Zm4 0h12v2H8v-2ZM4 16h2v2H4v-2Zm4 0h12v2H8v-2Z",
  slides: "M3 6h18v12H3V6Zm2 2v8h5V8H5Zm7 0v8h7V8h-7Z",
  row: "M3 5h8v14H3V5Zm10 0h8v14h-8V5Z",
  divider: "M3 11h18v2H3v-2Z",
  spacer: "M12 3 8 8h3v8H8l4 5 4-5h-3V8h3l-4-5Z",
  cards: "M3 5h8v6H3V5Zm10 0h8v6h-8V5ZM3 13h8v6H3v-6Zm10 0h8v6h-8v-6Z",
  stats: "M4 18h3V9H4v9Zm6.5 0h3V4h-3v14ZM17 18h3v-6h-3v6Z",
  timeline: "M7 3h2v18H7V3Zm1 3a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm0 8a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm4-8h9v2h-9V6Zm0 8h9v2h-9v-2Z",
  pricing: "M3 5h18v2H3V5Zm0 4h18v10H3V9Zm2 2v6h14v-6H5Z",
  pricecard: "M4 5h16v3H4V5Zm0 5h16v9H4v-9Zm2 2v5h12v-5H6Z",
  faq: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 15h-2v-2h2v2Zm1.7-6.2-.9.9c-.6.6-.8 1-.8 2.3h-2v-.5c0-1 .4-1.8 1-2.5l1.2-1.3c.4-.3.6-.8.6-1.3a2 2 0 1 0-4 0H8a4 4 0 1 1 8 0c0 .8-.3 1.6-.9 2.2Z",
  html: "M9.4 16.6 4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4Zm5.2 0 4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4Z",
};

/** The palette in groups, matched by label so the order of PALETTE still rules. */
export function groupedPalette(
  query = "",
  /** Which page's tray this is. The storefront blocks are offered on one page. */
  owner: BuilderOwner = "product",
): { title: string; items: typeof PALETTE }[] {
  const q = query.trim().toLowerCase();
  const offered = paletteFor(owner);
  const match = (p: (typeof PALETTE)[number]) =>
    offered.includes(p) && (!q || p.label.toLowerCase().includes(q));
  const placed = new Set<string>();
  const out = PALETTE_GROUPS.map((g) => {
    const items = g.types
      .map((label) => PALETTE.find((p) => p.label === label))
      .filter((p): p is (typeof PALETTE)[number] => Boolean(p));
    items.forEach((p) => placed.add(p.label));
    return { title: g.title, items: items.filter(match) };
  });
  // Anything added to PALETTE and not to a group still has to appear, or a new
  // block type would be invisible until someone remembered this file.
  const rest = PALETTE.filter((p) => !placed.has(p.label)).filter(match);
  if (rest.length > 0) out.push({ title: "More", items: rest });
  return out.filter((g) => g.items.length > 0);
}

export const BLOCK_LABEL: Record<BlockType, string> = Object.fromEntries(
  // The LAST palette entry for a type wins, so a button reads as "Button" in
  // the inspector rather than "Buy button" whichever way it was added.
  BLOCK_TYPES.map((t) => [t, [...PALETTE].reverse().find((p) => p.type === t)?.label ?? t]),
) as Record<BlockType, string>;
