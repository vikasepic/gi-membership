# Page editor: keep the controls on screen

Approved 1 Dec 2026. Small change; the plan is the list under "What changes".

## Why

The team asked for the sections list and the top-right controls to stay put
while a long section scrolls. Before this, only the toolbar did: the list and
the section's own bar (Copy, block count, Edit blocks) scrolled away, so
switching section or opening the builder from the bottom of a long preview
meant scrolling back up first.

The cause was one class. The card around the list and the section had
`overflow-hidden` for its rounded corners, which makes the card the box its
children pin against. The card does not scroll, so nothing inside it could
ever stick.

## Approaches

1. **Pin with `position: sticky`** (chosen). One scroll, the page's own. The
   toolbar is already pinned this way. Cost: the toolbar wraps on narrow
   screens, so the offset under it has to be measured.
2. A fixed-height workspace with the preview scrolling inside it. No offsets to
   measure, but two scrollbars, and the page has a heading and a notice above
   the editor that would still scroll. Poor on a phone.
3. Pin only on desktop and leave tablet and phone alone. Less to build; the
   request said to do the responsive part properly.

## What changes

- The card is `overflow-clip`: same rounded corners, and its children can pin.
- The toolbar sits in a pinned strip painted with the page's own background
  (`.editor-bar`), so a preview scrolling past cannot show in the air around
  the bar. The strip's height is published as `--editor-bar`.
- From 768px the list sits beside the section (was 1024px) and pins under the
  toolbar. On a window too short for twelve rows it scrolls inside itself.
- The section bar pins under the toolbar at every width.
- Under 768px the list stays where it is (twelve rows cannot pin on a phone)
  and the section's name in the pinned bar is a native picker instead.
- Choosing a section while scrolled into another brings the new one's top back
  under the toolbar.
- Phone toolbar: device icons without labels, "Publish" for "Publish page",
  tighter gaps. Two rows instead of three down to 360px.
- `tall` variant: the list and the section bar pin only when the window is at
  least 640px tall, or 560px on a screen 640px or wider. A phone on its side
  and the smallest phones pin the toolbar and nothing else.

## Not in this change

- The toolbar's own behaviour on short windows (it was already pinned).
- The builder (Edit blocks), which is its own full-screen layer.
- Keyboard focus landing under a pinned bar inside a preview.

## Checked in a browser

Offsets when scrolled, toolbar strip / list / section bar:

| Window | Toolbar | List | Section bar |
|---|---|---|---|
| 1440 x 900 | 0, 68px tall | pinned at 68 | pinned at 68 |
| 1366 x 620 | 0, 68 | pinned at 68 | pinned at 68 |
| 900 x 1000 | 0, 68 | pinned at 68 | pinned at 68 |
| 390 x 800 | 0, 106 | scrolls away | pinned at 106, one row |
| 360 x 740 | 0, 106 | scrolls away | pinned at 106, one row |
| 320 x 568 | 0, 146 | scrolls away | scrolls away |
| 844 x 390 | 0, 68 | scrolls away | scrolls away |
| 1280 x 520 | 0, 68 | scrolls away | scrolls away |

No sideways scroll at any of them. Choosing a section from the pinned list at
1440 lands the panel's top at 68, flush under the toolbar; the phone picker
does the same at 106.
