# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install        # install dependencies
npm run dev         # start Vite dev server (http://localhost:5173)
npm run dev -- --host   # same, but exposed on the LAN (for testing on a phone)
npm run build        # production build to dist/
npm run preview       # serve the dist/ build locally
```

There is no test suite, linter, or type checker configured in this project — don't assume `npm test` or `npm run lint` exist.

## Versioning

Every time you make a code change to the app (anything under `src/`), bump the version number before finishing:

1. Update `APP_VERSION` in [src/App.jsx](src/App.jsx) (shown on the login screen).
2. Update `"version"` in [package.json](package.json) to match.
3. Use semver: patch (`1.0.x`) for fixes/tweaks, minor (`1.x.0`) for new features, major (`x.0.0`) for breaking changes to the data model or workflows.
4. Keep this file (CLAUDE.md) in sync **in the same commit**: if the change adds a feature, changes an invariant, a data shape, a workflow or a business rule, add/amend the relevant section here (or the "Systems added after v2.67" section at the bottom). A version bump without its documentation update is an incomplete change. Purely cosmetic tweaks may skip new prose, but never leave a statement in this file that the code now contradicts — stale guidance here has already caused real incidents.
5. Commit and push it immediately (see below) — **before** moving on to the next change, not batched at the end of a multi-step task. Each version bump gets its own commit+push, right away.
6. Tell the user the resulting version number **prominently** in your reply — its own bolded/heading line (e.g. `## v2.47.2`), not just mentioned in passing in a paragraph.

## Commit & push after every change

After bumping the version (above), commit the change and push to `origin/main` right away — don't leave changes staged locally waiting for a separate request, and don't queue up several version bumps to commit together later. This repo deploys from `main` (Vercel auto-deploys on push to `https://club-pickleball.vercel.app/`), so an unpushed change never reaches production — the user has been caught checking production and finding it stale because a push was deferred. Write a commit message describing what changed and why, and include the resulting version number.

This does not apply to changes that don't touch the app itself (e.g. editing this file, README, or git/deploy config).

## Verifying against the live app — always clean up test data afterward

There is one shared Supabase project — no separate staging database — so `npm run dev` (local) and the deployed app at `https://club-pickleball.vercel.app/` both read and write the **exact same live data**, including real tournaments with real people and real money. Verifying a change by actually clicking through the app (per the verification workflow) is expected and encouraged, but **any row your own testing creates or changes must be removed/reverted again before you finish that piece of work** — a test category registration, booking, Open Play sign-up, subscription, or role change left behind is exactly as visible to the club and its members as a real one. This bit the project already once: a leftover test registration under the admin's own account (`moralesjtr@gmail.com`, in a tournament category, with the display name literally set to the raw email instead of a real name) sat live in the "Inscritos"/"Pagos" screens until the admin spotted it and had to ask for it to be found and removed (see git history around v2.59.0/v2.60.0).

Practical rules:
- Prefer a disposable identity for anything that writes data (a throwaway test account, a fake name/email typed into an admin "walk-in" form) over the admin's own real account or a real member's — it's easier to spot and safer to leave a trace of by accident.
- If you must exercise a flow that only makes sense on real data (e.g. confirming a fix against an actual live registration), undo the specific thing you changed immediately after confirming it works — don't leave "I'll clean this up later" for a following turn.
- Before ending a turn that touched live data, actively check for anything left over (query the affected table, re-open the relevant admin screen) rather than assuming your own mutations self-cleaned.
- This is stricter than the general safety rule about confirming destructive actions — reverting your *own* test data does not need to wait for permission the way deleting *the user's* real data does.

## Architecture

This is a single-page club-management app ("Club OS") for a pickleball club: bookings, tournaments, open plays, classes and memberships, built as **one React component tree in one file**, [src/App.jsx](src/App.jsx) (~15,600 lines and growing). [src/main.jsx](src/main.jsx) just mounts `<App />`; there is no router — navigation is a `tab` state string switched in the main component.

### Supabase-backed — but IDs for anything nested inside a JSONB column are client-generated

All data (club config, courts, bookings, users, open plays, classes, memberships, tournament/categories) lives in `useState` hooks inside the default-exported `PickleballTournamentApp` component (around [src/App.jsx:789](src/App.jsx:789)), mirrored to Supabase — this is **not** an in-memory-only demo (an earlier version of this note said so; it was stale and actively misleading, see the incident below). Reloading the page re-fetches from Supabase, not a blank slate, and every browser tab/session reads and writes the *same* live rows. When adding a feature, follow the existing pattern — a piece of state plus a handful of mutator functions defined alongside it (e.g. `addOpenPlay`, `cancelBooking`, `subscribeToPlan`) that call `supabase.from(...)` — rather than introducing a store library or a separate API layer.

Most top-level rows get their id from Postgres (`.insert().select().single()`), but anything nested *inside* a JSONB column — `categories.teams`/`.waitlist` entries, `matches`, `groups`, price rules, rate-card lines — gets its id from `uid(prefix)` (top of [src/App.jsx](src/App.jsx)), a client-side generator with no database-level uniqueness constraint behind it. **Critical incident (v2.61.0):** `uid()` used to be `` `${p}_${counter++}` `` with the counter reset to 1 on every page load — unique only *within one browser tab's lifetime*, not across the different people actually generating these ids concurrently from their own devices. Two unrelated players, each the first to create a team in their own session, could both get `"team_1"` **in the same category** — a real, silent collision, not a hypothetical one: it actually happened live in the ACP 500 tournament (`categories.teams`) and caused two failures at once — a partner-invite link (`joinTeamUrl`) resolved to the *wrong* person's team, and deleting one of the colliding registrations via `removePersonFromCategory` (`.filter(t => t.id !== teamId)`) silently deleted *all* of them, not just the intended one, destroying two other players' real registrations as collateral damage. `uid()` now uses `crypto.randomUUID()` (with a timestamp+random fallback) so this can't recur, and `removePersonFromCategory` now refuses to touch a list where the target id isn't unique (aborts with an error instead of guessing) as defense-in-depth for any collision predating the fix. If you ever add another place that filters/finds inside a JSONB array by a `uid()`-generated id, assume old collisions might still exist and don't blindly trust `.find()`/`.filter()` to mean "exactly one."

