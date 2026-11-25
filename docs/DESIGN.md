# SafarLink design system

Bold, animated and easy to read. Pure white and pure black surfaces, one confident accent, and an app that changes colour with the rider's mode.

## 1. Palette and vibes

All colours are CSS variables in `client/src/index.css`, exposed as Tailwind utilities. **Components must use only the semantic tokens below; never hex codes, Tailwind palette colours or `dark:` colour variants.** The theme class and the vibe attribute swap every value, so every screen follows automatically.

| Look | How it's set | Ground | Accent |
|---|---|---|---|
| Light | `html.light` | white `#FFFFFF` | electric blue `#2F5BFF` |
| Dark | `html.dark` | black `#000000` | electric blue `#3D68FF` |
| Women mode | `html[data-vibe="women"]` (light or dark) | pink-tinted white / near-black | pink `#DB2777` / `#F472B6` |
| Driver mode | `html[data-vibe="driver"]` (light or dark) | yellow-tinted white / near-black | yellow `#FACC15` with dark text |

- Driver mode wins when both are on. Both are saved per device (`hooks/useWomenOnly.ts`: `useWomenOnly`, `useDriverMode`) and applied by `<VibeSync />`.
- Preview any look without saving: `?theme=dark&vibe=women` in the URL.
- Scoped previews: wrap an element in `.vibe-women` or `.vibe-driver` to render it in that palette regardless of the page's mode.
- `--accent` is the fill colour; `text-accent` automatically uses `--accent-text`, the readable variant (yellow needs dark text on light grounds).

| Token (Tailwind) | Use |
|---|---|
| `bg-ground` | page background |
| `bg-panel` | section bands and tonal panels |
| `bg-raised` | cards, inputs, popovers |
| `bg-control` / `hover:bg-control-hover` | secondary buttons, chips |
| `border-line` / `border-rule` | card edges / dividers |
| `text-ink` / `text-muted` / `text-faint` | text, secondary text, placeholders |
| `bg-accent` `text-on-accent` `text-accent` `bg-accent-soft` | primary actions, links, selected states |
| `metro` `bus` `auto` `walk` | travel modes only (metro teal, PMPML bus vermilion, auto amber) |
| `ok` `warn` `danger` (+ `-soft`) | status |
| `var(--shadow-card)` | soft card elevation in light mode (none in dark, where borders separate) |

## 2. Type

One family: **Plus Jakarta Sans** (400–800), loaded in `index.html`. Landing headlines use 800 with tight tracking. Sizes in use, nothing else:

| Role | Size / weight |
|---|---|
| Screen title (`h1`) | 28px / 600 (phone 24px) |
| Section title (`h2`) | 18px / 600 |
| Panel title (`h3`) | 15px / 600 |
| Body | 15–16px / 400 |
| Small / caption | 13px / 400–500 |
| Key figure (fare, ETA, minutes) | 24–32px / 600, `tabular` class |

Sentence case everywhere. No uppercase letter-spaced labels, no `text-[10px]`/`text-[11px]`. Numbers that compare or align use `className="tabular"`. Use `…` not `...`, and loading text ends with `…` ("Finding routes…").

## 3. Shape and depth

- Radius: cards `rounded-[var(--radius)]` (16px), large showcase cards 24–28px; inputs and chips `rounded-[var(--radius-sm)]` (10px); landing buttons are pills (`rounded-full`); avatars and switches `rounded-full`; pills/badges `rounded-full`.
- Elevation: light-mode cards may use the soft `var(--shadow-card)`; dark mode separates surfaces with `border-line` instead.
- **Banned:** gradients, glowing cards, flickering or pulsing dots, emoji in UI, and hardcoded colours.

## 4. Layout

- App shell: `components/Navbar` renders a 248px left sidebar on desktop and a 48px top bar with a full-screen menu on phones. Every page keeps rendering `<Navbar … />` first.
- Wrap each screen's content in `<Screen>` from `components/PageHeader` (centred 1100px column, 16px phone / 32px desktop gutters, `id="main"`). Use `<Screen wide>` (1280px) for map-heavy screens.
- Start every screen with `<PageHeader title subtitle action />`: one `h1`, one line saying the screen's purpose or its key finding, at most one primary action.
- Grid: 12 columns, 16px gaps. Rows use spans that share column lines (3/3/3/3, 8/4, 6/6, 9/3). Blocks in one row end on the same edge.
- Spacing: 16px inside dense groups, 20px panel padding, 24–32px between blocks, 40px+ between sections.
- Phone (390px): single column, 16px margins, no horizontal scroll, tap targets ≥ 40px.

## 5. Components

| Need | Use |
|---|---|
| Primary action | `<Button>` (accent fill) — once per view |
| Secondary / tertiary | `<Button variant="secondary">` / `variant="ghost"` |
| Container | `<Card>` (= `bg-panel`, no border, no shadow) or a plain `div` with `rounded-[var(--radius)] bg-panel p-5` |
| Row inside a panel | `rounded-[var(--radius-sm)] bg-raised border border-line p-3–4`, hover `hover:border-faint` |
| Status | `<Badge variant="success" | "warning" | "destructive" | "secondary" | "default">` |
| Text input | `<Input>` + visible `<Label htmlFor>` (no placeholder-only fields) |
| Toggle | `<Switch>` inside a `<label>` |
| Trip as a picture | `<TripStrip legs={legsFromSteps(route.steps)} />` from `components/TripStrip` |
| Mode label | small text in the mode colour (`text-metro`, `text-bus`, `text-auto`) with its lucide icon |
| Icons | lucide-react, 16–20px, `strokeWidth={1.75}`, `aria-hidden="true"` when next to text; icon-only buttons need `aria-label` |

## 6. States

Every async block has loading ("Finding routes…" with a small spinner, or a quiet skeleton in `bg-control`), empty (a sentence saying what will appear and the action to get it), and error (what happened and what to do next, in `text-danger` on `bg-danger-soft`). Zeros print as `0`, missing values as `—`. Disabled controls use `disabled:opacity-50`.

## 7. Motion

- **Landing page:** rich but purposeful. Vehicles move along the animated route map (`components/RouteAnimation`), the hero word rotates, place names and photos run in infinite marquees, floating info cards bob gently, and sections rise in on scroll (framer-motion `whileInView`, once).
- **App screens:** a short staggered entrance (under 400ms), hover lift on tiles, and layout animation when results arrive. No looping motion inside working screens.
- Everything respects `prefers-reduced-motion`: loops stop, entrances are skipped, and content is always visible.

## 8. Copy

Plain, specific, second person. Buttons say what they do ("Book seat", "Find routes", "Share live location"). No marketing superlatives, no invented statistics, no "Welcome back". Errors say what to do next.

## 9. Accessibility checklist

Visible focus (global `:focus-visible` ring in accent), `<button>` for actions and `<Link>` for navigation (never `div onClick`), labels on every control, `aria-label` on icon-only buttons, `aria-live="polite"` on async results and toasts, alt text on meaningful images, `alt=""` on decorative ones, explicit `width`/`height` on `<img>`.
