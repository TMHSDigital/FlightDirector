# FlightDirector brand

FlightDirector looks like a modern operations room: dark, calm, and precise, with one color that means "someone needs to act". The brand follows the product. The app is a wall of terminal screens, and the mark is that wall.

## The mark

![The mark: a 3x2 wall of screens, four showing white terminal lines, one dark, one framed and lit in red](brand/mark.png)

A wall of six screens in a 3x2 grid:

- Four are **live**: dark displays showing white terminal lines.
- One is **off**: dark and empty.
- One, top right, is **flagged**: framed and lit in red. It is the flight that needs you.

The mark has no tagline and no lettering inside it. Next to the wordmark it forms the lockup.

| Size | Form |
| --- | --- |
| 128 px and up | Dark displays in a bezel with lit lines (the full mark). |
| 40 to 64 px | Solid blocks: white for live, red for flagged, dark for off. |
| 16 to 32 px | Solid blocks snapped to whole pixels, on a black tile. |

The tray icon is the small form without the red screen, and switches to the red one only while a flight needs you. The app icon always shows it, because it is part of the mark.

## Wordmark

**FLIGHT DIRECTOR** in Bahnschrift SemiBold, semi-condensed, all caps, with wide letter spacing (about 0.13 em), set like the signage on an ops-room wall. Bahnschrift ships with Windows 10 and 11. In running text the product is written FlightDirector, one word.

There is no tagline. Where a page needs to say what the app is, use a plain sentence ("Run many Claude Code sessions side by side on Windows...") and never a slogan.

## Color: Ops Black

| Name | Hex | Use |
| --- | --- | --- |
| Ground | `#0A0B0D` | Backgrounds, the icon tile |
| Screen | `#1B1E22` | Display glass, quiet surfaces |
| Bezel | `#2C3138` | Frames, borders, the icon tile's rim |
| Live | `#E9ECEF` | Lit content (the mark's screen lines), primary buttons |
| Text | `#F1F3F5` | The FLIGHT DIRECTOR wordmark |
| Needs you | `#FF3B30` | Only for a flight that needs you. Never decoration. |

Rules:

- Flat color only: no gradients, glows, or shadows in brand artwork.
- Red appears once, for one thing. If something else wants to be red, it is a different signal and needs a different treatment.
- In the app, primary actions are Live on dark, selection is neutral, and the status colors (working blue, done green, needs-you red) keep their meaning. Amber is for a crashed flight, for one whose turn stopped on an error (a square, so it differs by shape too), and for warnings such as overlaps and predicted conflicts, never red.

## Sizes and buttons in the app

One scale, defined in `apps/ui/src/styles/base.css` and `controls.css`. Use the tokens, not new numbers.

| What | Values |
| --- | --- |
| Space | 4, 8, 12, 16, 24 px (`--space-1` to `--space-5`) |
| Text | 16 px titles, 13 px text, 12 px small text, 11 px counts and letters (`--text-title`, `--text-base`, `--text-small`, `--text-tiny`) |
| Buttons, text boxes, menus | 28 px high; 24 px with `small`, for rows and bars. Tick boxes are 16 px |

| Button | Class | Use |
| --- | --- | --- |
| Main | `primary` | The one action a dialog or card is for |
| Plain | none | Every other action |
| Quiet | `quiet` | An action that should not stand out, such as Cancel in a row |
| Link | `link-button` | An action inside a line of text |
| Either-or | `fieldset.seg` | A choice of one: joined, with a line under the current part |

A dialog's main action is at the bottom right with Cancel beside it (`dialog-actions`). Close at the top right is for a dialog with nothing to confirm.

## Files

| File | What it is |
| --- | --- |
| `docs/brand/mark.svg`, `mark.png`, `mark-1024x528.png` | The mark on a transparent ground (the last at twice the size, for sharp scaling) |
| `docs/brand/lockup.svg`, `lockup.png` | Mark and wordmark side by side |
| `docs/brand/banner-dark.svg`, `banner-dark.png`, `banner-light.svg`, `banner-light.png` | The README banner on a transparent ground: light text for a dark page, Ops Black text for a light one |
| `docs/brand/social-preview.svg`, `social-preview.png` | The social card (1280x640): the lockup over the board, with one flight that needs you in red, for the website and GitHub's social preview |
| `apps/desktop/assets/` | App, installer, and tray icons |

Everything is drawn in code, so it stays consistent and can be regenerated:

```powershell
pnpm icons   # app, installer, and tray icons (scripts/make-icons.mjs, no fonts needed)
pnpm brand   # mark, lockup, banner, social card (scripts/brand.mjs; renders with Electron, needs Windows for Bahnschrift)
```

Change the design in those scripts, never by editing the output files, and commit the results.