### The file is organized in banner-commented sections, top to bottom

1. **ID / utility helpers, club-schedule helpers, analytics helpers** — pure functions with no JSX (date/time formatting, `uid()`, `generateDayBlocks`, `blockKey`, transaction aggregation for the stats dashboard).
2. **Bracket building / standings** — the tournament draw/scheduling engine (round-robin group generation, seeding, `buildSchedule`, propagating winners through elimination brackets). This is the most algorithmically dense part of the file.
3. **Design tokens** (`COLORS`) and `APP_VERSION`.
4. **`PickleballTournamentApp`** (the default export) — owns all state and all mutator functions, then renders `AuthScreen` (logged out) or `Sidebar` + `TopBar` + the active tab's component + `MobileNav`.
5. **One function per tab**: `ClubTab`, `EstadisticasTab`, `TorneosSection` (with sub-tabs Torneo/Canchas/Categorías/Calendario/Inscripción/Resultados), `ReservasTab`, `EventosTab`, `MembresiasTab` — each takes the slice of state and mutators it needs as props from the main component. There is no context/global store; everything is prop-drilled from `PickleballTournamentApp`.

### The "occupied block" model ties Reservas, Eventos and Torneos together

The club's day is divided into fixed-length blocks (`club.blockMinutes`) between `club.openTime`/`club.closeTime`, generated by `generateDayBlocks()`. A block is uniquely identified by `blockKey(courtId, date, timeMin)`. Court reservations, Open Play/class `occupiedBlocks`, and scheduled tournament matches all write into this same key space (aggregated into the `occupiedKeys` Set built in the main component), which is how the reservation grid in `ReservasTab` knows a slot is taken and by what. When adding anything that claims court time, it must register through this same `occupiedKeys`/`blockKey` mechanism or it will silently allow double-booking. **Since v2.69.0 only `locked` tournament matches count** — an unlocked match is provisional (the Planificar board can reshuffle it at any time) and must not occupy its own slot, or the planner can never re-place it. **Since v2.124.0 a PUBLISHED tournament also reserves its whole daily window** (`dailyStart`–`dailyEnd` on `courtIds`, empty = all courts, on every playable date of its range) even with no draw/schedule yet — see the tournament-window section below.

### Recurring Open Plays and Classes

A recurring Open Play or Class (e.g. "Jueves de DUPR", weekly) is **not** one entity with a recurrence rule — `addOpenPlay`/`addClass` expand it at creation time into one independent `openPlays`/`classes` entry per occurrence (own `id`, `date`, `occupiedBlocks`, `registrations`), all sharing a `recurringGroupId`. `EventosTab` groups entries back by `recurringGroupId` for display (one poster card per series, showing the next upcoming date) and `removeOpenPlaySeries`/`removeClassSeries` delete every entry sharing that id.

Editing follows the same occurrence/series duality as deleting (v2.15.0): `updateOpenPlay`/`updateClass` patch a single row (including its own `date`), while `updateOpenPlaySeries`/`updateClassSeries` patch the fields shared across a whole series (name, price, level, courts, time, image) on every row sharing a `recurringGroupId` **without ever touching each row's own `date`** — that per-row date is what makes it a series instead of one event repeated on the same day. `OpenPlayForm`/`ClaseForm` are shared between create and edit: pass `initial` to prefill and switch into edit mode (hides the recurrence toggle — a pattern isn't editable after creation), and `hideDate` to hide the date field when editing a whole series. Both forms take a single `onSubmit` callback (renamed from `onCreate`) for both creating and saving edits.

### Time/date display vs. internal storage

Internally, times are always minutes-since-midnight or 24h `"HH:MM"` strings (`timeToMinutes`/`minutesToTime`) — this is what's stored, compared, and sorted. `minutesToAmPm`/`formatTimeAmPm` are **display-only** wrappers used at render sites; never store their output or feed it back into `timeToMinutes`. Similarly, `formatDateHuman` (short, e.g. "jue., 14 ago") and `formatDateFull`/`weekdayLabel` (long, e.g. "Jueves, 14 de agosto") are for rendering — dates are stored as plain ISO `YYYY-MM-DD` strings throughout.

### Roles

Two roles: `admin` and `client` (`currentUser.role`), checked ad hoc per tab/section (`role === "admin"`) to gate creation/removal actions and admin-only tabs (`NAV_ITEMS` filters by `roles`). Demo accounts exist in Supabase Auth (not hardcoded in `AuthScreen`): `admin@club.com` and `cliente@club.com` — but the passwords documented in context.md (`admin123`/`cliente123`) **stopped working (verified 2026-11-23)**; they were changed in live Auth. Ask the user for current credentials or to log in themselves in the browser tab — never create/reset accounts just to test.

### Currency

Prices are entered/stored in USD; `club.bsPerUsd` (synced from the BCV EUR rate, or set manually) converts to Bs at checkout time in `CheckoutPanel`. `formatMoney` formats USD with the `es-VE` locale.

