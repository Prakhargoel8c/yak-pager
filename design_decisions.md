Editor Pagination — Design Decisions

---

# 1. Pagination is not part of the CRDT

Page breaks are computed locally and rendered as ProseMirror decorations. They never enter the `Y.Doc`.

**Why?**

It is not technically impossible to put break positions within a CRDT. But then conflict resolution becomes tricky. There is no inherently “correct” global page break. They may vary depending on font size, browser engines, and differences in rendering stacks.

It does mean that the document might look different in different systems, but that only remains within the browser. The exported content anyways is not guaranteed to match with the live pagination state. (See point 2).

**What remains in the CRDT:**

- Explicit page breaks (user pressed ctrl-enter)
- Page metadata - margins, header/footer content etc.

**What is local-only:**

- Computed break positions
- Measured block heights.

**Consequences:**

- **No reflow churn.** Typing on page 1 of a 40-page document generates one character insert, not costly DOM operations all throughout the document.
- **Cursors survive.** Content is never deleted-and-reinserted to move between pages, so Yjs Item IDs stay stable and collaborative cursors keep resolving.

---

# 2. No export parity requirement

No point trying to have a 1-1 parity with docx/odt. It’s the same in Google docs as well. I have tested it and the exported docx/odt varies in where the page breaks are generated.

That also makes sense, because Word and LibreOffice have their own rendering engines which run during *file open time*. It is not metadata that you can embed in the file content itself. 

**Alternatives considered:** Run a wasm build of Libreoffice within the browser. But that’s too costly. There’s only one player in the market - ZetaOffice and that doesn’t even work properly. It’s not worth a path going down.

**What we optimize for instead:** live pagination that is correct, fast, and consistent across *our own* clients — plus a print preview that reflects it accurately.

**Caveat**: there are indeed concepts like `w:br w:type="page"` in docx, `fo:break-before` in odt. But it’s not really a solution. Because the downloaded document will never reflow. Those page breaks will become static. It’s only a solution if the downloaded document is meant to be fully static and never edited, which does not sound like a good solution.

---

# 3. Content never moves between pages

There is no page container to move a paragraph between. The document stays a flat list of blocks. Only break positions change.

**Reflow = recomputing break positions, not moving nodes.**

Given blocks `[H, A, B, C, T, D]` and a break currently before `T`:

```
Solve:   accumulate heights → first overflow marks the break
Render:  Decoration.widget(pos, <page gap>)          ← real DOM, contenteditable=false
         Decoration.node(pos, { margin-top: Npx })   ← attribute write on existing node
```

before:  [H, A, B, C, ←break→ T(table), D]   table had the mark
after:   [H, A, B, ←break→ C, T(table), D]   C's <p> has the mark

When B grows and the break moves earlier, the complete set of DOM operations is:

1. B's `<p>` — text updated (the actual edit)
2. C's `<p>` — `setAttribute` class + style
3. `<table>` — `removeAttribute` class + style
4. Gap widget — `insertBefore` to its new position (keyed, so reused not recreated)

No element created or destroyed. No subtree reparented. The `<table>` keeps its identity, children, scroll position, and any focus inside it.

**The page look is CSS.** A fixed-width white column with a shadow.

**The push lives in the widget, not on the block.** The gap widget's box is the whole inter-page space: the band plus a `--push` CSS variable set to the ragged space left above, and its children sit at fixed offsets below that, so a pooled element's internals never change when its break moves. A node decoration with a `margin-top` style was tried and rejected: prosemirror-view reconciles attribute mutations on block descs by marking them dirty and rebuilding their elements, which quietly broke the no-churn rule. Widgets are exempt (`ignoreMutation`), so every layout write goes through the widget. A moved widget is detached from its old position before ProseMirror re-inserts it: left attached, `renderDescs` would walk its DOM cursor to the old position by removing and re-inserting every block in between.

---

# 4. Alignment lives in the document

Left, center, right, and justified are authorial intent, so alignment is a node attribute on paragraphs and headings — one real transaction with steps, undoable and serialized like any mark, rendered as a `text-align` inline style only when it is not the default. The toolbar's alignment control changes that attr; it never touches CSS classes or plugin state, and it sets the attr per block rather than one blanket `setBlockType`, which would convert a heading inside the selection into a paragraph.

