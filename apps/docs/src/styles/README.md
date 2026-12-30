# Site style ownership

All routes (home, documentation, examples, playground; English and Korean) load
`site.css`. `SiteHead.astro` loads it for standalone Astro pages; Starlight loads
that same entry through `customCss`. Do not import `home.css` to initialize another
page. Page CSS owns layout and explicitly scoped presentation only.

| Owner | Responsibility |
| --- | --- |
| `layer-order.css` | Declares framework reset → `site-base` → component/utility precedence before Starlight or preview styles load. |
| `global.css` | Tailwind generation and the official shadcn neutral palette/utility mapping. |
| `site-theme.css` | Site font stacks, heading/body/code tokens, layout tokens, palette aliases and syntax colors. |
| `site-base.css` | Root/body inheritance, font smoothing, text sizing, Korean wrapping, heading defaults, form inheritance, code font, focus and shared navigation typography. |
| `docs.css` | Maps Starlight variables to site tokens; documentation frame, prose spacing and table/details layout. |
| `header.css`, `home.css`, `examples.css`, `playground-layout.css` | Their own layouts. Home display headings are limited to hero/section headings, never all headings under body. |
| `demo-workbench.css` | Component example tabs and toolbar. |
| `component-demo-theme.css` | Preserves original library preview theme defaults, including portals. |
| `scroll-regions.css`, `motion.css` | Shared ScrollArea host sizing and motion/reduced-motion behavior. |

The `site-base` cascade layer comes after Starlight and Tailwind resets and before
component utilities. Never fix page inheritance differences with blanket
`!important`, vendor edits, or a per-page copy of the typography reset. Components
may intentionally set their own size/weight/line height. Home display typography,
compact toolbar titles and monospace code are explicit roles, not alternate page
baselines. Korean uses `keep-all`, English uses `normal`; both share all other
body defaults. Portals inherit directly from this same body baseline.

`json-editor.ts` applies the common code tokens through CodeMirror's theme API.
Astro's Expressive Code configuration and static JSON blocks use these same font,
size, line-height and syntax-color tokens. Do not redefine editor typography in
page CSS. Static `/fonts/site-fonts.css` remains outside Vite-injected CSS to avoid
font-face replacement during hydration/navigation.

The pinned official `components/ui` source and generated runtime preview CSS are
not site reset owners; preserve their source. Generated `*.generated.css` files
are build outputs and are not edited manually.

Verification: `verify-site-inheritance.mjs` compares root/body, actual shared
header controls, native text/form defaults, mobile portals and code editors over
six page kinds × two languages × three widths × two themes (72 cases).
`verify-shared-sidebar.mjs`, `verify-sidebar-scrollarea.mjs`,
`verify-font-navigation.mjs`, `verify-scroll-regions.mjs`, and
`verify-scroll-overlays.mjs` cover the affected interaction boundaries.

## Recognizable links and controls

Markdown links get a resting underline from `docs.css`. Use ordinary Markdown for
prose, including linked code and table cells. Use a native anchor with
`class="doc-example-action"` only for a standalone example action that needs an
arrow and a larger touch target. Underline only the label. Keep the arrow
inside the same link and outside the underline, including on hover and focus.
Keep the class on the action when columns move.
Home, examples, Playground, search and navigation own their local cues. Keep
these rules out of runtime mounts, detached product overlays and editors.

Section links keep Starlight’s icon and hit area. Keep the icon visible before
hover and at full opacity on heading hover or link focus. Check the icon
separately from prose underlines and follow it to the adjacent heading ID.

After building, run `node apps/docs/scripts/verify-docs-site.mjs` to inventory
static controls and validate destinations. The inventory keeps inert templates
separate. A static row alone carries no visual verdict.

Run `node apps/docs/scripts/verify-site-previews.mjs` with `DOCS_ORIGIN`
serving that build. The desktop sweep discovers built English and Korean
Markdown pages, loads their HTML and styles, and checks resting prose links
and one visible copy button per Expressive Code block. Keep copy buttons
visible before hover. Place them at the right of terminal and file headers
and keep the default vertical padding around the code. Only blocks without
a header reserve space above the first line to prevent overlap when scrolling.
Check both ends of the scroll area after hydration. Underline enabled
example jumps to the editor and leave plain descriptions beside Reference
links unmarked. Keep closed disclosure content out of the resting link count.
The sweep skips external scripts, images and fonts. Separate hydrated checks
cover representative controls, keyboard and touch, including a single
tap after the mobile docs menu initializes.

Use the commands in [the app guide](../../README.md) for the
additional search, sidebar, inheritance and UI checks. Set `SITE_UI_ORIGIN` to
the same preview URL for the UI matrix.

For handoff, set `AFFORDANCE_DIR` to a fresh local evidence folder outside the
served build before running the inventory, preview suite and
`node apps/docs/scripts/verify-affordances.mjs`. The last command captures both
themes and widths in each language and exercises temporary failures in isolated
browser pages. These controls remove underlines on the Core page, hide and
remove Quickstart copy buttons, move a copy button out of its header, collapse
spacing in a headerless block, underline plain table cells, remove the editor
jump underline and delay the mobile menu script by 1.1 seconds.
Compare screenshots and the per-locale observation logs with the
baseline. Match by route, owner, region, role, label and destination. Ordinals
distinguish repeated occurrences within that group. Leave ambiguous remounts
unverified. Review uncovered roles before extending the representative set.

The preview suite also validates live controls when no evidence directory is set.
The HTML scanner and browser use the same role classifier. Account for a new
focusable element by its semantics and check it in its visible state. Do not
use its URL to infer whether a text link needs an action target. The schema and
Query examples are checked by their row and accessible names.

Use separate evidence directories for each build. A failing reading check
still captures the five indexes for that language, theme and viewport. Later
interaction checks in that combination run only when the reading checks pass.
The observation logs flag repeated or remounted identities as ambiguous.
Compare only unique matches with the same ordinal. Keep observations from
temporary failure controls out of the inventory.

For a required link, scope the selector to its purpose (for example, the
integration section or the examples heading). Require exactly one live match
and keep repeated or replaced identities ambiguous for the document lifetime.
Bulk prose checks still accept multiple links. Inspect the DSL index and
Queries page before opening overlays. An `aria-hidden` ancestor alone does
not prevent a visible control from receiving input.

In the browser, verify the current header link against an unmarked peer.
Check the paint of the cue itself as well as the visibility of its host,
including inline code, focus outlines, search selection and action arrows.
Touch checks use Chromium with touch enabled and a coarse primary pointer.