### Member pricing lives on the item, not as a plan-wide percentage

Courts, Open Plays and Classes each carry **two flat USD prices**: a base price (`pricePerBlock`/`price`) and a member price (`memberPrice`) — set directly on the item, not derived from a discount percentage on the membership plan. `courtPriceInfo(court, timeMin)` resolves a court's `{base, member}` for a given time (checking `court.priceRules` — time-window overrides like peak/off-peak pricing — before falling back to the court's own price). `memberDiscountPct(base, memberPrice)` converts a flat member price back into a rounded percentage so it can still be fed to `CheckoutPanel`'s existing `baseUsd`/`discountPct` props unchanged. Whether the *current* user gets the member price is `!!currentPlan && currentPlan.monthlyPrice > 0` at each call site (`ReservasTab`, `EventDetail`, `ClassDetail`) — but since v2.27.0 `currentPlan` itself is resolved **centrally with real expiry**: an expired paid plan falls back to the free plan's benefits (member price AND `bookingWindowHours`, default 48h booking horizon) even though `currentUser.planId` still points at the expired plan. `ProfileTab`/`MembresiasTab` resolve their own local `plan` on purpose, so they can still show "Plan PRO · Vencida" + Renovar. Don't re-derive benefits from `currentUser.planId` directly.

Membership plans themselves only carry `monthlyPrice`, `privateCourtAccess`, `description`, and a `rateCard` — a free-form list of `{label, price}` line items shown in the `MembresiasTab` comparison table. The rate card is the plan's *advertised* rate sheet (e.g. "Jornada de Liga", "Mes de clases con APG" — categories that don't have dedicated booking flows yet) and is edited independently of the real `memberPrice` fields on actual courts/Open Plays/Classes; the two aren't kept in sync automatically.

### Branding

Club identity (name, colors) lives in the `COLORS` design tokens ([src/App.jsx:723](src/App.jsx:723), navy `court`/`courtDark` + orange `ball`/`ballDark`) and `club.name` (seeded as "Pickle Hub"). Most secondary text/background colors are inline hex literals rather than COLORS references — if rebranding again, grep for hex literals rather than assuming everything routes through `COLORS`.

### Multi-tournament: `tournaments[]` + `activeTournamentId`, but `categories` stays global

The club runs many tournaments (not one). `tournaments` is the full list (main component
state); `activeTournamentId` (also main-component state) picks which one is currently open
for editing/viewing inside the "torneos" tab — `null` renders `TournamentsListTab` (pick one
or, if admin, create one), a set id renders `TorneosSection` scoped to that single
`tournament` (derived: `tournaments.find(t => t.id === activeTournamentId)`). **`categories`
is fetched unfiltered — every category from every tournament, in one flat array** — because
`occupiedKeys` needs to block courts across all tournaments at once, not just the one being
edited. Every category carries `tournamentId` (`mapCategoryRow`); any screen that should only
see one tournament's categories filters by it at the point where props are built for that
screen (`categories.filter(c => c.tournamentId === tournament.id)`, done once where
`TorneosSection`/`EventosTab` are rendered) — never assume the `categories` prop you receive
is already scoped just because it "feels like" it should be for that tab. `runScheduler`
follows the same rule: it must clone/schedule only the active tournament's slice of
`categories`, then merge that slice back into the full array — cloning the whole thing would
mix other tournaments' matches into this one's calendar, and overwriting `categories` with just
the scheduled slice would silently delete every other tournament's categories from state.

### Duplas tab: delete a full team registration (v2.128.0)