Justification costs pagination nothing: it stretches spaces without changing which words share a line, so measured line boundaries and block heights are identical to the ragged-right case, and the solver sees the same numbers. The one interaction — a justified paragraph split across a page boundary — was already verified in the spike (point 3: justify holds across the floated gap widget) and is now checked by the e2e suite on every run: every line but the last must sit flush at the right margin, including the lines on both sides of the widget.

---

# 5. Measuring text with Pretext

MEASURE for paragraphs and headings uses [Pretext](https://github.com/chenglou/pretext), which computes line breaks and widths from the text and its marks using Canvas measurement and the browser engine's own line-break rules. Everything else (pageBreak, horizontal rules, and any block with inline content other than text and hard breaks) still measures from the DOM. `?measure=dom` (or `measurer: "dom"` on the plugin) measures everything from the DOM, as before.

**Why:** the DOM path reads a Range rect for every word of every changed paragraph. Pretext needs one layout read per pass (the editor's content width); the rest is arithmetic over cached widths. It is also idempotent without the widget subtraction in `measure.ts`, because it never sees the widget.

**What it models** (`src/pretextMeasure.ts`, with block styles from `src/typography.ts`, the table the editor's CSS is generated from): the editor font (read from the editor, so a Kruti Dev document measures in Kruti Dev), block sizes and unitless line-heights (block spacing is margins, which the solver adds: point 8); `strong` as `font-weight: bolder`, `em`, the `fontSize` and `fontFamily` marks; `white-space: pre-wrap`; hard breaks, including the extra line a trailing one gets. Line heights follow CSS: each run's inline box sits on the baseline by its font's ascent and descent, and a line spans from the highest top to the lowest bottom, the block's strut included. A line mixing two fonts (Kruti Dev and Georgia) is therefore taller than either alone. Each font and size is probed once from a hidden element, which also picks up WebKit's whole-pixel line heights.

**Kruti Dev.** Hindi documents can use Kruti Dev 010, the legacy font Indian courts type in. It is not a Unicode font: it draws Devanagari at Latin code points ("fd" is कि), so a user types ASCII on a Kruti keyboard layout and the editor stores and measures that ASCII in the Kruti Dev font. `src/kruti.ts` converts the Unicode Hindi seed to this encoding; Latin words keep Georgia through a `fontFamily` mark.

**Fonts.** A document records its base font in the doc node's `font` attr (Georgia, Kruti Dev, or Gayathri for Malayalam), and the editor applies it as its font-family; a run in another font carries a `fontFamily` mark. The mark is inclusive, as in a word processor: typing on from a run keeps its font. The toolbar's font dropdown reads the font at the cursor from the content (the mark, else the doc's font; "Mixed fonts" over a selection that spans several) and sets it on the selection, or on what is typed next; choosing the doc's own font removes the mark. `?lang=mixed` is an English document with Hindi paragraphs and phrases in Kruti Dev. Spellcheck and autocorrect are off in a Kruti Dev document. `pretext-compare` checks the Kruti seed and live Kruti typing against the browser, and judges split tops against the browser's own layout (a cloned paragraph cut at the split), since the DOM path's half-leading assumption is off on mixed-font lines.

**How it was checked:** `npm run pretext-compare` measures every block both ways in Chrome. On the seed plus a set of stress blocks (long words, a URL, hard breaks, an empty paragraph, mixed font sizes, marks in headings, justified text), every height matches to 0.5px and every DOM split candidate is found by Pretext at the same position. The e2e suite gives the same results in both modes (`E2E_QUERY=?measure=dom` for the DOM path), landing checks included. Two differences remain, and in both the DOM path is the inexact side:

- Pretext finds line starts inside a whitespace-free token: after a hyphen (`non-|empty`, `re-|inserted`) or inside a long word or URL. The DOM path groups words with `/\S+/`, so it never sees those lines as split candidates.
- On a line with a larger font, Pretext puts the line-box top 2–3px lower than the DOM path, which assumes every line has the first line's half-leading (the "off by the extra leading" noted above).

**Caveats:** heights are only as right as the model in `pretextMeasure.ts`. Pretext doesn't model `font-variant-ligatures: none`, which the editor sets. No height differed on text with words like "first" and "fit", but that wasn't checked separately, and a font with more ligatures could wrap differently. The column's width is read from the editor, not computed from constants; on A4 at 1in margins it is the 602px `layout.ts` gives.

---

# 6. Tables are HTML tables, paginated row by row

The schema follows TipTap's table extension (`table` > `tableRow` > `tableCell` | `tableHeader`, cells hold blocks, cell attrs `colspan`, `rowspan`, `colwidth`), built with `prosemirror-tables`' `tableNodes`, so it can move into a TipTap editor as is. Editing (cell selection, Tab between cells, column resizing) is `prosemirror-tables` unchanged; the toolbar's "Insert table" adds a 3 × 3 table with a header row. `?lang=table` is the English seed with three tables.

**Rows are units.** `units.ts` places a table row by row (each `atomic`), so a page may end between two rows, never inside one. The first row's unit starts at the table, so a break before it is an ordinary break before the table. A table with a rowspan moves whole for now.

**Measuring a row with Pretext.** A row is as tall as its tallest cell: the cell's blocks stacked at the cell's content width, plus padding and border. That only holds with a few rules, all in `typography.ts` and `tables.ts`:

- `table-layout: fixed` with a `<colgroup>` of whole-pixel widths. A resized column keeps its `colwidth`; the others share the rest of the column, rounded down, the last taking the remainder. The CSS computes the same numbers from `--content-w` (`round(down, …)`), so a margin change needs no JS. Auto layout sizes columns from content, which Pretext can't predict.
- Separate borders (`border-spacing: 0`): every cell draws its right and bottom border, first-column cells their left, the table its top. Each row's height is then independent of where it sits, and the table's top border and the space below it are the first and last rows' `extra`, added by the pass outside the measure cache.
- Blocks in a cell have no margin unless they set their own space before or after; `vertical-align: top`; header cells are bold, which the cell style tells Pretext.

**The gap between two rows is a row.** The pooled widget for a break before a row is a `<tr>` with one cell spanning every column, placed in the `<tbody>` by the same `Decoration.widget`; its height is band + push like the block widget's. The row after it lands on the next page's content start, and an inset shadow draws its top border there. Print (`cutter.ts`) cuts the table into one table per page with the same rows.

**Why not CSS grid.** Measured by `tests/table-spike.mjs`, which renders every table of `?lang=table` (32 rows: multi-line and uneven cells, a Kruti Dev cell, a Unicode Hindi cell, a colspan, resized columns) and a table in the Kruti Dev document each way, and compares each row with the Pretext prediction:

| rendering | rows off by ≥ 0.5px | a 200px gap before a row |
| --- | --- | --- |
| `<table>`, fixed layout, separate borders | 0 / 35 | exact; nothing else moves |
| `<table>`, `border-collapse: collapse` | 0 / 35 | lands, but rows below move 199.5px and row heights change: the gap row takes half the shared border |
| `<table>`, auto layout | 29 / 35, worst 168px | — |
| CSS grid, `display: contents` rows | 0 / 35 | exact |

Grid predicts as well as a fixed table and takes a gap just as cleanly, so the choice came down to editing. `prosemirror-tables` assumes table DOM: in the live editor as a grid, cell selection still works, but dragging a column edge changes nothing on screen — the resize preview writes `<col>` widths, which a grid ignores — and after the drag the doc holds the new `colwidth` while the grid keeps its old track. A grid would need its own column templates, resize preview, `grid-column`/`grid-row` spans for colspan and rowspan, and it drops table semantics for assistive technology. The table needs none of that.

**Open:** a row taller than a page is placed alone and overflows it (it needs splitting at line boundaries across its cells); rowspans move the table whole; the header row isn't repeated on the next page (feasible either way: the gap row can carry a copy of the header in a nested table with the same colgroup, and the solver adds its height to the next page); a column being dragged reflows its rows, but pagination follows only when the drag commits.

---

# 7. Lists are walked into, not placed whole

The schema follows TipTap's list extensions: `bulletList` and `orderedList` (attr `start`) hold `listItem`s, whose content is `paragraph block*`. Editing is `prosemirror-schema-list`: Enter splits an item, Tab and Shift-Tab sink and lift it (in a table cell they still move between cells), `- ` and `1. ` start a list, and the toolbar's two list buttons wrap, switch or lift. `?lang=list` is the English seed as lists four levels deep; the Kruti Dev document carries a three-level list.

**Every block in a list is a unit.** `units.ts` walks into lists, so a paragraph four levels deep is a splittable unit like any other: Pretext measures it at the column width less `LIST.indent` (24px, a whole number like the table columns) per level, and it breaks at a line boundary. A list adds no height of its own: lists and items have no margin, padding or border (`typography.ts`), the marker sits outside in the indent, and the space between items is the paragraphs' own margins, collapsing through the items (point 8). A block that is an item's first content starts its unit at the item, and an item's list's first at the list, so a break before it falls before the item (or list): an item is never separated from its marker. The pass re-measures a block whose indent changed even when its node didn't (sinking an item can keep the paragraph's node).

The gap widget is the same pooled element, wherever the break falls: between items it is a block inside the `<ul>`/`<ol>`, inside a paragraph it is the float. Its page rule and number slots are placed sideways from the editor's box, not from the gap's (section 10), so they sit at the sheet's edges and over the text column however deep the break is.

**Print** slices the document between breaks (`doc.slice`, with parents), so every list, item and paragraph a cut runs through is closed on one page and reopened on the next at the same depth. A reopened ordered list gets `start` = its start + the index of its first item there; an item cut in two hides its marker on the second page (`li-continued`), so numbers carry on and are never repeated.

**Lists in table cells** make that row fall back to the DOM measurer (cells are measured block by block, and a list isn't modeled there). **Tables in list items** move whole, measured from the DOM.

**Open:** a list nested in a table cell isn't Pretext-measured; a heading or rule in an item is atomic like at top level.

---

# 8. Block spacing is collapsing margins

The product editor renders space before and after a block as `margin-top` and `margin-bottom`, and adjacent margins collapse: between two blocks the larger shows, not the sum. The prototype does the same, for the style table's defaults and the `spaceBefore` / `spaceAfter` attrs.

**A measurement is the block's box.** Pretext and the DOM measurer both return the height without margins, so a cached height depends on the block alone. Each unit carries `before` and `after` (from `blockStyle`, read on every pass, never cached), and the solver puts `max(previous.after, next.before)` between two blocks as it stacks them.

**At a page boundary** the DOM decides the rules, and the solver follows:

- The first block on a page after a break has no `before`, as in Word at an automatic page break: its box starts at the page's content top. The gap widget has height, so the margin would not collapse away by itself; the generated CSS removes it: the element after a block gap, and the first block of the lists and items that start there (a `:first-child` chain through `ul`, `ol` and `li`), get `margin-top: 0`. The solver gives the first block placed on a page after a break no lead. The rule is structural (a sibling selector on the widget), so when a break moves the block gets its margin back with no write to it. A forced break is treated the same.
- Page 1's first block keeps its `before`: no gap precedes it, and `.ProseMirror` is `display: flow-root`, so the margin stays inside.
- The last block's `after` is dropped. Left alone it would sit between the block and the gap and push the gap (and the next page) down, so the generated CSS removes it: the element before a block gap, and the last block of the lists and items that end there (a `:last-child` chain through `ul`, `ol` and `li` only, never into a table), get `margin-bottom: 0`. The solver never counts a trailing `after`: it cannot cause a break, and `remaining` runs from the block's box.
- A gap inside a paragraph is a float between two lines and a gap between two rows is a row: no margin touches either. The carried lines of a split paragraph get no `before`.

**Where margins do not simply collapse between siblings:**

- Lists: `ul`, `ol` and `li` have no margin, padding or border, so the browser collapses a block's margins through them. The space between any two consecutive units is then the same `max`, whatever the nesting; the model is the browser's, and nothing list-specific is needed.
- Table cells keep margins inside: the first block's `before` and the last's `after` stay whole within the cell, and blocks in one cell collapse between themselves. `measureRows` adds exactly that. Blocks in a cell have no default margins, so this only shows with explicit attrs.
- Tables, rules and page-break markers have no margins: a table's top border and tail, and a rule's padding, are part of their boxes as before.

**Checked** by `pretext-compare` (every gap lands on its page start in every sample at every margin preset; a whole-document run with space before 24 and after 12 and two blocks in one cell) and `tests/spacing.test.ts`.

**Print** follows the same rule: the first element of every sheet after the first drops its top margin through the same chain, so a paragraph cut across pages no longer repeats its space before.

**Lists nest at most five levels** (`LIST_DEPTH` in `typography.ts`): the generated list rules reach that deep and no deeper.

---

# 9. Print is the document cut at the layout's breaks

There is one print path. The document is cut at the live layout's breaks (`cutter.ts`) into one `<section class="sheet">` per page, a fixed A4 box (794 × 1123px) whose padding is the page margins plus the page number's band; `@page` is A4 with no margin, and every sheet but the last ends with a forced break. The preview's own document is what prints, so preview and printout are the same rendering, and the print engine never chooses where a page ends: a sheet holds exactly what the editor shows on that page, at the same offsets.

**What a cut needs so the sheet renders like the page:**

- A node the cut runs through is closed on one sheet and reopened on the next (sections 6 and 7): an item open at the start of a sheet hides its marker, whether the cut fell inside one of its blocks or between two of them; a table open there draws its top line on its first row.
- The first block of every sheet after the first has no space before (section 8). The space after the last block needs no rule: the sheet's height is fixed.
- The last line before a cut inside a paragraph is an interior line in the editor. In print the first half ends there, so a zero-height, full-width filler follows it (`.cut-here`): the line wraps as it does on screen, which keeps it justified and lets its trailing space hang. `text-align-last` would also stretch every line that ends in a hard break. The paragraph's lines sit in a span that carries its line height, so the filler line has none.
- An empty paragraph, and one that ends in a hard break, get the trailing `<br>` ProseMirror gives them in the editor, or they would lose a line.
- A list item has no line height of its own and every block sets its own (`typography.ts`, editor and print alike): the marker takes the item's line height, and one taller than the block's first line (a paragraph at line height 1 in an item at 1.5) pushed the block down 4px, which neither Pretext nor the solver counted.
- The page number is drawn by CSS from `data-num` in its reserved band, as in the editor (section 10): it is never text in the document, and cannot be selected.
- The sheet is `display: flow-root`, like the editor: with a top margin of 0 and no header band, page 1's first block would otherwise push its space before out through the sheet's top.

**Paper is A4, and the sheet is a whole number of pixels.** A4 is 793.7 × 1122.5px; the sheet is 794 × 1123 so that every column width is whole (602, 698, 650 and 410px at the four margin presets) and Pretext wraps where the browser does. Chrome's A4 page is 1122.56px tall (it writes the PDF's MediaBox as 594.96 × 841.92pt, whole 300dpi dots), so a 1123px sheet is 0.44px taller than its paper. Left alone, anything that reaches the sheet's last pixel, and even the last block's unused bottom margin, is carried to an extra page. In print media a sheet is therefore 1122px tall with `overflow: hidden`: a box that clips is never broken across pages, and it is shorter than the paper whichever way the page size is rounded. The pixel row it clips is past the paper's edge anyway. The sheet is also 0.7px wider than the paper; nothing breaks sideways, the last 0.7px of the right margin is off the paper. A sheet that grows (below) is not clipped.

**A page the editor overfills** (a row, or a group of merged rows, taller than a page: the only blocks that cannot be split) has no break to cut at. Its sheet grows instead of running over the next one, and prints on as many sheets of paper as it needs, each with the page margins (`box-decoration-break: clone`); where it goes from one sheet of paper to the next is the print engine's choice, the only place it has one. With numbers at the bottom it carries one, at its end; at the top, one at its start.

**Checked** by `tests/print-check.mjs`, which every browser suite runs on every state it reaches (after each step in `e2e`, at each `report` in `pretext-compare`, and across samples, margin presets, edits and built documents in `npm run print`): sheet count, the words of every page and where each one sits (to 0.5px, against the live DOM, not the cutter), block boxes and table cells, markers and numbering, continued tables, page numbers and their bands, and the page count and page size of the PDF Chrome prints from the preview's document. `npm run print` also prints a sheet filled to its last pixel with no top or bottom margin. Unit tests cut every layout they compute (`tests/setup-print.ts`).

**Open:** paper is A4 only (`SHEET_W`/`SHEET_H` in `layout.ts`); custom margins in steps of 0.05in give a fractional column; headers and footers with content of their own; row splitting, which would remove the overfull page.

---

# 10. Page numbers take a band out of the text area

The setting is the product's `PageNumberLayout` (`show`, `showCount`, `showOnFirstPage`, `position`, `alignment`), stored as the doc's `pageNumber` attr like `margins`: one undoable step, off by default. `pageGeometry` turns it into a `header` or a `footer` of 30px (`PAGE_NUMBER_BAND`), never both, on every page including page 1 when page 1 shows no number; `contentH` is shorter by it and the inter-page `band` taller by it, so pages stay `SHEET_H + DESK_GAP` apart and the solver needs no change. Position alone moves breaks: top and bottom give the same ones, and alignment, the count and the first-page rule give none. Any change to the attr runs a full pass, like a margin change.

**Where each number is drawn in the editor.** Every number is generated content (`::after`), never text, so it is not selected, copied, or in the document or its history.

- The gap between pages k and k+1 holds two slots: the footer of page k and the header of page k+1. Their `data-num` is set once when the pooled element is made and never changes, because pooled gap i is always the gap after page i+1. CSS shows one slot or the other from `data-pn` on the stack.
- Page 1's header and the last page's footer have no gap beside them. They are the stack's `::before` and `::after`: no elements at all. The header sits at the top margin; the footer at `--last-footer`, the flow y where the last page's text area ends.
- The slots are absolutely positioned with no `top`, so each starts where its gap starts and is moved down by a margin (`--push`, plus the rest of the band for a header); sideways they are placed from the editor's box (`left: var(--margin-left)`, `width: var(--content-w)`). The gap itself is no longer positioned. A gap inside a list, a float inside a paragraph and a row inside a centred table all draw the number over the text column, and the dashed rule from sheet edge to sheet edge, with no per-gap inset.

**What a reflow costs.** Nothing new per gap: a moved break is still one `insertBefore` and one `--push`. When the page count changes, the stack gets `data-pages` (the last page's own number, and the "only one page" case of the first-page rule) and `--last-footer`; with "k of N" it also gets `--page-count`, a string every label reads through `content: attr(data-num) " of " var(--page-count)`. So N reaches every label with one write and no gap is touched. A custom property on the stack is inherited, so the browser recomputes style for the editor's subtree on that write; it happens only when the count changes, and only with the count shown.

**Print** draws the same band: the sheet's padding is margin plus band, and a `.page-num` in it carries the label in `data-num`. The look (`PAGE_NUMBER_LOOK` in `layout.ts`: an 11px sans-serif line centred in the 30px band) is one string used by both.

**Checked** by the print check on every state every browser suite reaches (the label each page should read, once in the editor and once on the sheet, at the same place to 0.5px and in the band, drawn alike, over no word, no block of either side in the band), by `npm run print` for every position × alignment × count × first-page combination on four samples at three margin sets, one with no top or bottom margin, and by `tests/pageNumber.test.ts`.

**Open:** the band is a constant; the number's font is the UI's, not the document's; a page the editor overfills shows its footer after its content, where the sheet grows to; `MIN_CONTENT_IN` is checked against the margins alone, so the smallest text area with a band is 66px.

---

# Open Questions

## How to split paragraphs

So far, we haven't brought up splitting nodes. In the above design, a paragraph that does not fit on a page is pushed whole to the next page. This creates "ragged bottoms", but keeps the logic simple. However, it is not the right user experience because a user will suddenly notice the whole paragraph shifting to the next page.

But at the same time, we cannot split the paragraph nodes. That would put pagination into the document: it would enter history, so Ctrl+Z would fight the reflow, and every keystroke near a page boundary would rewrite document structure. It also breaks rule 1 (no page nodes in the doc).

One proposal is to keep the paragraph as one document node and place the gap widget *between two words* inside it, so the first lines fill the current page and the rest flows onto the next. Then the question becomes of how to exactly render this gap widget inside a paragraph correctly.

The following are two proposals:

- **`display: inline-block; width: 100%`** — simple, but wrong by a few pixels. Every text line behaves as if it held an invisible zero-width character as tall as the paragraph's line-height, and an empty inline-block aligns its bottom edge to the text baseline. So the line box becomes widget height plus that extra leading, and the words after the widget land too low. The error depends on font metrics (it changes with font-size marks) and it accumulates into every break inside a paragraph.
- **`float: left; clear: both; width: 100%`** — floats are ignored by baseline layout, and a cleared line must start below the float's bottom edge. No baseline math, no extra leading: the inserted space is the widget's height, exactly like the block-level case. The price is float quirks (interaction with `text-align: justify`, and the paragraph box growing correctly around a cleared float).

Needs to be verified practically.

**Verified (spike): the float approach is pixel-exact.** The spike (a standalone page placing real spacers at measured line boundaries in the paper geometry; no longer in the repo, the e2e suite's landing checks carry the assertion) measured in Chrome:

- The float's box bottom lands on the next page's content start to 0.00px in every scenario: plain text, `text-align: justify`, mixed font sizes, and one paragraph spanning three pages (two spacers). The first carried word sits a half-leading (3px) below the page start, which is the exact same place a fresh paragraph starting that page puts its first word — so a split paragraph looks identical to a block-level break.
- Nothing above the split moves and nothing re-wraps. Line-by-line word sequences are identical before and after insertion, horizontal positions are unchanged, and justify holds across the spacer (split lines do not go ragged).
- The paragraph box grows around the float, the flow height grows by exactly the spacer heights, and the next block stacks flush after the paragraph.
- The inline-block variant fails by +10px, exactly as the strut analysis predicted: its own box lands correctly, but the word after it overshoots because the line box grows by the paragraph's line-height. This rules it out.

One measurement subtlety the spike settled: "landing" must be asserted on the spacer's box bottom (which is the carried line's line-box top), not on the word's em-box top. The em-box sits a constant half-leading lower on both sides of the break, so it cancels out.

**Implemented.** Paragraphs now split at line boundaries. The pipeline:

- **MEASURE** (`measureSplitCandidates` in `src/measure.ts`) walks a paragraph's words with Ranges, groups them into visual lines, and reports one candidate per line after the first: the line's first word and the height from the paragraph's top to that line's line-box top (the quantity the float aligns to, per the spike). A paragraph that already contains its gap widget is measured with the widget's space subtracted from its height and from the lines below it, so re-measuring a split paragraph reproduces the same numbers — reflow stays idempotent.
- **SOLVE** (`src/solver.ts`) keeps as many lines as fit and breaks before the first line that would cross the page bottom; the remainder continues on the next page and may split again, so a paragraph taller than a page spans several pages. Widow/orphan minimums (`MIN_KEPT_LINES` and `MIN_CARRIED_LINES` in `solver.ts`, both 1: at least one line stays and one moves) bound every split; when they cannot be satisfied, the paragraph falls back to being pushed whole, as do all atomic blocks.
- **DECORATE** places the same pooled widget at an inline position between two words (`#paper .ProseMirror p .page-gap { float: left; clear: both; width: 100%; }`). `marks: []` keeps it from inheriting the marks of the text before it.

Two bugs the e2e suite caught during implementation, worth remembering:

- **Split positions must be cached node-local.** The measure cache is keyed by node identity, and an insertion elsewhere in the document preserves the node while shifting its doc positions. Caching absolute positions therefore served stale positions on cache hits, and the widget rendered a line or two away from where the solver's heights said it should be. Candidates are now cached as offsets from the paragraph's content start and made absolute against the current offset at each pass.
- **The e2e state lookup was vacuously passing.** `p.getState?.(p.key ?? "pagination")` passes a key where ProseMirror expects an editor state, so it always returned undefined and the old placement check passed against an empty list. `window.__pager` now exposes the plugin key and the tests read state through it.
- **A stranded widget must not be subtracted.** Deleting everything after a widget inside a straddling paragraph leaves its float anchored at the paragraph's end with no line below it, overhanging the paragraph's rect. The DOM measurer subtracted the widget's box from a rect that never contained it, measuring the paragraph about a band shorter than it is, and the solve pulled later blocks up across page boundaries. Only widget rects contained in the block's rect are subtracted now.
- **A mark change dirties nothing by itself.** Adding or removing a mark (and setting a node attribute) maps no positions, so `tr.changedRange()` is null and the pass never ran; a paragraph made larger near a page's bottom overflowed into the gap until something else triggered a pass. The plugin widens the dirty range by the from/to of every step with an empty map.

The e2e suite verifies the feature end to end: at least one break is inline, every widget sits immediately before its break's content (block or word), and every widget's box bottom lands within 0.5px of the next page's content start — including after typing inside a paragraph that straddles a boundary, where the reflow performs only pooled-widget reuse (insertBefore, text re-splits, `--push` writes).

---