`removeTeamRegistration(catId, teamId)` — the "Eliminar" button in Duplas (TeamRegistration) removes the WHOLE team row (both players + their payment of THAT category) with a `ConfirmDeleteModal` that spells out, per player, whether they stay registered in other categories of the tournament (the club's exact question: other categories are separate rows and are never touched). Removal: frees the slot → promotes waitlist (same rule as `removePersonFromCategory`); if the draw is generated, the group slot stays `null` (refillable via "Asignar"), the team's matches are deleted, and any PENDING elimination-bracket match of the team becomes a walkover (rival advances via `propagateWinner`) before deletion so the bracket stays playable without a full reseed. Then `rebalancePersonPricing` re-tiers each player's remaining categories in the tournament (same rule as the Inscritos removal). Duplicate-id guard like v2.61.0.

### Reservas: history hidden by default (v2.125.0)

The reservations screen (list + Mes/Semana/Día calendar) shows only today-onward bookings by default. Past bookings appear ONLY behind the "Ver historial de reservas (N)" text link in the "Todas las reservas"/"Mis reservas" list (`showHistory` state in `ReservasTab`); `AdminBookingsCalendar.byDay` filters `b.date >= todayIso` unconditionally. Club request: the calendar was drowning in historical rows.

### Tournament dates reserve courts from publication (v2.124.0)

Reported bug: a created/published tournament with dates but no generated calendar was invisible in the reservations calendar and blocked nothing — clients could book its courts. Now:
- `tournamentWindowKeys(t, courts, club)` = every club block overlapping `dailyStart`–`dailyEnd`, on the tournament's courts, on every date of `tournamentDates(t)` (range filtered by `playDays`). **Only `status === "published"`**; drafts never block (they may never happen) but show in the admin calendar as "(borrador)".
- The main component keeps THREE sets: `baseOccupiedKeys` (bookings/events/locked matches/academy), `tournamentWindowSets` (per tournament), and `occupiedKeys` = base ∪ all windows (what Reservas/Eventos/forms see). `schedulerOccupiedKeys` = base ∪ **other** tournaments' windows — passed to `TorneosSection` and used by `runScheduler`. **Never subtract the own window key-by-key from the united set**: that would also erase real bookings or other tournaments sharing those exact keys. The engine must see everything except its own claim, or every slot looks taken by itself and it schedules 0 matches.
- `AdminBookingsCalendar` marks each tournament on ALL its playable dates (even without matches); the Día grid draws a window band on its courts only for days with no scheduled matches (with matches, those already draw the day). `ReservasTab.occupant()` labels window blocks "Torneo · name" (overlap test, not containment — a block starting before `dailyStart` but overlapping it is blocked and labeled too); real bookings inside the window keep their own label, and `isTournamentDay` (free-block rule) now includes published tournament dates.
- Existing bookings inside a window are NOT cancelled — the admin sees them in Generalidades' conflict panel and decides. Verified live: published "Torneo Navidad PickleHUB" (no draw) blocks all 4 courts 09:00–20:00 on its Saturday; a draft's window stays bookable; Planificar preview re-placed 28/28 locked matches inside its own published window.

### Tournament `status`: draft is invisible to clients everywhere, not just Actividades

`tournaments.status` is `'draft'` (default, on create) or `'published'` — publishing requires
`startDate`+`endDate` both set (checked client-side in `TorneoTab`, the "Publicar torneo"
button stays disabled otherwise). A draft is hidden from clients in **both** places a
tournament can appear: `EventosTab` (Actividades) filters to `status === "published"`
unconditionally (admin included — Actividades is "what's live", not a draft preview), and
`TournamentsListTab` filters to published-only for `role !== "admin"` while showing admin
every tournament with a "Borrador" badge on unpublished ones. Don't add a tournament-surfacing
screen without applying the same filter — a screen that shows drafts to clients is a very easy
way to reintroduce the original bug (an incomplete, unpublished tournament visible to
everyone) that motivated `status` in the first place.

### Torneo admin controls vs. player self-service

Inside `TorneosSection`, `TORNEO_SUB_ITEMS` gates which sub-tabs a role can even see, but **visibility of a sub-tab is not the same as write access within it** — check `isAdmin` inside a shared tab before assuming a `roles` entry on `TORNEO_SUB_ITEMS` is sufficient gating. (Historical note: `CalendarioTab` used to be visible to players too; since v2.81.7 the tournament Calendario is admin-only — clients see results/standings, not the schedule board.) `InscripcionTab` branches early into two entirely different components based on role: `InscripcionAdminForm` (unchanged free-text roster entry, no payment) for admins, vs. the player self-service flow (this file) for everyone else — don't try to unify them further, they serve different jobs (organizer registering a walk-in vs. a player registering themselves with a real checkout).

### Player self-registration: identity, partner search, and checkout

A player never types their own name when registering for a tournament category — it comes from `currentUser`. For doubles, `PartnerPicker` either searches the `users` directory by name/email ("Instagram-style") and resolves to `{userId, name, ranking}`, or invites someone not yet registered via `{name, email, ranking}`. `InscripcionTab` only lists categories still open to the current user: `c.matches.length === 0` (no draw generated yet) and the user isn't already in `c.teams`/`c.waitlist`. Registration price is **per player, never doubled for doubles** — a team's partner pays their own registration when *they* register, not the person creating the team. `addTeam(catId, players, checkout)`'s third argument is optional and spread onto the stored team record; the organizer's manual roster editor omits it.

Since v2.64.0, `InscripcionTab` also shows a **standing** "invite my partner" section (`myPendingTeams`) above the category list, for any doubles category where the current registrant is already the titular (`players[0]`) of an incomplete team — same WhatsApp share button and `joinTeamUrl` as the old one-time success screen, just reachable any time instead of only right after checkout. This exists because the original link is tied to one specific `teamId`: if that row's id ever changes (a re-registration after a data-recovery incident, for instance — see the v2.61.0 ID-collision postmortem below) the old link 404s with "este link ya no está disponible", and until this section existed there was no way to get a working link again short of asking a developer to query the database for the current id.

Since v2.66.0, the admin can also pair up two already-registered solo entries directly, from Duplas — `mergeIntoTeam(catId, targetTeamId, sourceTeamId)`. This exists because neither of the two self-service paths could do it: the WhatsApp invite link only works when one side hasn't registered in that category yet, and a fresh "Duplas → Añadir" walk-in team leaves the two original solo rows orphaned instead of consuming them. It folds `sourceTeamId`'s single player into `targetTeamId` as `players[1]`, carrying over that player's *own* payment fields (`priceUsd`/`priceBs`/`paymentMethod`/`reference`/`proofName`/`paymentStatus`, renamed `joinedAt` from the source row's `createdAt`) — the exact shape `joinTeam` already produces for a self-service join — then deletes the source row; neither player's payment is touched. Same duplicate-id guard as `removePersonFromCategory`, and the same mixed-gender rule as `joinTeam` (never two of the same known gender in a `"mixto"` category).

`splitTeam(catId, teamId)` (v2.66.1) is the exact inverse — it un-merges a complete team, converting `players[1]`'s own payment fields back into a brand-new standalone team row (reversing the `joinedAt`/`createdAt` and field renames `mergeIntoTeam` did) and shrinking the original row back to just `players[0]`. It only works when `players[1].paymentStatus !== undefined` — a complete team the organizer typed in from scratch via `TeamRegistration`'s "Añadir" (both names at once, no checkout) has no per-player payment to split out, so `splitTeam` refuses rather than fabricate one. `TeamRegistration` shows "Desemparejar" next to any team where this applies, whether the pairing came from `mergeIntoTeam` or a real self-service join by link — both look identical once stored, and both are safe to split.

A `"mixto"` category is open to any gender when *starting* a team (that's why `InscripcionTab`'s eligibility filter and `JoinTeamModal`'s `extraEligible` both skip the gender check for `c.gender === "mixto"`) — but the finished pair must be 1 man + 1 woman, and nothing enforced that on the *second* player joining via the self-service invite link until v2.61.0. `players` inside a stored team never carries `gender` (only `profiles`/`directory` do), so `joinTeam` resolves both the creator's and the joiner's gender by looking up their `userId` in `users` and refuses the join if they match — silently allowing it, same as the rest of the app's "unknown gender isn't filtered" convention, whenever either side's gender can't be resolved (a guest invited without an account, an incomplete profile). `JoinTeamModal` repeats the same check client-side (`genderMismatch`) purely so the UI can block before checkout instead of after; `joinTeam` itself is the real, authoritative check. The organizer's manual roster entry (`TeamRegistration`, walk-ins typed in by an admin) has no gender field at all and is **not** covered by this check — lower risk (a human is looking at both names when typing them in), but still a gap if it's ever revisited.

Since v2.17.0 the price itself is tiered by how many categories the player registers for **in the same cart checkout**: `tournamentRegPrice(tournament, catCount)` returns the total bundle price for `catCount` categories at once (`tournament.presalePrice1/2/3` / `regularPrice1/2/3`, tier 3 covers 3-or-more, presale wins inside its date window same as before) — it is a bundle total, not a per-category rate to multiply. `InscripcionTab` splits that total evenly across the teams it creates in one checkout (`pricePerTeam = total / selectedCats.length`) so each team's stored `priceUsd` sums back to the real amount charged — storing the full bundle total on every team would inflate `buildClientActivity()`'s revenue sum by the category count.

That per-category split is correct for storage/revenue math, but showing it raw in an admin payment-review screen reads as two unrelated partial payments instead of one $35 checkout. `PagosTab`'s `buildPaymentRows` (v2.59.0) re-groups tournament rows back to one row per (tournament, person) — summing `priceUsd` across their categories, joining category names, and applying a status change to every still-unverified target in the group at once (same "verify everything pending" idea as `InscritosTab`'s `verifyAll`) — specifically so the UI never contradicts what `InscritosTab` already shows as that person's real total. `EstadisticasTab`/`buildClientActivity` still sum the underlying per-category `priceUsd` values directly (unaffected, and correctly un-inflated) — only `PagosTab`'s display grouping changed.

Since v2.56.0 there **is** cross-session accumulation: `countRegisteredCategories(categories, tournamentId, identity, excludeCatId?)` counts how many categories of this tournament the player is already in (`teams` or `waitlist` — the waitlist paid too) from any *earlier, separate* checkout, and `tournamentRegPriceFrom(tournament, alreadyCount, newCount)` charges this new cart as if it were continuing the same tier ladder (`tournamentRegPrice(already+new) - tournamentRegPrice(already)`) instead of restarting at tier 1 — a player who paid for 1 category last week and comes back today for one more pays the "categoría adicional" price, not tier-1 again. Both `InscripcionTab` and `JoinTeamModal` (the "join via partner-invite link, plus extra categories" cart) use this pair instead of calling `tournamentRegPrice` directly for their real charge.

### `category.maxTeams` is a row cap on the DB column, but the real-world cap is in players

`categories.max_teams` (`cat.maxTeams`) is stored as one number and its UI label used to just say "equipos" regardless of modality — misleading, because a `teams` row is **not** always 2 people: since v2.51.0 a doubles registration always starts "esperando pareja" (one player, waiting for a partner to join later via `joinTeam`), so a raw `cat.teams.length >= cat.maxTeams` check filled up the cap with half as many people as intended (16 solo sign-ups exhausted a 16-slot doubles category that was meant to hold 32 people, 16 *pairs*). Since v2.57.0, `categoryMaxPlayers(cat)` is the real capacity in **players** (`maxTeams` as-is for `modality === "individual"`, `maxTeams * 2` for doubles), `countCategoryPlayers(teams)` sums actual players across whatever rows are passed in, and `categoryIsFull(cat)` (used by `addTeam`'s waitlist decision, `TeamRegistration`, and both capacity checks in `InscripcionTab`) compares real player count against that capacity instead of row count. `categoryCountLabel(cat)` renders the right unit for display and `NewCategoryForm`'s field label/helper text switches between "Cupo máximo de jugadores" and "Cupo máximo de duplas" by modality, spelling out the ×2 explicitly for doubles. If you add another place that reads `cat.maxTeams`/`cat.teams.length` directly to decide capacity, route it through these helpers instead — a fresh row-count check reintroduces the exact bug this fixed.

`categoryCountLabel` itself had a matching bug until v2.67.0: it said "X duplas" using the row count, which is just as wrong as the capacity check above and for the same reason — a row can be one solo player "esperando pareja," not a formed pair. It now reads `"X/Y jugadores (N duplas formadas)"`, where `countCompleteDuplas(teams)` (players.length === 2 rows only) supplies the honest pair count. `CategoriasTab`'s category detail header goes further, at the club's request: separate "Jugadores inscritos: X/Y" and "Duplas conformadas: A/B" badges instead of one combined string, plus `(mín N – máx M duplas)` next to the category name itself (reading `minTeams`/`maxTeams` directly, not through `categoryCountLabel`).

Since v2.62.0 both `maxTeams` and a new `minTeams` (`categories.min_teams`, same unit as `maxTeams` — duplas in dobles, jugadores in individual) are editable **after** a category already has registrations, from a pencil icon next to the category name in `CategoriasTab` (`CategoryCapacityFields`, shared with `NewCategoryForm` so creating and editing use identical inputs/copy). This goes through the ordinary `updateCategory` mutator, same as everything else that patches a category — no separate endpoint. `minTeams` is purely informational today (shown as "Necesita al menos N duplas para jugarse"); nothing reads it to block registration, warn, or auto-cancel a category that falls short — if that behavior gets requested later, `FormatAdvisor` (which already reasons about registered-team counts) is the natural place to wire it in.

### Deleting a user account (UsuariosTab) — server-side, and only two files ever run on a server

`deleteUserAccount(targetUserId)` in `App.jsx` and [api/delete-user.js](api/delete-user.js) together delete a member's account for good: their tournament entries, bookings, Open Play/class registrations, membership subscriptions, push subscriptions, `profiles` row, **and** their Supabase Auth login (via the Admin API — they truly cannot sign back in with that email). This is the club's explicit choice (confirmed after asking): any record with a payment already `"confirmada"` is **preserved** instead of deleted — deleting money that really came in would silently change past months' totals in `EstadisticasTab`. `buildUserDeletionSummary()` computes the delete-vs-preserve counts shown in the confirmation popup; `findUnverifiedCategoryEntries()` finds just the unverified tournament rows to remove.

The work is split across exactly two places, and the split is load-bearing, not arbitrary:
- **Tournament categories, client-side**, in `deleteUserAccount` itself: it loops `findUnverifiedCategoryEntries()`'s results through the *existing* `removePersonFromCategory` (same one `InscritosTab` uses) so the price-rebalancing and waitlist-promotion logic that already lives there runs unchanged — reimplementing that on a server would risk two copies drifting apart.
- **Everything else, server-side**, in `api/delete-user.js`, using the Supabase `service_role` key (same security pattern as [api/send-push.js](api/send-push.js) — read that file's header comment first if this is new to you: validate the caller's access token, confirm `profiles.role === 'admin'`, never trust anything else the client claims). This is not a style choice: `bookings`, `subscriptions` and `profiles` have **no RLS `DELETE` policy at all**, so a client-side `.delete()` on them silently matches zero rows no matter who's logged in — only `service_role` (server-only, never shipped to the browser) can touch them. `open_play_registrations`/`class_registrations` *do* have an admin `DELETE` policy already (that's what `removeOpenPlayRegistration`/`removeClassRegistration` use), but their cleanup happens here too anyway, to keep "everything except categories" as one network round-trip.

One FK detail that matters if you touch this: `subscriptions.user_id → profiles.id` is `ON DELETE CASCADE`, unlike `bookings`/`open_play_registrations`/`class_registrations`, which are `ON DELETE SET NULL`. That means a *verified* subscription — the one thing this feature is supposed to protect — would otherwise vanish the instant the `profiles` row is deleted. `api/delete-user.js` works around it by nulling `user_id` on any remaining (= verified) subscriptions immediately before deleting the profile. Deletion order in that file is deliberate: cheap/reversible cleanup first, the `profiles` row next, and `auth.admin.deleteUser()` dead last — if anything earlier fails, the person can still log in and the admin can retry, instead of ending up with a revoked login and half-cleaned data.

The delete button in `UsuariosTab` is hidden for the admin's own row and for any other `role === "admin"` row (demote them to `cliente` first) — `api/delete-user.js` enforces the exact same two checks server-side, since the UI hiding a button is not a security boundary.

### `InscritosTab`: "paid" and "verified" are different amounts on purpose

`buildTournamentParticipants()` tracks two separate running totals per person, and they must stay separate: `verifiedUsd` is only what has `paymentStatus === "confirmada"` (used for the "Monto verificado" stat card — genuinely reviewed money), while `paidUsd`/`paidBs` (v2.63.0) is everything **except** `"pendiente_efectivo"` — i.e. it includes `"pendiente_verificacion"` (a Pago Móvil transfer the player already sent, just not yet checked against the bank) — shown per row as "Monto pagado" so that screen stops claiming a mobile payment is "$0 paid" while it waits for review. `priceBs` on a team/player is already a **historical, fixed** value (computed once at checkout time as `pricePerTeam * bsRate`-then, never recalculated) — summing it for `paidBs` is what makes the Bs amount shown next to "Monto pagado" immune to today's exchange rate moving, which is the whole point: the money already sitting in the club's bank account in bolívares doesn't change because BCV's rate did. Don't casually swap `verifiedUsd` for `paidUsd` (or vice versa) in either the stat cards or the per-row column — they answer different questions ("what's actually confirmed" vs "what has the player already sent").

Both the "Verificar" action and the per-person delete already require a confirmation modal (`ConfirmDeleteModal`, reused for both — its name predates the verify use) before applying; if you add another payment-status or destructive action to this tab, follow the same pattern rather than firing on a bare click.

### Client activity attribution (loyalty leaderboard)

Every self-service checkout (`ReservasTab`, `EventDetail`, `ClassDetail`, `InscripcionTab`) stamps `userId: currentUser.id` onto the record it creates (booking / registration / team) — this is what lets `buildClientActivity()` in [src/App.jsx](src/App.jsx) attribute money and attendance back to a specific client for `EstadisticasTab`'s "Clientes más leales" card. Resolution falls back to a name match (`byName`) for older or admin-entered records that predate `userId`, and silently drops anything matching no known user — if you add a new paid, attendee-facing flow, stamp `userId` on it too or it won't show up in the leaderboard. Membership subscriptions are excluded on purpose (a subscription isn't "attendance").

## Systems added after v2.67 (documented current through v2.122)

The sections above remain the foundational invariants. Everything below was added in v2.68–v2.122; when a change touches one of these systems, update its section here in the same commit (see Versioning step 4).

### Every category write funnels through `updateCategory` — optimistic `rev` concurrency + offline queue

- `categories.rev` (migration `categories_rev_concurrency`) is an optimistic-lock counter. `updateCategory(id, updater)`: re-reads the fresh row with a **4s abort** (a "connected" wifi with no real internet at the court can hang fetch for tens of seconds — v2.85.3 incident), computes the updated row **outside** `setState`, applies it optimistically, then persists the **full row** conditioned on `.eq("rev", expectedRev)`. Zero rows affected = someone else wrote first → `conflict: true` → automatic retry (up to 5) re-reading fresh; after that, a visible error. **Never write `categories` from anywhere else** — `runScheduler`, `moveMatch`, call flags, scores, draw surgery all go through this one funnel.
- Offline resilience (v2.34.0+): `persistCategoryWrite` aborts at 8s; failed saves queue in localStorage (`pendingCategoryWrites`, last write per category, remembering its `baseRev`), flushed on reconnect and every 20s; admin sees "N cambios sin sincronizar". A queued retry whose `rev` moved on is **dropped with a notice, never applied** (v2.86.1 real incident: two admins, one offline, lost registrations).
- `registration_log` (v2.80.6): **INSERT-only** audit trail of registrations, separate from `categories` — never update/delete rows; shown read-only in `InscritosTab`.
- One-file hazard: a single TDZ/ReferenceError anywhere in `App.jsx` blanks the **entire app for every user** (real incidents v2.81.9, v2.82.1, v2.82.3). After any change: `npm run build` AND actually load the app in a browser — a clean build alone is not enough.
- **v2.126.0 — a failed save is never silent.** An updater that can't apply its change (e.g. `submitScore`'s match no longer exists in the fresh row — the schedule was regenerated with new ids, or local state is stale from the localStorage cache) sets `__noop`/`__noopMsg` on the row copy; `updateCategory` then persists **nothing** (no rev bump, no PATCH that would "succeed" while dropping the score), refreshes the real row from the DB into state, and returns the error. This exact silent path destroyed the LDO II 2da-jornada results (21 matches, rev climbing on every attempt, 0 scores stored). Callers surface it: `MatchRow.save` shows the error inline (and empty-marker saves warn instead of no-op), `submitScore`/`clearScore` are async and propagate `{error}`. On exhausted conflict retries the row also refreshes, so the optimistic ghost score disappears and the admin knows to retry.

### Calendario is a court-by-court drag-and-drop board (v2.69–2.75, 2.81.x, 2.85.2, 2.97)

- Only `locked` matches occupy blocks (see occupied-block section above). Dragging a match sets `locked: true`; the lock icon unlocks it.
- Drag within a court **chain-pushes** later matches; dragging between courts also chain-pushes (v2.74.1, no longer swaps); conflicts get a loud visual marker. "Sin programar" sub-tab holds draggable cards for unscheduled matches. The planner never leaves matches unplaced — it extends the day and warns (v2.75.0). Per-court start times in Planificar; equitable court rotation in group phase (v2.97.0); `matchDuration`/`breakM` persist on the tournament (v2.81.8).
- A bracket round is never scheduled before its category's group phase closes (v2.81.4); head-to-head is the 4th standings tiebreak (v2.81.3).
- Tournament Calendario is **admin-only** since v2.81.7.

### Mesa técnica (Resultados): call flags, check-in, frozen match numbers

- Per-match flags inside JSONB: `skipped/skippedAt/callCourtId/calledAt/checkedIn` — mutated only via `updateMatchCallFlags` → `updateCategory`; they never touch day/time/court of the schedule.
- "En cancha ahora": a match is not truly active until an admin confirms "En cancha" (`checkedIn`, persisted so every device sees it). `computeNextCalls` never calls players already on another court; "Asignar a cancha", "Liberar cancha"/"Reanudar cancha", per-match undo of calls, and "Restablecer orden original" (also clears En cancha and restores court/time by match number).
- Match numbers are **chronological per day** (`buildMatchIndex`/`dayNumberPlan`), computed live until the day starts; the first result/check-in **freezes** that day's numbers across all the tournament's categories inside the same saves (`freezePlanFor`/`applyDayNumbers` — two sequential `updateCategory` calls to the same category would clobber each other). `renumberDay` is an explicit admin action (printed sheets stop matching).
- "En espera" priority queue ("Cambiar juego"); "Llamar en" only offers available courts and marks a dupla red if any player is on court; "Se desocupó cancha" popup lists waiting matches ready to call.
- **v2.127.0 — the "Sigue" never lies.** In a round-robin with everyone playing simultaneously, ALL pending matches of a court can clash with players still on other courts → `computeNextCalls` used to render "Sin partidos pendientes." (a lie: 36 matches pending) where it really meant "waiting for players still on court". It now also returns `nextBlocked` per court (same candidate order as the real next-pick) and the panel shows "Sigue: #N — A vs B · esperando a que se liberen: X (Cancha Y), …" — mirroring the existing `blocked` notice for the current match. "Sin partidos pendientes." is now shown only when the queue AND pool are truly empty.
- Scoring is per-category and per-phase: `scoringType`/`bestOf`/`roundFormats` (sets/puntos/rally). Printable result sheets (one row per match, boxes per set), Clasificación sub-tab, "Pasar a los clasificados" popup when a group finishes, "Borrar resultado" returns a match to pending (works in league format too).
- Draw surgery without regenerating: replace a dupla inside an already-generated group (v2.81.0), substitute players of a dupla without touching the calendar (v2.101.0), manual group count in Grupos+Eliminatoria (v2.85.0).

### Inscritos: per-category operations and partial payments (v2.80.x)

Remove a person from one specific category or move a solo registration between categories (`moveSoloRegistration` — refuses Master-Pro targets, which need a role choice); warn before removing someone with a verified payment; verify payment per category; record **partial payments** (`recordPartialPayment`); a payment verified by mistake can be corrected. All through the same `updateCategory` funnel + confirmation modals.

### New category kinds

- Gender `"libre"` (v2.76): no gender restriction at all.
- **Master-Pro** (v2.92, `MASTER_PRO_LEVEL`): always doubles; each dupla = 1 Master (50+) + 1 Pro. Capacity is **per role** (`masterProCapacityError`), eligibility per role (`masterProEligibilityError`, age/DUPR). A joiner automatically takes the **opposite** role of the creator and must qualify for it; merging two same-role solos is refused.
- **"Otra"** (v2.122, `CUSTOM_LEVEL_VALUE = "__otra__"`): a custom level name invented for one tournament (e.g. "Master +45", "3.6") — not a real shared level.

### Coupons (v2.82–2.83)

Membership discount coupons with QR/share link: `createCoupon(planId, discountPct, maxUses, expiresAt)`, `redeemCoupon(couponId)`; single-use originally, now multi-use + expiry. The link must land **in the checkout** even when the opener already has a session or is admin (several consecutive fixes) — every Planes/Membresías entry point must receive `couponInfo`/`redeemCoupon`.

### Rankings (v2.93–2.96, 2.103, 2.111–2.112)

- `rankings` table; tournaments link via `tournament.rankingId`. Tables are **computed on the fly from played matches, never stored**: method `"partidos"` (every player of a doubles match earns `pointsPlayed`, winners add `pointsWin`) or `"posicion"` (final-position points, `bestN` results count).
- Player identity: `userId` if they have an account, else normalized name; manual name merges via `ranking.nameLinks` (v2.95). Ties share position; tiebreak by point differential (PF/PC/Dif columns). `qualifyCount` highlights exactly N qualifiers. Shareable as a 1080×1920 story image (native share + PNG download).
- A tournament can restrict registration to a ranking-position window — `entryRankCheck` is enforced in `addTeam`, `joinTeam`, `InscripcionTab` and `JoinTeamModal` (v2.96).

### Memberships & reservations (v2.89–2.109)

- Admin assigns memberships directly from Usuarios (v2.89); expiry + contact data visible there (v2.102). `currentPlan` resolves real expiry centrally (see member-pricing section above).
- Daily expiry reminders: `api/membership-reminders.js` cron (7/3/0 days before `plan_expires_at`, push + optional Resend email), dedup via `membership_reminders` table, requires `CRON_SECRET`, `?dry=1` previews without sending.
- Admin Reservas calendar: Mes/Semana/Día views (v2.104–2.107). Día = 30-min axis × court columns, events at their real time with overlap lanes. Multi-court checkout via checkboxes (v2.106/2.109). Push to admins on new booking/subscription (v2.90).
- `duplicateTournament(sourceId, opts)` with a checklist (generalities, categories, duplas, draw, calendar) — v2.108.

### Academia (PickleUp) feed (v2.113.0, club-court blocking since v2.123.0)

- External PickleUp classes arrive via `/api/academy-calendar` (feed token server-side only); items are `{id, title, date, startTime, endTime, level, venue, cancha?}`. Missing env vars → `{ classes: [] }` and the app must keep working. The feed lives in the **main component** (`academy` state) since v2.123.0 because it feeds `occupiedKeys`; `AdminBookingsCalendar`/`ReservasTab` receive it as a prop. In dev, `vite.config.js` proxies ONLY this read-only endpoint to production — never proxy the other `/api` routes (they write live).
- **Classes with venue containing "UNIMET" happen AT PickleHub** (club confirmed 2026-11). When the feed item carries `cancha`, `academyCourtId()` resolves it to a club court by name ("1"/"Cancha 1" → Cancha 1) and `academyBlockKeys()` marks every club block overlapping the class's time range into the global `occupiedKeys` — so bookings, tournament scheduling and Open Play/class creation all respect the block, and `occupant()` labels it "Academia · title · level". The Día grid draws the class on its court column at its real time.
- Classes at other venues (e.g. "Club Táchira"), or UNIMET classes **without** `cancha` in the feed, render as informational chips ("otras sedes / sin cancha asignada") and block nothing — never guess a court for them.
- **Known upstream gap (2026-11-23): the live feed does not send `cancha` yet**, even though PickleUp's own UI has it per class (pickleup.site/clases shows "Cancha N"). Until PickleUp includes `cancha` in the feed response, UNIMET classes display but do not block. The PickleHub side is ready and tested (18-case Node harness on the real 90-min block grid); the fix belongs in PickleUp's feed endpoint.
- Club's real grid: 4 courts, 90-min blocks from 08:30 — UNIMET classes (90 min, starting 14:30/16:00/17:30/19:00) align exactly one block each; up to 3 simultaneous classes (different levels/groups) use different courts.
