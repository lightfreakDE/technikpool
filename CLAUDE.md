# Project Overview

## What This Is

Multi-tenant equipment/asset management app. Organizations own assets and productions (events). Assets can be loaned across orgs via a request/approval workflow.

## Monorepo Layout

pnpm workspace. **All paths below are relative to `apps/web/` unless stated otherwise.**

```
technikpool/
├── package.json            # root: prettier, husky, release script; delegates to workspaces
├── pnpm-workspace.yaml     # packages: apps/*
├── scripts/                # release.mjs, brand.sh (repo-level)
├── apps/
│   ├── web/                # the SvelteKit app — src/, prisma/, openapi.yaml, Dockerfile, .env
│   └── scanner/            # Flutter app for Android PDA barcode scanners
└── .prettierrc .prettierignore .husky/
```

Run everything from the root: `pnpm dev`, `pnpm build`, `pnpm check`, `pnpm lint`, `pnpm format`.
Anything web-specific goes through `pnpm --filter web <script>`.

The Dockerfile lives at `apps/web/Dockerfile` but its **build context is the repo root**
(it needs the workspace manifest and lockfile):
`docker build -f apps/web/Dockerfile .`

## Tech Stack

- **SvelteKit 3** + **Svelte 5** (runes: `$state`, `$derived`, `$props`)
- **Prisma 7** with PostgreSQL — client generated to `src/lib/prisma/`
- **Better-Auth** for email/password auth
- **Tailwind CSS 4** + **shadcn-svelte** components + **bits-ui** primitives
- **Valibot 1** for input validation in remote functions
- **svelte-sonner** for toast notifications
- **Package manager: pnpm** — always use `pnpm` (not `npm` or `yarn`)

## Data Layer: Remote Functions

All server logic lives in `src/lib/remote/*.remote.ts`. These use SvelteKit's `query()` / `command()` from `$app/server`:

- `query(schema?, handler)` — read-only, cacheable. Call with `.refresh()` to invalidate.
- `command(schema, handler)` — mutations. Call related `query(...).refresh()` after mutating.
- `getRequestEvent()` from `$app/server` gives access to `locals.user` / `locals.session`.
- Valibot schema is the first arg (omit for no-param queries).

```ts
// Parameterized query
export const getOrg = query(v.string(), async (orgId: string) => { ... });

// Command that refreshes a parameterized query
export const createProduction = command(schema, async (data) => {
  ...
  getProductions(data.organizationId).refresh();
});
```

**A `.refresh()` inside a command runs that query on the server and ships its result in the
response, whether any page shows it or not.** For a heavy list (`getAssets`, `getBundles`,
`getBundleTemplates`, `getInventorySummary`, `getProducts`, `getProductCatalog`) that is
megabytes per click: one tick on the take-back list sent 2.2 MB, which over a slow line took
over ten seconds. So the page names what it holds and the server refreshes only that:
`command(…).updates(...EQUIPMENT_VIEWS)` on the client (`#lib/equipment-views.ts`) with
`refreshEquipmentViews(change)` on the server (`src/lib/remote/equipment-views.ts`), and the same
for products with `PRODUCT_VIEWS` / `refreshProductViews`. The server side handles every
query in the list (refresh or `ignore()`), because one the client names and the server
leaves alone fails on the client. Every command that touches units, kits, the catalogue,
inspections or a stocktake's corrections goes through it — **a new one does too, and every call
site passes the list**; a call without it refreshes nothing on that page. Light, single-record
queries (`getBundleTypeSpec`, `getLocations`, a product's own manufacturer list) are still
refreshed directly.

**What a list query returns is sent once per row.** Never `organization: true` where units, kits or
productions are listed: the row carries the org's IBAN, tax number and billing templates, and went
to every member, a DEVICE_VIEWER included — use `ORG_SUMMARY_SELECT`
(`services/org-summary.ts`). `getMyOrgs`/`getOrg` blank those fields below ADMIN (`orgForRole`).
The heavy lists carry products and shelves as `LIST_PRODUCT` / `LIST_LOCATION` (no timestamps)
and return through `shareRepeated` (`services/share-repeated.ts`), which makes rows naming the
same product, shelf or org share one object, so devalue writes it once: the device list went
from 627 to 248 KB on 234 units.

Auth guard pattern used in every remote file:

```ts
async function requireAuth() {
	const event = await getRequestEvent();
	if (!event?.locals.user) throw new Error('Unauthorized');
	return event.locals.user;
}
```

## Remote Files

| File                                          | Exports                                                                                                                                                                                                                                   |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/remote/orgs.remote.ts`               | `getMyOrgs`, `getOrg`, `getOrgUsers`, `getOrgWithMembers`, `createOrg`, `addUserToOrg`, `removeUserFromOrg`, `updateMemberRole`, `getAllUsers`, `setUserAdmin`                                                                            |
| `src/lib/remote/assets.remote.ts`             | `getAssets`, `getInventorySummary`, `getManufacturers`, `getProducts`, `createAssets`, `getAssetHistory`, `getBundles`, `getBundle`, `createBundle`, `addAssetToBundle`, `removeAssetFromBundle`                                          |
| `src/lib/remote/productions.remote.ts`        | `getProductions`, `getProduction`, `createProduction`, `addAssetToProduction`, `approveProductionItems`, `declineProductionItems`, `getPendingApprovals`, `addBundleToProduction`, `addCrewMember`, `removeCrewMember`, `getCalendarData` |
| `src/lib/remote/licenses.remote.ts`           | `getLicenses`, `getLicenseStatus`, `revealLicenseCredentials`, `setLicenseCredentials`, `clearLicenseCredentials`                                                                                                                         |
| `src/lib/remote/invitations.remote.ts`        | `getSignUpStatus`, `getInvitationPreview`, `getSignUpSettings`, `setSignUpEnabled`, `getInvitations`, `inviteUser`, `resendInvitation`, `revokeInvitation`                                                                                |
| `src/lib/remote/addresses.remote.ts`          | `getKnownAddresses` — feeds the picker in `AddressInput`; a pick copies the values, owners never share an `Address` row                                                                                                                   |
| `src/lib/remote/service-catalog.remote.ts`    | `getServiceCatalog` and CRUD for `ServiceCategory` / `OrgService` — the org's price list for service lines (Personal, Transport …); a line copies from it and never points back                                                           |
| `src/lib/remote/stocktakes.remote.ts`         | `getStocktakes`, `getStocktake`, `getStocktakePreview`, `createStocktake`, `scanStocktakeCode`, `tickStocktake`, `setStocktakeCount`, `closeStocktake`, `applyStocktakeAction`, `recountStocktake` …                                      |
| `src/lib/remote/legal.remote.ts`              | `getLegalSettings`, `saveLegalDocument`, `getDpaOverview`, `acceptDpa` — the operator's legal texts and each org's acceptance of the AVV                                                                                                  |
| `src/lib/remote/production-checks.remote.ts`  | `getProductionChecks`, `getProductionCheck`, `startProductionCheck`, `scanProductionCheck`, `tickProductionCheck`, `closeCheck`, `confirmCheckReceipt`, `reportCheckReturn`, `getHandoverTodos` — see "Loans: handover and checks"        |
| `src/lib/remote/production-handout.remote.ts` | `getProductionHandout`, `getHandoutSummary`, `scanProductionHandout`, `setProductionHandoutDone`, `setProductionHandoutLine`, `packProductionCase` — see "Loans" and "Pack cases"                                                         |
| `src/lib/remote/equipment-sheets.remote.ts`   | `streamEquipmentSheet` — a `query.live` that yields progress, then the delivery note or packing list PDF; see "Delivery note and packing list"                                                                                            |
| `src/lib/remote/product-documents.remote.ts`  | `getProductDocuments`, `addProductDocument`, `updateProductDocument`, `removeProductDocument` — a product's PDFs, public by design (see `services/product-documents.ts`)                                                                  |
| `src/lib/remote/rental-terms.remote.ts`       | `getRentalTerms`, `saveRentalTerms`, `setRentalTermsEnabled`, `getLoanRentalTerms` — an org's rental terms (Miet-AGB), see "Rental terms"                                                                                                 |
| `src/lib/remote/cabling.remote.ts`            | `getCabling`, `searchCablingProducts` and the commands for areas, devices, cables, DMX lines and universes — see "Cabling plan"                                                                                                           |
| `src/lib/remote/inspections.remote.ts`        | `getInspectionTypes`, `getOverdueAssets` (a row per unit and type), `getAssetInspections`, `logInspection`, `deleteInspection`, `setInspectionInterval` — see "Inspections"                                                               |

## External API (`/api/v1`)

Remote functions live at hashed `/_app/remote/<hash>/<name>` URLs that change on every build,
so they cannot serve non-SvelteKit clients. Those go through `/api/v1` instead.

**`apps/web/openapi.yaml` is the contract, not documentation written afterwards.** Both sides
are generated from it:

- `pnpm --filter web openapi:types` → `src/lib/api/schema.d.ts`, which every `+server.ts`
  handler types its response against. A handler that drifts from the spec fails `pnpm check`.
- `cd apps/scanner && dart run swagger_parser && dart run build_runner build` → the Dart client.

`pnpm lint` runs `redocly lint openapi.yaml` first. `pnpm --filter web openapi:preview` serves
browsable docs; `/api/v1/openapi.json` serves the spec itself.

**MANDATORY when changing `/api/v1`:** edit `openapi.yaml` first, then regenerate both sides.

- Endpoints: `src/routes/api/v1/**/+server.ts`
- Helpers: `src/lib/server/api.ts` (`requireApiUser`, `apiError`, `handleApi`)
- Prisma → response mapping: `src/lib/server/services/api-mappers.ts`. **Never return Prisma
  payloads directly** — they carry fields the API doesn't promise, so a new column would
  silently widen every response.

## Errors

A remote function reports every failure with `appError(status, code, params?)` from
`src/lib/errors.ts`. **Never `throw new Error()` from server code a user can reach** — SvelteKit
turns a plain Error into a bare 500 "Internal Error" and the message never leaves the server, which
is how a one-letter avatar label used to look like a crash.

Three pieces, each with one job:

| File                                    | Holds                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------- |
| `src/lib/errors.ts`                     | the `AppErrorCode` union, `appError`, `errorCodeOf`/`errorParamsOf`    |
| `src/lib/error-messages.svelte.ts`      | the wording for every code, and the only copy of it                    |
| `getErrorMessage` in `src/lib/utils.ts` | what call sites use: code → translated text, else the server's message |

The code is the contract and the wording is not, which is what makes the text translatable: it
lives in a `.svelte.ts` module so wuchale extracts it (see the i18n section), and both sides read
the same table — `appError` on the server for logs and the error page, `getErrorMessage` on the
client for the toast. So `toast.error(getErrorMessage(err))` at a call site already renders German;
nothing has to be passed through by hand.

**Adding a failure:** add the code to the union, add its message to the switch, call
`appError(409, 'your_code', [value])`. The `never` in the switch's default branch means `pnpm check`
fails until the message exists, and the German goes in `de.po` like any other string. Values are
interpolated by position — `${p0}`, `${p1}` — so no message is assembled from fragments.

This mirrors `/api/v1`, which has always answered `{ error: { code, message } }` and lets the
scanner localise from the code (`describeError` in the Flutter client). The two code lists stay
separate: `/api/v1`'s are published in `openapi.yaml` and can't change without a spec revision,
these are internal to the web client.

Deliberately left as plain `throw`: `src/lib/server/stickers/config.ts` (guards behind the form's
own validation — the endpoint wraps whatever they say in `sticker_config_invalid`), and outright
misconfiguration such as a missing `BETTER_AUTH_SECRET` or an unreachable S3 bucket, which no user
can act on.

**Validation a user can hit while typing belongs on the client**, not behind a round trip — see
`src/lib/org-identity.svelte.ts`, which checks the three unique org fields against
`getOrgIdentityInUse()` and formats the message from the same table the server would have used.

## Service Layer

Logic needed by both remote functions and `/api/v1` lives in `src/lib/server/services/`:

- `access.ts` — `requireAuth`, `userOrgIds`, `isSystemAdmin`. Both surfaces scope reads through
  these so the API can never see more than the web UI.
- `checkout.ts` — `performScan`, `performBulkCheckout`. Framework-agnostic: they take a user id
  and report touched records via `affected`, and the caller decides what to invalidate
  (`query().refresh()` only means something in the remote-function layer).
- `products.ts` — `updateProduct`, `updateCategory`, `setProductPorts`, `deleteProduct`,
  `mergeProducts`, `revertCatalogChange`: every change to a product or category, with
  `productControl`, the catalog log and `applyInspectionRequirement`. `manufacturers.ts`
  (find-or-create, rename, merge) and `setConnectorMains` in `connectors.ts` likewise. Behind
  the web's commands and `/api/v1/products`, `/manufacturers`, `/connectors`, `/categories`
  and `/catalog-log`, so an assistant with a system admin's token can tidy the catalog under
  the web's rules. A new editable field goes here, then into both schemas.

## Licenses

A product with `isLicense` is software, not a device: its units are booked, checked out and
returned like any other asset, and each carries credentials (a license key, or username and
password, plus a note) in `LicenseCredential` — a table of its own so no `include` on assets can
carry them anywhere by accident.

- Sealed with AES-256-GCM by `src/lib/server/secrets.ts`, keyed by **`CREDENTIALS_ENCRYPTION_KEY`**
  (any long random string). It is deliberately not derived from `BETTER_AUTH_SECRET`, which gets
  rotated; losing or changing this one makes every stored key unreadable. Read through
  `$app/env/private` (declared in `src/env.ts`), so a dev server picks up a newly added value without a restart.
- `src/lib/remote/licenses.remote.ts` is the only door. `revealLicenseCredentials` is a
  _command_ so no cache or refresh ever fetches a key, and it writes `CREDENTIALS_REVEALED` into
  the asset's history with the grounds it was allowed on.
- Who may reveal (`revealGrants` in `src/lib/server/services/licenses.ts`): MEMBER+ of the org
  whose location keeps the license, or crew / MEMBER+ of a production it is **checked out** to.
  VIEWER or DEVICE_VIEWER alone is not enough. Editing takes ADMIN of the owning org, and the form is write-only.
- The Devices page's type select (Devices / Licenses / Cables) lists licenses with who has each
  one; the table never reveals a key. The production page offers the
  credentials on checked-out license items.

## Auth & Session

- `src/lib/server/auth.ts` — Better-Auth init + exports `prisma` client (use this everywhere, not a separate Prisma instance).
  Built through a `createAuth()` factory so `auth` is typed as the _configured_ instance —
  `ReturnType<typeof betterAuth>` erases plugin endpoints like `auth.api.deviceApprove`.
  Plugins: `bearer()` (turns `Authorization: Bearer <token>` into the session cookie, which is
  why `/api/v1` endpoints need no auth code of their own) and `deviceAuthorization()` (RFC 8628,
  so a PDA can be paired without typing a password).
- `src/hooks.server.ts` — populates `event.locals.user` and `event.locals.session` on every request; also loads wuchale catalogs and sets locale per request
- `src/routes/+layout.server.ts` — passes `user`, `session`, `isAdmin`, and `locale` to all pages via `data`
- `src/routes/+layout.ts` — loads wuchale catalog on the client; re-exports all server layout data
- Auth routes: `/auth/login`, `/auth/register`
- API handler: `/api/auth/[...all]/+server.ts`

## Who gets in: sign-up, invitations, orgs

The catalog is shared between orgs, so an account is a write permission of sorts. The gate is
on **accounts**, and system admins decide it:

- **Sign-up is closed by default** (`SystemSettings.signUpEnabled`, one row, switched on
  `/admin/users`). The very first account of an install always gets through and becomes system
  admin, otherwise nobody could ever flip the switch.
- **An invitation works either way.** `Invitation` stores only the SHA-256 of the link token,
  is tied to one email address, runs out after 14 days and is single-use. The account it creates
  starts out verified, because the link already proved the mailbox, and lands in the invited org
  with the invited role. System admins invite from `/admin/users`; an org OWNER invites into
  their own org simply by adding an address that has no account yet (`addUserToOrg` falls back
  to `issueInvitation`). The link is shown to the inviter once, since it cannot be recovered.
- **`createOrg` is open to every account**, and the creator becomes OWNER. Who gets in is
  settled at sign-up; past that an account without an org can do nothing, so making it ask
  someone for one only adds a step. An account with no org is kept on the dashboard, which
  says exactly this (`hasOrg` in `+layout.server.ts`, the guard in `+layout.ts`).

The gate itself is `src/lib/server/signup-gate.ts`, called from `databaseHooks.user.create` in
`auth.ts` rather than from the `/sign-up/email` route, so a second way of creating accounts
cannot arrive without passing it. It takes the Prisma client as an argument because `auth.ts`
is its caller and the services import `prisma` from there. The register form sends the token as
an extra body field (`inviteToken`); better-auth's refusal comes back with our `code`
(`SIGNUP_DISABLED`, `INVITATION_INVALID`, `INVITATION_EMAIL_MISMATCH`), which the register
page maps to translated text.

`getSignUpStatus` and `getInvitationPreview` are the only remote functions meant to be called
signed out. They work because a remote request carries the _calling page's_ path, and the
guard in `hooks.server.ts` lets `/auth/*` through.

## Legal pages and personal data

Technikpool is open source, so the imprint, privacy policy and terms are the **operator's**, not
the project's. `LegalDocument` holds one row per kind: an `externalUrl` (wins, and `/legal/<slug>`
redirects to it) or one Markdown `body`, in whatever language the operator writes. It is one text
on purpose, because two copies of a legal text can say different things. System admins edit them at
`/admin/legal`. `legalLinks()` in `src/lib/server/services/legal.ts` is the one list, used by
the layout data (the sign-in pages' footer and the user menu), the register form's notice and
`GET /api/v1/legal` (the scanner's Settings). A kind with neither a URL nor a body is linked nowhere.
`/legal/*` is public. `src/lib/server/markdown.ts` escapes raw HTML, drops images and allows
only http(s)/mailto/tel/relative links, because the result is shown to signed-out visitors.
Templates for the operator (AVV, privacy policy, terms) are in `docs/legal/`. The scanner's own
store privacy page is `docs/privacy/`, served by GitHub Pages.

- **The data processing agreement (AVV) is accepted in the app.** It is the fourth kind,
  `DPA`, and is text only. `currentDpa()` hashes it, and that hash is the version.
  `pendingDpaFor()` in the layout data makes `DpaGate` ask every org OWNER until their org has a
  `DpaAcceptance` for that hash. System admins are never asked, since they run the server.
  Acceptances are append-only and keep the full text plus the org and user names, so they survive
  both deletions. Each acceptance becomes a PDF (`src/lib/server/dpa-pdf.ts`), stored outside the public S3 prefix, mailed to whoever accepted and served only by `/api/dpa-acceptances/[id]` (org OWNER or system admin). The overview is on
  `/admin/legal`.
- **Deleting an account never deletes history.** `AssetTransaction`, `CatalogTransaction`,
  `Stocktake.createdBy/closedBy`, `StocktakeCount` and `StocktakeEvent` null their user
  (`onDelete: SetNull`), and every place that names one goes through `userLabel()`
  (`src/lib/user-label.svelte.ts`), which shows "Deleted account". A new relation to `User` that
  records who did something follows the same rule.
- Users delete themselves from `/profile` through better-auth's `deleteUser`, with their password.
  Admins delete from `/admin/users`. Both paths ask `accountDeletionBlocker`
  (`services/account-deletion.ts`), which refuses to delete the last system admin or the only OWNER
  of an org.
- `src/lib/server/cleanup.ts` runs hourly and deletes expired sessions (they hold IP address and
  user agent), verifications, device codes, and invitations that are more than 30 days past expiry.
- The background-removal model is **self-hosted**. `scripts/fetch-imgly-assets.mjs` (run by
  `build` and `dev`) downloads it into `static/imgly/`, which is gitignored and about 200 MB, and
  checks each chunk's hash. The worker points `publicPath` there, so no user's IP address goes to
  IMG.LY.

## Customer info link (`/share/…`)

A production can hand its customer a link to a page with the booked equipment (APPROVED and
CHECKED_OUT items), the products' PDFs and a packing checklist whose ticks live in the visitor's
localStorage only. `/share` is in the `publicPaths` of `hooks.server.ts` and renders without the app
shell. The URL is the credential, signed like the calendar feed rather than stored
(`src/lib/server/services/production-share.ts`): HMAC over the production id and
`Production.shareLinkVersion`, so the team can show it again at any time, and replacing or
withdrawing it bumps the version and kills every older link. It stops opening 30 days after the
production's end. The page gets `ShareView` (`src/lib/production-share.ts`) and nothing else — no
prices, no customer record. Created from the "Customer link" menu on the production page (MEMBER+).

## Kits inside kits

A bundle can sit in exactly one other bundle, **one level deep** (`AssetBundle.parentBundleId`):
the PowerCon set in the FOH case. A kit holding kits goes into none, and nesting across orgs is
refused; the pure rules are in `src/lib/bundle-nesting.ts` (`nestingRefusal`, `inBookedKit`,
`bookedKitFor`, `kitAssetsWhere`). An inner kit follows the outer one's location.

- **Booking keeps one column.** Booking the outer kit stamps its id as `sourceBundleId` on the
  inner kit's units too; the inner kit is read off `Asset.bundleId`, the outer one off that kit's
  `parentBundleId`, so a list heads an inner unit by its own kit (`ListKit.parent`) and still
  counts it in the outer one. The inner kit can also be booked alone, and the outer then counts as
  incomplete. "Still in its booked kit" is `inBookedKit`, never `bundleId === sourceBundleId`.
- **Bundle types count kit types.** `bundleTypeSpec` lines carry `kind` and `key` (a product id
  or `bundle:<templateId>`), and every spec helper counts by `key`.
- **Shown:** one line on the case label ("1× PowerCon-Set") and one tile on the inventory list;
  expanded on the delivery note, packing list, Kiste checken and the stocktake. The bundle
  overview names an inner kit's outer one ("in FOH Case") in place of its shelf.
- **Copying** an outer kit (`duplicateBundle`, `planBundleCopy`) gives every copy a kit of each
  inner kit's type: with "from stock" a free one comes off the shelf whole (in no kit, holding
  none, nothing out), else one is built, its units drawn from the same pool as the outer kit's.
- **Converting to a device** (`convertBundleToAccessories`) refuses a kit that holds kits
  (`bundle_convert_has_kits`); an inner kit converted leaves its device in the outer kit.
- Plan and what comes next (swapping interchangeable units, pack cases):
  `docs/plans/bundles-nested-swap-packcases.md`.

## Cable colours (Kabelfarben)

An org marks its cables with a colour of tape per length: one scheme per org, by length only,
in bands (`CableColorBand`: "up to `maxLengthCm`", a palette key or a colour of its own with
name and `#rrggbb`). Kept by ADMIN+ on the org page, no versions. Plan:
`docs/plans/kabelfarben.md`.

- **Nothing is stored on a unit.** Its colour is always the band of its **owner's** scheme
  that the product's `lengthCm` falls in (`cableBandFor` in `#lib/cable-colors.ts`), so a lent
  cable shows the lender's colour and a changed scheme reaches every list at once.
- **Who sees a scheme** (`mayReadCableColors`, `visibleCableColorSchemes` in
  `services/cable-colors.ts`): members of the org, and members of an org that a unit of it is
  lent to. `getCableColorSchemes()` hands a page all of them in one request; `CableColorDot`
  (`#lib/components/ui/cable-color`) draws a unit's dot from it.
- **Shown** next to cables on the Devices list, a unit's page, a kit's contents, the
  board by location, the planner, the hand-out/take-back/check lists and the stocktake; found
  by the search (`cableColorTerms`: the name as shown plus the palette key and its German
  name); on delivery note, packing list and the org's lists as "Kabelfarbe …" with a legend
  per owner at the end (`sheetCableColors`); on the customer link with the legend; as a
  legend card on the production page. The scanner reads `GET /api/v1/cable-colors` and works
  the colour out itself. Not on the case label — the printer is black only.
- Palette names are translated in `#lib/cable-colors.svelte.ts`; the PDFs use the German ones
  from `#lib/cable-colors.ts`.

## A device's panel: signals, port names, DMX modes

The groundwork for a cabling plan (which cable goes from which port to which). Per product,
like the rest of the panel, and changed under the same rule (`assertMayDescribe` in
`services/products.ts`: a first entry is open to any org member, changing one follows
`productControl`), logged whole in the catalog log and revertable there.

- **`ProductPort.signal`** — what a line carries (`PORT_SIGNALS` in `#lib/ports.ts`: `audio`,
  `aes50`, `speaker`, `dmx`, `ethernet`, `sdi`, `hdmi`, `power`, `usb`, `other`). Stored, because
  the connector cannot say it: an etherCON is AES50 on a stagebox and Ethernet on a switch. The
  form fills one in from the connector and the department (`suggestPortSignal`) and never over
  a choice somebody made; display names in `#lib/port-signals.svelte.ts`.
- **`ProductPort.namePattern`** — the ports of a line one by one: `#` counts from 1
  (`In #` → In 1 … In 16), `#9` from 9, `@` runs A, B, C. Without one the label is numbered.
  `portNames` is the one rule (tested in `ports.test.ts`); `/api/v1` sends the result as
  `ProductPort.names`. The product editor shows label and pattern as **one field**: text with a
  placeholder is stored as the pattern and the label becomes the range it names ("In 1–16",
  `portLineFields`), plain text is the label as before. An audio XLR is suggested as "Input"
  (socket) or "Output" (plug).
- **`DmxMode`** — a fixture's modes with their channel count, in order; the first is the one a
  plan starts with. Shown in the product editor for Light products and wherever modes exist.
  `setProductDmxModes` (service and remote), `dmxModes` on `CatalogProduct` and
  `ProductUpdateRequest`.

## Cabling plan (Verkabelung)

`/productions/[id]/cabling` — what is plugged into what, the cables between, and the DMX patch
that follows from them. It sits beside the bookings and changes no unit. Plan:
`docs/plans/verkabelung.md` (step 3: book cables from the plan; step 4: tick off by scanner,
import from the stand-alone planner).

- **Tables**: `CablingArea` (FOH, Bühne …), `CablingDevice` (always a catalogue product — its
  ports are the product's panel; `productionItemId` links a booked unit, a venue's desk has
  none), `CablingConnection` (port name to port name, number, cable type, length, status
  `planned|laid|tested`), `CablingUniverse` (name and address layout per universe). Port labels
  and an output's universe are JSON by port name on the device.
- **Rules are pure** in `#lib/cabling.ts`, tested in `cabling.test.ts`: `devicePorts` (names via
  `portNames`, direction from the label's words, else `portFlow`, network/AES50 both ways),
  `analyzePlan` (signal and direction clashes, double use, adapters, missing type/length, DMX,
  IPs, `??` open points — findings are codes, worded in `#lib/cabling-issues.svelte.ts`),
  `flowLayout` (the signal flow drawing), `connectCandidates`, `numberCables`, `dmxChain`.
  The page runs `analyzePlan` itself on what `getCabling` sent, so checks answer while typing.
- **DMX**: an output with a universe starts a line; DMX cables are followed out → in through
  each fixture's Thru. Pinned addresses first, the rest in line order on the universe's grid
  (`alignNext`); "same address as" shares a fixture's address and is counted once. Footprint:
  `dmxChannels`, else the chosen mode, else the product's first mode.
- **Access** (`services/cabling.ts`): read as the production; change as MEMBER+ of its org, its
  crew or a system admin (`requireCablingWrite`); nothing on a cancelled one. All in
  `cabling.remote.ts`; every command refreshes `getCabling` only.
- Print: `/productions/[id]/cabling/print` (cable list, patch per device, DMX patch, network,
  cables to pack, signal flow, open points; chosen by checkbox).

## Swapping linked units (Austausch)

Units stay fixed-linked — a unit in its kit, an accessory on its unit — but whoever packs takes the
one at hand. So when a unit X is **handed out** (`performScan` / `performBulkCheckout`: handout lists,
scanner session) or **found in a case check** (`scanIntoCase`, `POST /api/v1/case-checks/{kind}/{id}/scans`)
in the place of a linked unit Y of the same product and org, the two **swap places**: X takes Y's
(kit, or parent), Y takes X's old one, or becomes loose on its own shelf if X was loose. No
prompt; the result carries `swap` (`ScanSwap`), both histories get `SWAPPED`. Never on take-back,
for a kit's sticker or in a stocktake (`CheckoutOptions.swap: false`).

- **Rules** are pure in `src/lib/unit-swap.ts` (`swapRefusal`, `swapPlacements`, `bookedWithPlace`,
  `swapBookingClash`, `seeksSwap`); the database half is `services/unit-swap.ts` (`swapCheck`,
  `applySwap`). X must be `AVAILABLE` and not out, Y not out, accessories stay one level deep, and
  the product must not be `Product.notInterchangeable` (editable like the name: `productControl`,
  catalog log, `PATCH /api/v1/products/{id}`).
- **Handing out** is the stand-in rule extended (`findStandIns` in `checkout.ts`): a loose booked
  unit is replaced as before; failing that, an APPROVED item booked with its place
  (`bookedWithPlace`: the kit it is still in, inner kits included, or the parent it still hangs
  off) is taken over by X after the swap. A unit whose own kit or parent is booked joins that
  booking instead.
- **Bookings follow the place.** Open bookings of either unit that were made through its place
  move to the unit now in it; the rest stay. The swap is refused when that would leave a unit with
  two overlapping bookings (`swapBookingClash`).
- **Case check**: only a unit the case still lacks (not ticked, not away), only for `canRecord`.

**A whole kit stands in too.** Ring 1 is booked, ring 2's number (own tag or case tag) is handed
out: the booking moves to ring 2. Ring 1's items go, ring 2's units are booked APPROVED under
its own id as booking it would (inner kits along; an inner kit replaced alone is booked alone),
and the ordinary checkout follows. Both kits keep their contents, and both kits' units get
`KIT_REPLACED` (`took_over` / `released`). Pure rules in `src/lib/kit-swap.ts`
(`bookedKitItems`, `kitSwapDecision`, `kitSwapPlan`, `wholeKits`), the database half in
`services/kit-swap.ts` (`standInForKit`), called from `performBulkCheckout` for every kit the
selection holds whole — a kit scan, a handout-list scan, a bulk checkout. `CheckoutOptions.kitSwap`
follows `swap`, so take-back never moves a booking. Same bundle type and org; of several booked
kits the lowest number nothing has gone out of. A kit already booked here just goes out. Refused
(`kit_started`, `kit_unavailable`, `params` = both kits' names) when everything booked of the
type is started, or when a unit of it is out or booked elsewhere for overlapping days.
`notInterchangeable` is not asked: it guards a pair inside a kit, and a whole kit keeps its pairs. The
result carries `kitSwap` (`ScanKitSwap`; `kitSwaps` on a batch).

## Containers and pack cases (Behälter, Pack-Kisten)

`Product.isContainer` ("Behälter") marks a box things travel in, edited like the other product
fields (`productControl`, catalog log, `PATCH /api/v1/products/{id}`). What a container unit means
depends on where it is:

- **In a fixed bundle it is that bundle's case** (the Flyht Pro WP Safe Box of the Command Wing
  kit), and **its tag is the bundle's number**: `kitByTag` / `bundleByCode` in
  `services/asset-lookup.ts` resolve it to the kit, and every scan path asks them _before_ taking a
  code for a unit — handout, take-back, production check, case check, stocktake, bundle scan-into.
  Booking only the empty case means taking it out of the bundle first; there is no prompt. A bundle
  with its own `AssetBundle.tag` keeps it (both codes work, the label prints the own tag); one with
  neither has no code (DMX rings). Of two containers the lowest unit number is the case
  (`bundleCaseUnit`, pure in `#lib/bundle-case.ts`); the bundle page hints at the other. Shown as
  "Number: …" on the bundle pages and "Case of …" on the unit's.
- **In no bundle it is a pack case** (Transflex crate, `isPackCaseUnit` in `#lib/pack-cases.ts`).
  It holds contents only during one production, so the assignment is on the booking:
  `ProductionItem.packedInItemId` points at the case's own `ProductionItem` on the same production
  (a self-relation, `SetNull` when the case's booking goes). Cases nest without depth limit but
  never in a circle (`packRefusal`). A fixed bundle may go into a pack case as a whole.

**Packing happens on the handout list** (web and scanner). Opening a case is the client's state, not
the production's (two people pack two cases): a scan carries the open case
(`HandoutScanRequest.packInto`); scanning a case answers `ScanResult.packCase`, and with another case
open the client asks "into it, or open instead?". By hand, `packIntoCase`
(`POST /api/v1/productions/{id}/packing`) puts units, part of a counted line or whole kits in, or
with `caseAssetId: null` takes them out. **Packed is handed out**: what goes in, and the case, is
checked out (even unbooked — the ordinary `performScan` path books own-side units).

- **Lists group by case.** Items and lines carry `packCase` (the case they are listed under — its own
  for a case — with `path`, the cases around it). `listSections` (web, `#lib/production-list.ts`) and
  `_sections` (scanner) put a section per case first, nested, headed by the case's own row, then
  "Loose" in the old sections; check lists too. A counted line's key carries its case, so packing
  part of one splits it (`pickToPack`: units already out first). Delivery note and packing list group
  the same way ("Kiste 3 (Transflex 60×40) · in Kiste 1", then "Lose · …").
- **Take-back**: a case scanned is booked back and its remaining contents (inner cases' too) are
  offered as a checklist; what is unticked stays out. A unit coming back (or its checkout undone)
  clears its `packedInItemId`, so a case is empty once all is back.
- **Label**: `GET /api/v1/productions/{id}/packing/{caseAssetId}/label` — "Kiste 3", the production
  and the case's product, its contents (an inner case or kit as one line), through the case label's
  renderer. The scanner prints it from the case heading's ⋮ or the open-case banner.
- **Billing** is unchanged: a case is a unit, and is billed if its product has a price.

## Case labels (Kistenetikett)

A kit, or a unit with its accessories (the same "case" as Kiste checken), gets a label for its
outside: the name centred on top as large as it fits (`fitTitle`: two lines, a long word broken
by German syllables — `hyphenate.ts`, the `hyphen` package — where that sets it clearly larger
or evens the lines), the contents, and a footer with the logo (else the org name) left, centred
on the band, and the DataMatrix right with its tag turned upright beside it. A kit's own case
(its container) is left off the contents unless `includeCase`, as on the inventory list. The
large label sets a short list in larger type (`largestList`, never at the cost of a cut name),
or with `layout=grid` draws tiles with each product's picture, dithered to 1 bit in
`case-label-logo.ts` (`labelPictures`, through the PDFs' thumbnail cache) at the size
`gridPictureBox` says. The small label carries the contents only where they fit
(`contents=auto`; `always` cuts them short with a "weitere Positionen" line, `never` prints the
name alone), and `CaseLabel.contentsShown` tells the scanner which it got. Graphics go out in
ZPL's ASCII compression, which keeps a photo's ZPL small enough for the Labelary URL. The
scanner keeps the options per device (`labelOptionsProvider`). Identical units are one line;
accessories under them read "je 1× … insg. 4×" where every unit carries the same
(`caseLabelLines`). A list too long for one label continues on the next (one `^XA…^XZ` each,
`labelCount` in the response): the title only on the first, the footer only on the last, and
never tearing a unit from its accessories
when the block fits on a label of its own. Rendered as **ZPL** (a Honeywell PC42E-T in its ZPL emulation, ZSim — ours has a 300 dpi
head) by `src/lib/server/case-label-zpl.ts`. The layout is worked out in 203 dpi dots and every
number is scaled as the ZPL is written (`scaled`), so `?dpmm=12` draws the same label for 300 dpi;
logo and pictures are rastered at the printer's dots (`printerBox`). The scanner keeps the
resolution with the printer's address (Settings, default 300 dpi); the logo becomes a 1-bit `^GFA`
in `case-label-logo.ts`. Two rolls: `large` 100×150 mm and `small` 76×50 mm (`LABEL_SIZES`). A kit's code is its own tag, else its case's
(the container in it, `bundleNumber`); a pack case's per-production label goes through the same
renderer (see "Containers and pack cases").

**Only the scanner prints**, because the server runs where the warehouse network cannot be
reached. `GET /api/v1/case-checks/{kind}/{id}/label` hands over the ZPL, and the app writes it
to the printer's raw port 9100 (`lib/print/label_printer.dart`, printer address under
Settings, per device). On the way it sets each label across the whole print head and moves it
in to where the centred roll sits (`centredOnHead`: `^PW` = head width, `^LH` = half the
difference): given a `^PW` narrower than its head the PC42E-T places the image somewhere of its
own, and a small label came out 6–9 mm off with its code cut. The server's ZPL stays
label-sized, so the previews need no such step. The preview is Labelary: the app posts the ZPL to `api.labelary.com`
for a PNG, and `previewUrl` opens `labelary.com/viewer.html` with the ZPL in the query string.
Both send the label's text to Labelary, which is why the screen says so — unless the server
has **`LABEL_RENDER_URL`** (a zebrash-api, `deinticketshop/zebrash-api`, internal network only):
then `CaseLabel.previews` carries one PNG per label from it and the app shows those instead
(`renderPreviews` in `case-label-request.ts`). Its third path segment is dots per millimetre,
not dpi, and the image needs `user: root`. A tile whose product has no picture shows its
count large in its place. Text widths are
estimated from per-glyph widths measured off Labelary's ^A0 (`GLYPH`, plus 8% `SLACK`), since
nothing on the printer reports them; long contents names wrap to a second row rather than being cut. Label text is German, like
the PDFs.

## Delivery note and packing list

Both are PDFs from one renderer (`src/lib/server/equipment-sheet-pdf.ts`, data in
`services/equipment-sheet.ts`): same letterhead and table, identical units collapsed into one
line with their tags, a bundle as one line with its contents. The delivery note groups by
category and is addressed to the customer; the packing list groups by **shelf** (lent units one
section per lender) and, with `?org=`, holds only that org's units on that org's letterhead —
what a lender packs. Only what can ship is listed (no PENDING, DECLINED or CANCELLED items).

The production page gets them through `streamEquipmentSheet`, because a sheet full of pictures
takes a while: it reports progress (`SheetDownload` in `#lib/equipment-sheet-download.svelte.ts`,
drawn by `SheetProgress`) and hands over the bytes. The tab is opened on the click and filled
afterwards, since a tab opened after an `await` is a blocked popup. Each click passes a fresh
`request`, or the live query's cache would answer with the previous PDF. The plain GET routes
stay for links and bookmarks.

A kit's **inventory list** (Inventarliste, for the lid of its case) is a PDF of its own:
`/assets/bundles/[id]/inventory-list?size=a4|a5&layout=grid|list`, always landscape, offered by
a menu on the bundle page. Pictures and counts only, no tags or serials: one tile per product
and accessory set (`inventoryTiles` in `src/lib/server/bundle-inventory-pdf.ts`), accessories
as "je 1× …" underneath. Data and access (as `getBundle`) in `services/bundle-inventory.ts`.
Both renderers shrink pictures through `pdf-thumbnail.ts`, cached per size.

## Service lines on offers and invoices

`OfferItem`/`InvoiceItem.kind` is `EQUIPMENT` (built from the production, rebuilt by every
"update from production") or `SERVICE` (typed in on the document, never touched by an update or
counted by the staleness check). A service line is `quantity × unitPrice`, and × `dayCount` too
when `perDay`, so `repriceForDays` in `offers.remote.ts` reprices both kinds on a day-count
change. Its `category*` columns snapshot a per-org `ServiceCategory`, not a `Category`, and
`categorySortOrder`/`position` decide where it prints: `groupBillingItems` puts service sections
after the equipment and never merges two service lines. Every copy of a document (revision,
copy to customer, invoice) goes through `copyItem`, so a new item column has to be added there.

A service line may go without a section (`categoryId` null): it prints under "Sonstiges", after
every section. Its price may be negative — a deduction ("Abzug defektes Gerät −5 €"); the
e-invoice writes that as a negative quantity at a positive price, since EN 16931 forbids a
negative price (BR-27), and `billingDocumentIssues` refuses a document whose lines sum below zero
(that would be a credit note).

**Collective lines and 0,00 € lines.** `Offer`/`Invoice.lineGroups` (JSON,
`BillingLineGroup[]`: id, label, keys) folds every equipment line whose `groupKey`
(`product:<id>` / `bundle:<id>`) is in `keys` into one line "1 pauschal" with the contents in small
print — kept by key, not by item, so "update from production" leaves it be and a further unit
joins it. `hideZeroLines` leaves 0,00 € lines off (default on; documents issued before the column
keep them). Both are applied inside `groupBillingItems` (its `layout` argument), so the web view,
the PDF and the XML agree; the PDF and the XML read `printedSections()`, the web view shows hidden
lines dimmed. A collective line sits in its first member's section, and section subtotals follow.
Edited on a draft by selecting lines (`groupBillingLines`, `updateBillingLineGroup`,
`ungroupBillingLines`, `setHideZeroLines`); every copy of a document carries both columns
(`layoutColumns`).

**Offer to sign.** `/api/billing-documents/offers/[id]?signature=1` ("PDF to sign" on the offer
page) renders the offer with a line for the customer to sign the order on
(`acceptanceSignature` in `generateBillingPdf`). It is never archived: a finalized offer is
rendered again from what it froze on finalizing, and the archived PDF stays as issued.

## Rental terms (Miet-AGB)

Each org may keep its own rental terms. Rules in `src/lib/server/services/rental-terms.ts`; the
pure citation sentence is `rentalTermsNote` in `src/lib/rental-terms-text.ts`.

- **Off until an ADMIN+ switches them on** (card on `/orgs/[id]`). The first switch-on copies
  `src/lib/server/rental-terms-default.md` into the org, so a release that rewords the default
  never changes an org's terms. The default is written for business and private customers alike
  and carries no "this is a template" disclaimer.
- **Versions are append-only.** Every save is a `RentalTermsVersion`;
  `Organization.rentalTermsVersionId` points at the one in force (null = off).
  `{org}`, `{orgAddress}`, `{paymentTermsDays}` are filled in **when a version is saved**, so a
  version's text never moves; the card says when the org's details changed since and a save
  would pick them up. Versions are numbered 1, 2, 3 … per org, and
  `/rental-terms/<org slug>/<number>` shows any of them signed out (public path).
- **Where they show.** The offer is where they become part of the contract, so the offer PDF
  attaches them in full (`pdf-markdown.ts`, shared with the DPA PDF). Offers and invoices cite
  them in their **closing text**: the default presets end in a sentence with `{rentalTermsDate}`
  and `{rentalTermsUrl}`, which an org can reword like the rest of the preset. Those two stay in
  a draft's text and are filled in on the PDF and, for good, on finalizing (`applyRentalTerms`);
  without terms the line holding them is dropped. The ZUGFeRD `IncludedNote` (BT-22), the
  delivery note (above the signatures, replacing the generic liability sentence) and the
  customer link cite them with fixed wording.
- **Which version a document names** (`documentRentalTermsVersionId`): fixed on the offer/invoice
  when it is finalized. An offer takes the version in force; an invoice its offer's, else the
  production's latest finalized offer's, else the one in force. Delivery note and `/share`
  follow the same rule as an invoice. Drafts follow live, like their previews.
- **Lending between orgs.** Before `sendLoanRequests` asks a lender with terms, the borrowing
  org has to agree to that version once (`RentalTermsAcceptance`, append-only, names kept as
  text). The request dialog lists the open ones; `LoanRequest.rentalTermsAcceptanceId` records
  which agreement each send went under, and the lender's approval dialog shows it. Requests sent
  before a lender had terms, and reopened cancellations, are never held back.

## E-invoices (ZUGFeRD)

An invoice is issued as a **ZUGFeRD 2 / Factur-X PDF in the EN 16931 profile**: the archived PDF
is PDF/A-3b and carries the CII XML as `factur-x.xml`, which is what a recipient's software
books. `finalizeInvoice` passes `{ eInvoice }` to `generateBillingPdf` and records
`Invoice.eInvoiceProfile` (`ZUGFERD_EN16931`), which is what the "E-invoice" badge on the
invoice page and list reads; draft previews never get the XML, and invoices sent before this
keep their plain PDF and a null profile. Code in `src/lib/server/einvoice/`:
`model.ts` (invoice → EN 16931 terms, pure), `cii.ts` (→ XML, in the XSD's element order),
`pdfa3.ts` (XMP, sRGB output intent, attachment).

- **The sums come from `billingTotals`** (`src/lib/billing-totals.ts`), in cents and rounded where
  EN 16931 rounds. The page, the lists, the PDF and the XML all read it; a second copy of the
  arithmetic is how a printed total and its XML end up a cent apart.
- **The XML's lines are the PDF's lines** (`groupBillingItems`), so position 3 is position 3 on
  paper. Equipment is quantity = units, price per unit for the billed days. A price that would
  not multiply back to the line total exactly is written for the whole quantity
  (`BasisQuantity`), since Mustang recalculates every line.
- **The customer's address is stored apart** on the invoice (`customerAddressLine1`,
  `customerPostalCode`, `customerCity`, `customerCountry`) next to the printed
  `customerAddress`, copied from the customer's `Address` on conversion and on "Edit customer".
  `billingDocumentIssues` refuses an invoice without them. Countries are always `DE` for now —
  `Address` has no country, and the app knows no reverse charge.
- A Kleinunternehmer invoice is VAT category `E` with the §19 reason.
- Not built: XRechnung (pure XML for public-sector customers, needs a Leitweg-ID as BT-10),
  credit notes / cancellations (type 381/384), receiving e-invoices.

`pnpm test` covers the model. `pnpm --filter web test:einvoice` also renders sample invoices
and runs Mustang's validator (EN 16931 schematron + veraPDF) over them: it fetches the pinned
Mustang CLI into `apps/web/.mustang/` (`scripts/fetch-mustang.mjs`, SHA-256-checked) and needs
`java` 11+. Its XRechnung notices (BR-DE-\*) are expected and do not fail the check.

## Inspections (Prüfarten)

There are several **inspection types** (`InspectionType`, a shared list like categories):
electrical (DGUV V3), lifting equipment, visual check, calibration — seeded with fixed ids
(`INSPECTION_TYPE_IDS` in `src/lib/inspection-due.ts`). Everything below is **per type**. The plan
for what comes next (qualifications, check-in visual check, test bench) is
`docs/plans/pruefarten.md`.

Nobody sets a due date. People record inspections (or delete one entered by mistake), and
`inspectionDue` derives each type's date from the unit's `AssetInspectionSchedule` (interval per
type; no row = not tracked for it) and its latest `Inspection` of that type by `performedAt`:
never inspected → due since the unit was created; latest failed → due on that day; otherwise
latest + interval. `schedule.nextDue` and `Asset.nextInspectionDue` (the earliest over all types,
so lists can sort) are written only by `refreshInspectionDue` in `services/inspections.ts`. A
failed inspection sets the unit to its type's `failStatus` (BROKEN, MAINTENANCE, DECOMMISSIONED);
deleting it does not undo that. Both are logged (`INSPECTED`, `INSPECTION_DELETED`, with
`inspectionTypeId`; entries without one are electrical). Recording takes ADMIN+ of the unit's
org. The service is shared with `/api/v1/inspections`; a request without `typeId` is electrical,
and the old single-type API fields (`requiresInspection`, `inspectionRequired`,
`inspectionIntervalMonths`) are the electrical type's, so older scanners keep working.

**Which units are tracked at all** is a catalog fact: `CategoryInspectionType` is the category's
default, `ProductInspectionType` (a row with `required`; no row = follow the category) overrides
it per type, and a licence needs none (`requiredInspectionTypes`). An org's interval per type is
`OrgInspectionInterval` (no row = the type's `defaultIntervalMonths`; a row with null = track
none), and `OrgProductInspectionInterval` sets it for one product (Kabeltrommeln every 6 months).
A unit's own interval (`AssetInspectionSchedule.overrideMonths`) is the exception.
`schedule.intervalMonths` is the one in force — own, else org+product, else org, else type —
and `reconcileSchedules` is the one place that creates, moves or drops schedules: a unit has
one exactly where its product needs the type and an interval applies, or it has its own. So a
changed org or product interval reaches every unit that follows it at once. New units get theirs
from `initialInspection`. Changing a requirement, a product's category, the licence flag, or
merging products runs `applyInspectionRequirement` (reconcile for those products); pass the
changed `typeIds` so untouched types are left alone. **Who records it.** A type with `requiresQualification` is recorded by a member holding a valid
`MemberQualification` for it in the unit's org (per membership, ADMIN+ maintains them in the
member list; `services/qualifications.ts`), under their own name, and the title is snapshotted
on the `Inspection` (`qualification`, `performedById`). An outside firm's inspection is
entered with `external: true` plus the firm's name and qualification, by any ADMIN+. The types
themselves are edited on `/admin/inspection-types` (system admin; a new default interval is
reconciled into orgs without their own).

**Around a loan.** Booking a unit back from a production (`checkout.ts`) calls
`recordReturnChecks`: a passed visual check for units whose product needs the visual type and that
are not broken or in maintenance — whoever takes it back and reports nothing has looked at it.
`reportDefect` (`/api/v1/defects`, the take-back list's warning button) is a failed visual check
with a note, by any MEMBER+. Handing out never refuses an overdue unit: handout items carry
`inspectionOverdue` and a checkout scan `overdueInspections`, and the sheets
(`equipment-sheet.ts`, `inspectionProof`) and the customer link print each type's "gültig bis".
Catalog-log fields are
`inspection:<typeId>` (old entries: `requiresInspection` = electrical). Categories are
system-admin; a product's answers follow `productControl` like its name.

`Connector.mains` marks a connector that carries mains voltage (set in the migration by family,
editable on `/admin/connectors`; a new connector inherits it from its family, `familyIsMains`).
A product with one — on its panel, at a cable end or on a loom's way (`mainsConnectorNames`) —
that is not marked as needing inspection gets `MainsHint` on its page and its units' pages, with
a button that marks it.

## Stocktakes (Inventur)

"Inventory" is taken (the catalogue, the scanner's Inventory tab), so counting stock is a
**stocktake** in code and English UI, **Inventur** in German. Rules live in
`src/lib/server/services/stocktake.ts`, shared by `stocktakes.remote.ts` and `/api/v1/stocktakes`.

- **The list is live while open.** A stocktake stores only its scope (org + optional
  locations/categories/products, plus `assetIds` on a recount). Every read resolves it against
  the assets _as they are now_ (`resolveScope`): a unit with a tag, an accessory, a bundle member
  or a unit with accessories is an individual item, loose untagged units are a number per product
  and location, and a unit `CHECKED_OUT` right now is accounted for (`out`), not missing. So a
  unit registered or moved into the scope during the count appears, one retired or moved out
  disappears, and there is no "added later". Accessories come along regardless of the filter.
  Only ticks are stored (`StocktakeItem` rows with `foundAt`) and `overlay` lays them over the
  resolved list; `expected` on a stored row is provisional until closing.
- **Counting changes no asset.** A scan ticks a unit (or records it as `unexpected`, with a
  reason); a bundle tag ticks nothing and returns the members to confirm, a unit with
  accessories returns those. Whoever ticked a unit owns the tick — only they can untick or
  annotate it. Loose counts are per counter + location (`StocktakeCount`) and summed.
- **Closing is final**: it writes the list of that moment into `StocktakeItem`/`StocktakeLine`
  (the snapshot is taken at the end, not the start), so a closed report never moves again, and
  writes one `STOCKTAKE_COUNTED` entry per unit of the org into its history; ticks and counts
  stay in `StocktakeEvent`. The corrections (mark missing
  unavailable, restore found, move to where found, flag maintenance/broken) are separate
  actions on the closed report, each applied once (`appliedActions`), computed against the
  assets as they are _now_ (`actionCandidates`). Cancelling an open one deletes it.
- MEMBER+ of the org may do all of it. Print at `/stocktakes/[id]/print`, CSV at
  `/stocktakes/[id]/export.csv`.

## Loans: handover and checks (Prüfen)

The **Scan** page (`/checkout`, "Scannen" — it books both ways, so it is no longer called
Ausgabe) and the scanner's session both check a lent unit out and back in. Rules in
`src/lib/server/services/production-check.ts` and `checkout.ts`, shared with `/api/v1`.

- **The lender hands over by scanning.** A MEMBER+ of the unit's org may check it out to
  another org's production without any right there, but only if the production has it booked
  and approved — or, once a loan stands (the production holds an approved unit of that org),
  any further unit of its own: packing finds a cable nobody booked, and the lender is who would
  have approved it. Such units go out `CHECKED_OUT` at once, their history marked
  `addedByLender`, and the lender's handout list offers the name search for them
  (`books` in `handoutScope`). Without a loan it is `not_approved`. `productionTargets` lists those productions with
  `checkoutRole: 'lender'`. Taking it back is the ordinary scan onto a location.
- **The borrower's two steps are columns, not statuses**: `ProductionItem.receivedAt` and
  `returnReportedAt`. Every "is it out?" list keeps asking `CHECKED_OUT`, so none of them had
  to change. Both reset when the unit goes out again. Someone on both sides (MEMBER+ of the
  production's org, or its crew) receives it with the scan itself.
- **A check** (`ProductionCheck`/`ProductionCheckTick`) ticks units against the production's
  APPROVED + CHECKED_OUT list and changes nothing. It is stored and shared, like a stocktake,
  because several people check one production at once, and it can be repeated at will.
  It belongs to one side: the production's own org sees every unit, a lending org only its own.
  The list comes in sections (`group` on each item, sorted by it): own units by the location
  they are kept on, lent units one section per lending org.
  Closing writes `PRODUCTION_CHECKED` into each unit's history. On the production's side the
  check is where ticked lent units are confirmed received (`HANDOVER_RECEIVED`) and later
  reported sent back (`RETURN_REPORTED`, only once received).
- The dashboard's "Handovers" (`handoverTodos`) lists receipts to confirm and reported returns
  still to scan in.

**One list, three meanings.** Checking, handing out (Ausgabe, `/productions/[id]/checkout`)
and taking back (Rücknahme, `/productions/[id]/checkin`) all work through the same list
(`services/production-list.ts`, client half `#lib/production-list.ts`, drawn by
`#lib/components/production-list`; in the scanner `ProductionListScreen`). A unit is scanned or
ticked by hand; units told apart by nothing (no tag, no kit, no accessories) are one **counted
line** per product, shelf and owner, so twenty cables are a number, not twenty rows. Only what a
tick means differs: a check stores it, a handout list _is_ the booking — tick = `CHECKED_OUT`
(untick: back to `APPROVED`, history `CHECKOUT_UNDONE`), on the take-back list tick = back onto
the unit's own location. `services/production-handout.ts` goes through `checkout.ts` for all of
it, so stand-ins, accessories and the lender rules apply unchanged. The Scan page and the
scanner's setup open these lists for a production; only a location target is still a plain run
of scans. The mode is `checkout | checkin` everywhere — `return` is a Dart keyword. The take-back list also holds
what is booked but was never handed out; ticking such a unit books the checkout first, then the
return. A handout list is seen from a **side** (`HandoutSide`, `?org=` on the web): the
production's own (everything the user books), or one lending org's (only its units, by shelf —
its packing list). `packTodos` feeds the dashboard's "To pack for others" (productions starting
within 7 days); the productions list's "Pack" button opens the same list at any time, and the
production page's owner filter (`?org=` again) carries over to the printed packing list.

## Who may change a product

`productControl` in `src/lib/server/services/product-control.ts` is the one rule behind
renaming, recategorizing, merging away, deleting, and replacing a picture:

- a system admin, always
- otherwise an org ADMIN/OWNER who admins **every** org holding units of the product
- a product nobody holds units of answers to `Product.createdById` alone. Rows older than the
  column have no creator, which leaves them to system admins.

**One product per name and manufacturer**, ignoring case and blanks: the expression index
`Product_manufacturer_name_key` (raw SQL in its migration — Prisma can't express it and leaves it
alone), with `assertProductNameFree` (`services/product-name.ts`) in front of it so the user reads
which name is taken. A new path that creates a product or changes its name or maker calls it.

A **first** picture is open to any MEMBER+, replacing or clearing one is not. Prices are
per-org (`OrgProductPrice`) and unaffected by any of this.

Every change is in `CatalogTransaction`, and `/admin/catalog-log` can revert a
`PRODUCT_UPDATED` entry (`revertCatalogChange`). It reverts field by field and only where the
product still holds the value that entry wrote, and logs the revert as a new entry with
`revertOf`, so the log is never rewritten. Merges and deletes record no "before" and cannot be
reverted.

## Internationalisation (wuchale)

The app supports **German** (default) and **English** via [wuchale](https://wuchale.dev/) — a compile-time i18n toolkit.

**How it works:** wuchale extracts translatable strings at build time (no runtime key lookups). Strings in Svelte templates and `<script>` blocks are extracted automatically; variables, enums, and internal identifiers stay in English.

**Files:**

- `wuchale.config.js` — config: `locales: ['en', 'de']`, SvelteKit adapter
- `src/locales/en.po` — English source strings (auto-updated by wuchale)
- `src/locales/de.po` — German translations (edit this to add/fix translations)
- `src/locales/main.loader.svelte.js` / `main.loader.server.svelte.js` — generated loaders (do not edit)

**Locale state:** stored in the `locale` cookie (defaults to `de`). The DE/EN switcher in the header sets the cookie and reloads.

**Workflow — after adding new user-facing strings:**

**While `pnpm dev` is running, extraction is automatic.** The `wuchale()` Vite plugin extracts
on save and writes the new `msgid`s into `en.po`/`de.po` within a fraction of a second. Do not
run the CLI as well: two extractors writing the same catalogs is the only way they can disagree,
and the disagreement is invisible until a string renders in the wrong place.

Only when no dev server is running:

```sh
npx wuchale   # extracts new strings into en.po and de.po
```

Never `npx wuchale --clean` casually — it deletes every obsolete entry, and this project keeps
~140 of them with their German translations so a re-added string recovers its wording.

Either way, fill in the empty `msgstr ""` entries in `de.po`.

**MANDATORY: Never leave translations empty.** Every task that adds or changes user-facing strings
MUST end with every new `msgstr ""` in `de.po` filled in.

**Why the dev server used to need restarting.** wuchale compiles a _numeric catalog slot_ into
every translated string (`$.get(_w_runtime_)(499)`), so a component only renders correctly against
the catalog it was transformed for. An external rewrite of the catalogs can renumber them, and
wuchale's HMR reloads the catalogs but not the modules that index into them — so every string on
an already-transformed page renders one or more positions off. `wuchaleCatalogReload()` in
`vite.config.ts` closes that: every `.po` write forces a full re-transform and reload. It is a
`hotUpdate` hook listed after `wuchale()`, so it runs only once wuchale has re-read and
recompiled the catalog; it used to listen on the file watcher, which fires first, and the pages
were re-transformed against the stale catalog (which is why a second `touch` used to "fix" it).
`hmrDelayThreshold: 200` keeps a hand-filled msgstr saved right after a source edit from being
taken for wuchale's own write and never re-read.

**Nothing else may run wuchale while `pnpm dev` does.** Every process that loads `vite.config.ts`
with the plugin extracts afresh and rewrites `src/locales/.wuchale/*.compiled.js` with slots
numbered from zero; the dev server ignores changes to those files and serves them to modules
numbered against its own index, so every string after the first difference renders off. That is
what `pnpm test` did until the plugin was left out under vitest (`process.env.VITEST`), and it
is what `pnpm build` or `npx wuchale` still do. If strings are shifted, touch any `.svelte`
file the page uses: the dev server recompiles its catalog and the page is right again.

**Extraction rules (what gets extracted):**

- All text content in Svelte markup (except inside `<style>`, `<path>`, `<code>`, `<pre>`)
- Attributes that start with an uppercase letter (e.g. `title="Profile Picture"`)
- Strings inside functions in `<script>` that start with an uppercase letter
- Strings starting with lowercase are **not** extracted — keep internal/technical strings lowercase to avoid extraction

**DO NOT** translate enum values (`OWNER`, `APPROVED`, etc.), variable names, or internal keys — wuchale won't touch them as long as they start with a lowercase letter or are not inside a function.

**A `{#snippet}` inside a component silently ends extraction for everything plain that follows
it.** wuchale accumulates a fragment's messages in one shared slot, and a nested fragment
(`{#snippet}`, and `{#if}`/`{#each}`) flushes and replaces that slot — so text and elements that
come _after_ a snippet in the same component's children are dropped without a warning, along with
their whole subtree. This is how every `<Modal>` written as

```svelte
<Modal …>
	{#snippet description()}…{/snippet}
	<!-- every label and hint in here is lost -->
	<form>…</form>
</Modal>
```

lost its German: the strings go obsolete in `de.po` on the next full extraction and render in
English. **Put the body first and the `{#snippet}` blocks last** (verified against wuchale 0.26 as
well, so it is not a version we can upgrade out of), or wrap the body in an explicit
`{#snippet children()}`, which is order-independent. Blocks and `{…}` expressions are unaffected,
which is why the loss is so easy to miss — half the dialog still translates.

After fixing one, check the strings actually came back:
`grep -A1 'msgid "Your String"' src/locales/de.po` — an entry prefixed `#~` is obsolete, not active,
and its translation is not compiled. Re-added strings recover their old German automatically.

**Server-side strings are not extracted.** `wuchale.config.js` only covers `src/**/*.svelte` and
`src/**/*.svelte.{js,ts}`, so every message thrown from a remote function or `/api/v1` is English
wherever it surfaces. A validation message a user is meant to read belongs on the client — put it
in a `.svelte.ts` module (see `src/lib/org-identity.svelte.ts`) so it lands in the catalogs, and
leave the server's `error(4xx, …)` as the backstop it is.

## Authorization Model

- `user.isAdmin` (DB field) — system-level admin: can manage all orgs, grant/revoke admin
- `OrgMembership.role` — per-org role, a ladder ranked in `src/lib/roles.ts`:
  `DEVICE_VIEWER < VIEWER < MEMBER < ADMIN < OWNER`
- `DEVICE_VIEWER` (the default for new members and invitations) sees the equipment only — no
  productions, customers or prices, except a production they are **crew** on. VIEWER reads
  everything but billing. Offers and invoices are ADMIN+ for reading as well as writing.
- Production reads go through `productionVisibility` / `productionReadWhere` /
  `requireProductionRead` in `access.ts` (VIEWER+ of the org, or its crew), never through
  `userOrgIds`, which is every membership and scopes only the equipment. A VIEWER+ of an org
  whose units are on a production (any status but `DECLINED`) may open it too: read-only,
  customer included, no billing. `productionReadWhere(…, { lent: true })` adds those to a list
  (productions list, calendars); leave it off wherever the list means "our own work" (checkout
  targets, awaiting approvals). `getProductionAudience` shows the owning org who else can see
  a production and why. Changing a production's equipment asks for MEMBER+ of its org
  (`requireEquipmentWrite`), with one exception: someone on its **crew** who is MEMBER+ of an org
  already lending to it (an approved unit on it, `lenderCrewOrgIds`) plans that org's own units —
  planner, add, remove, syncs — and what they add is `APPROVED` at once, history marked
  `addedByLender`. Prices go through
  `readableOrgIds` / `readsOrgRecords`.
- Org `OWNER` role = can manage that org's members
- System admins bypass org membership checks

## Route Structure

```
src/routes/
├── +layout.svelte          # App shell: nav, language switcher, theme toggle, user menu
├── +layout.server.ts       # Loads user, session, isAdmin, locale for all pages
├── +layout.ts              # Client-side wuchale catalog loader; re-exports server data
├── +page.svelte            # Dashboard: pending approvals
├── auth/
│   ├── login/+page.svelte
│   └── register/+page.svelte
├── api/auth/[...all]/+server.ts   # Better-Auth handler
├── orgs/
│   ├── +page.svelte        # List orgs; Manage button for OWNER/admin
│   └── [id]/               # Tabs, one route each, under +layout.svelte (org-access.ts says
│       ├── +page.svelte    #   who sees which): Members (default) · general · equipment
│       ├── general/        #   (+ locations, value) · billing (+ rates) · data (DPA, export,
│       ├── equipment/      #   danger zone). Old /locations, /value, /rates redirect.
│       ├── billing/        #   Settings forms are always open; FormDraft
│       └── data/           #   (form-draft.svelte.ts) enables Save once a field differs.
├── admin/
│   └── users/+page.svelte  # System admin: sign-up switch, invitations, grant/revoke isAdmin
├── inventory/
│   ├── +page.svelte        # Product catalog with stock levels
│   ├── [id]/+page.svelte   # Asset detail
│   └── new/+page.svelte    # Create assets
├── assets/
│   ├── +page.svelte        # Asset list
│   ├── new/+page.svelte
│   └── bundles/
│       ├── +page.svelte
│       ├── new/+page.svelte
│       └── [id]/+page.svelte
├── productions/
│   ├── +page.svelte
│   ├── new/+page.svelte
│   └── [id]/
│       ├── +page.svelte
│       ├── crew-passes/+page.svelte   # Print layout
│       ├── packing-list/+server.ts    # PDF, see "Delivery note and packing list"
│       └── delivery-note/+server.ts   # PDF
├── devices/                # Pair a handheld scanner: QR of the server URL + code entry
│   ├── +page.svelte
│   └── qr.png/+server.ts
├── api/v1/                 # External REST surface — see "External API" above
└── calendar/+page.svelte
```

Print routes (`/crew-passes`, `…/print`) bypass the app header — detected via regex in `+layout.svelte`.

## UI Components

Located in `src/lib/components/ui/`: `button`, `card`, `input`, `label`, `creatable-select`, `data-view`. No shadcn `Select` component — use a native `<select>` styled with Tailwind border/input classes when needed.

## Database Schema Key Points

- `User` — `isAdmin Boolean @default(false)` for system-level admin
- `Organization` — multi-tenant root; has `defaultAssetVisibility`. `slug` is its name in public
  URLs, made once at creation from its short name, else its name (`#lib/org-slug.ts`), and **never changed**, because those URLs are
  printed on offers and invoices
- `OrgMembership` — `userId + organizationId` unique; role enum `OWNER|ADMIN|MEMBER|VIEWER|DEVICE_VIEWER`
- `Asset` — belongs to an org; can be in a `AssetBundle`
- `Asset.orgIndex` — the unit's number in its org ("#123"), assigned by a Postgres `BEFORE INSERT`
  trigger from `Organization.nextAssetIndex`, never reused. Never set it in app code; Prisma's `0` is
  replaced on insert.
- `Production` — belongs to an org; has `ProductionItem[]` (assets) and `ProductionCrew[]` (users)
- `ProductionItem.status` — `PENDING` for cross-org requests, `APPROVED|CHECKED_OUT|RETURNED` otherwise
- `WITHDRAWN` — a lent unit whose lender took its approval back before it went out
  (`withdrawProductionApprovals`, ADMIN+ of the owning org, reason required, borrower mailed).
  Like `DECLINED` it holds nothing and ends the lender's view of the production
  (`LENDING_ITEM_STATUS`); a new "holds nothing" list of statuses needs it too. The production
  page hides such units behind a note under the equipment list.
- `AssetTransaction` — audit log for all asset actions

**MANDATORY:** When adding a new table, ensure that in auth.ts the prefix for the type id is added to the `prefixes` object passed to `extendPrismaClient` (e.g. `Production: 'prdn'`) to maintain consistent prefixed IDs across all tables.

---

# Code Style Guidelines

## Prettier

**MANDATORY:** Use Prettier for consistent code formatting. Run `npx prettier --write .` after changes to format all files. Run `npm run lint` to check for linting errors.

## Svelte 5 Reactivity

**DO** read remote data through a `$derived` — no `onMount`, no `$effect` for fetching, no
manual loading flag of your own. Whether it is awaited depends on who is waiting for it; see
"Loading States" below.

```svelte
let production = $derived(await getProduction(productionId)); // in a detail component let
assetsQuery = $derived(getAssets()); // on a page that must render before it answers
```

**DON'T** use the Svelte 4 pattern of `$state + onMount + loading flag`:

```svelte
// DON'T
let data = $state(null);
let loading = $state(true);
onMount(async () => { data = await getData(); loading = false; });
```

**DO** use `$derived` for reactive route params:

```svelte
const productionId = $derived(page.params.id as string);
```

**DON'T** re-fetch after mutations — `$derived` re-evaluates automatically. Remove manual `refreshXxx()` calls.

**DO** use `SvelteMap` instead of plain `Map` when the map is used reactively in templates.

**DO** import `page` from `$app/state` (`$app/stores` is gone in SvelteKit 3).

## Loading States

**`await` in a component is not local to the line it sits on.** An async `$derived` suspends
the _whole component_ — Svelte registers the suspension against the boundary that encloses the
component, not against the place the value is read. So one slow query holds back the heading,
the buttons and the empty card frames along with the table nobody can draw yet, which is what
used to make a click sit on the previous page for a beat before anything moved.

So a page reads its queries **without awaiting them**:

```svelte
let assetsQuery = $derived(getAssets(orgId)); let assets = $derived(assetsQuery.current ?? []);
```

**Hold the query, not just its `.current`** — two `$derived`s, never
`$derived(getAssets(orgId).current ?? [])`. SvelteKit keeps a query's cache entry alive only
while some proxy for it is (a `FinalizationRegistry`), and a `.current` read inline leaves no
proxy behind. After the next GC the entry is evicted, and every refresh — a command's
server-side `.refresh()` as much as a handler's — lands on a new instance while the page keeps
reading the old one: the save succeeds and nothing on screen moves until a reload. Same in a
template: `{@const q = getX()}` then `{@const x = q.current}`. An `await`ed query is pinned by
the component and is safe.

`current` is the answer once it is here and `undefined` until then, `ready` says which, and
`error` carries a failure. Nothing suspends, so the page is on screen immediately and only the
part that is actually waiting shows a skeleton:

```svelte
{#if !assetsQuery.ready}
	<ContentSkeleton shape="table" count={8} error={assetsQuery.error} />
{:else if assets.length === 0}
	…
{/if}
```

The error goes to the same component because **a query that failed is never going to be ready**:
without it the skeleton would pulse in that spot for ever. `ContentSkeleton`
(`src/lib/components/ui/skeleton/`) draws the shape the data will take — `rows`, `table`,
`cards`, `form`, `block`, `inline`, `text` — and fades in after 120ms, so a page whose data is
already in hand goes straight to the real thing instead of flashing a skeleton at it.

**`ready`, not `loading`.** `loading` is true during a refresh after a mutation as well, and
blanking a table someone is looking at in order to redraw it is worse than letting the old rows
stand for a moment.

**Where the heading _is_ the data** — a detail page for one record — the page is in two files:
`+page.svelte` holds a `<svelte:boundary>` with a `pending` snippet, and the component beside it
(`asset-detail.svelte`, `offer-detail.svelte`, …) takes the id as a prop and awaits in the
ordinary style. Two things to know about that boundary:

- It shows `pending` when it is **created and never again**, so it is wrapped in `{#key id}` —
  without that, opening a second record would sit on the first one's contents until the new one
  arrived.
- Server-side, a boundary with a `pending` snippet renders **only the pending snippet**; its
  children are not rendered at all. That is the trade: the shell arrives immediately, and the
  data comes from the client.

**Print routes keep `await`** (`crew-passes`, `…/print`). A page that is about to be printed should arrive complete, and nobody is
watching it load.

**Shared components answer to the same rule**, because a component that suspends takes the page
that renders it down with it — `BulkActionsBar` held back the whole Devices list for its own
three queries until it stopped awaiting them.

**`pnpm check` does not catch a malformed attribute** like `count={4}error={q.error}`; it
compiles and then fails at render. Load a page you changed before calling it done.

## Links and Paths

**DO** wrap all internal hrefs with `resolve()` from `$app/paths`:

```svelte
import {resolve} from '$app/paths'; href={resolve('productions')}
href={resolve(`productions/${id}/packing-list`)}
```

**DON'T** use bare string hrefs for internal routes: `href="/productions"`.

A path passed to `resolve()` has **no leading slash** (`'productions'`, not `'/productions'`) —
only route IDs start with `/` in SvelteKit 3, so `resolve('/')` and
`resolve('/blog/[slug]', { slug })` keep theirs.

**The lint rule behind this is currently off.** `eslint-plugin-svelte` 3.23 enables
`svelte/no-navigation-without-resolve` only for SvelteKit 1–2, so under Kit 3 it silently checks
nothing, and its `eslint-disable` comments show up as "unused directive" warnings. Keep them:
they are needed again once the plugin supports Kit 3. Until then nothing catches a bare href.

## SvelteKit 3 conventions

- **No `svelte.config.js`.** Kit, compiler and adapter options are passed to `sveltekit({…})` in
  `vite.config.ts`.
- **`#lib`, not `$lib`**: a Node subpath import declared in `package.json`'s `imports`, written
  with the extension — `#lib/utils.js` for `utils.ts`, `#lib/components/ui/button/index.js` for a
  folder. `components.json` still says `$lib` for the shadcn CLI; fix the imports it writes.
- **Environment variables the app reads through SvelteKit are declared in `src/env.ts`**
  (`defineEnvVars`) and imported from `$app/env/private` / `$app/env/public`. `$env/*` and
  `$app/environment` are deprecated; `browser`, `dev` and `building` come from `$app/env`.
- `error(status, message, { code, params })` — the message is always the second argument
  (`appError` does this for you). Redirecting to another origin needs `{ external: true }`.
- `goto` options are `replace` and `reset: false` (no more `replaceState`, `noScroll`,
  `keepFocus`); `refreshAll()` replaces `invalidateAll()`. `page.url` is read-only — copy it
  with `new URL(page.url.href)` before changing it.
- Responses use `Response.json(…)`; Kit's `json()` / `text()` helpers are deprecated.

## Sorting names

Names sort naturally everywhere — "2m" before "10m". In the database the name columns carry the
ICU collation `"natural"` (migration `20260927160000_natural_sort`), so `orderBy: { name }` is
already right; in JS sort with `naturalCompare` from `#lib/sort.js`, never `localeCompare`; in the
scanner with `naturalCompare` from `lib/natural_sort.dart`. **A new text column that lists get
sorted by needs `ALTER COLUMN … TYPE TEXT COLLATE "natural"` in its migration** — Prisma's schema
cannot express a collation and ignores it when diffing, so nothing will remind you.

## Prisma Queries

**DO** use `findUniqueOrThrow` instead of `findUnique` when the record must exist — avoids null-check boilerplate downstream.

## TypeScript Types

**DO** import `type { Prisma } from '@prisma/client'` and use `Prisma.XxxGetPayload<{include: ...}>` for explicit, structural types.

**DON'T** derive component-local type aliases via `NonNullable<Awaited<ReturnType<typeof fn>>>` — use Prisma payload types directly.

## Template Structure

**DO** remove outer loading/not-found guards when using `$derived(await ...)` and `findUniqueOrThrow` — the page renders once data is available:

```svelte
<div class="space-y-8">
	<h1>{production.name}</h1>
	...
</div>
```

**DON'T** wrap the whole template in `{#if loading}...{:else if !data}...{:else}...{/if}`.

## `#each` Keys

**DO** always provide a key in `{#each}` blocks:

```svelte
{#each items as item (item.id)}
{#each users as u (u.id)}
{#each columns as col (col.key)}
{#each items as item, i (i)}   ← index key when no stable id (e.g. form row arrays)
```

**DON'T** use keyless `{#each items as item}`.

## Error Handling

**DO** omit the type annotation in catch blocks and cast when accessing `.message`:

```ts
} catch (err) {
  toast.error((err as Error).message);
}
```

**DON'T** annotate catch params with `any`: `catch (err: any)`.

## Third-party Library Type Declarations

**DO** add a file-level `/* eslint-disable @typescript-eslint/no-explicit-any */` to `.d.ts` files that declare untyped third-party modules (e.g. `src/event-calendar.d.ts`).

## Generic Svelte Components

**DO** use block-level eslint-disable/enable for rules that can't be suppressed with a single `next-line` comment (e.g. multi-line elements):

```svelte
<!-- eslint-disable svelte/no-navigation-without-resolve -->
<a href={passedThroughHref}>...</a>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
```

**DO** add `<!-- eslint-disable-next-line @typescript-eslint/no-explicit-any -->` above the `<script>` tag for generic components that use `any` in their `generics` attribute.

## `goto()` calls

**DO** wrap all `goto()` destinations with `resolve()`:

```ts
import { resolve } from '$app/paths';
goto(resolve('auth/login'));
goto(resolve(`productions/${id}`));
```

**DON'T** use bare string paths: `goto('/auth/login')`.

## Tailwind Class Ordering

**DO** order Tailwind classes: layout → box → typography → colors → borders → states/variants last:

```
border-b bg-background transition-colors last:border-0 hover:bg-muted/30
```

**DON'T** put variant modifiers (`last:`, `hover:`, `focus:`) before base utility classes.

## Element Formatting

**DO** put each attribute on its own line for elements with 3+ attributes, with the closing `>` on the last attribute's line (Svelte convention):

```svelte
<Button variant="secondary" href={resolve(`productions/${id}/packing-list`)} target="_blank"
	>Packing List</Button
>
```

**DON'T** put multiple attributes inline on one long line.

**DO** break long ternary class expressions across lines:

```svelte
class="px-3 py-1.5 {tab === 'assets'
	? 'bg-primary text-primary-foreground'
	: 'bg-background hover:bg-muted'}"
```

---

# What's new (the changelog)

Both apps tell their users what changed, and **both refuse to release without being told**.
The web's list is at `/whats-new` (linked from the user menu, with a dot until this browser
has seen the newest version) and its newest entry is repeated on the dashboard. The scanner's
is under Settings › What's new, with a dismissible banner on the home screen after an update.

| App     | File                                 | Read by                                                           |
| ------- | ------------------------------------ | ----------------------------------------------------------------- |
| Web     | `apps/web/src/lib/changelog.json`    | `src/lib/changelog.ts`, `scripts/release.mjs`                     |
| Scanner | `apps/scanner/assets/changelog.json` | `lib/changelog.dart` (a bundled asset), `scripts/release-app.mjs` |

```json
{ "version": "0.14.0", "date": "2026-09-27", "en": ["…", "…"], "de": ["…", "…"] }
```

**MANDATORY: a release needs its entry first.** `pnpm release` and `pnpm release:app` both
refuse to run unless the changelog's **first** entry is the version being cut — newest first,
so the top entry is also the version the app displays. Write the entry, commit it, then
release. There is no "add it afterwards": the tag is what builds the image and the store
binary, and a user reading What's new is reading whatever shipped in it.

**Both languages, in one file, every time.** The entries are content, not interface copy, so
they deliberately skip wuchale and the ARB catalogues: a release's English and German sit next
to each other where they can be written and reviewed in one pass, instead of one release being
scattered across `en.po`/`de.po` or numbered into `app_en.arb`/`app_de.arb`. The surrounding
chrome ("What's new", "Version {0}") is translated the ordinary way.

**The scanner's entry is also its store text.** `pnpm release:app` writes the newest entry into
`apps/scanner/ios/fastlane/metadata/{de-DE,en-US}/release_notes.txt` as `• ` bullets and commits
them with the version bump — so the App Store's What's New and the app's own cannot drift.
Don't hand-edit those files. (Play gets no release notes: its lanes pass
`skip_upload_metadata: true`.)

**Write what a user would notice**, not what the commit did — the entries read like the commit
subjects in this repo, which are already written that way. The date is the day you tag; nothing
stamps it for you.

`apps/scanner/test/whats_new_test.dart` guards the scanner's file, since a bundled asset that
stops parsing or loses a language fails on the device rather than in the build.

---

# Brand

`brand/mark.svg` is the **single master** for every icon in the repo — corner brackets
(a flightcase's corner protectors, and a scanner's viewfinder) around a T. Nothing else is
hand-drawn: `./scripts/brand.sh` regenerates all of it.

| Output                                         | Consumer                                                 |
| ---------------------------------------------- | -------------------------------------------------------- |
| `apps/web/static/favicon.svg`                  | browser tab (rounded — a tab applies no mask of its own) |
| `apps/web/static/apple-touch-icon.png`         | iOS home-screen bookmark                                 |
| `apps/scanner/assets/icon/icon.png`            | `flutter_launcher_icons` → iOS + legacy Android          |
| `apps/scanner/assets/icon/icon-foreground.png` | Android adaptive icon foreground                         |

```sh
./scripts/brand.sh                                  # from the repo root
cd apps/scanner && dart run flutter_launcher_icons  # then stamp the platform sets
```

The master is **full-bleed square** because iOS and Android apply their own corner mask; a
pre-rounded source shows transparent corners through it. To resize the mark, move the
coordinates — never `stroke-width`, since a thicker bracket reads as a different logo.

---

# Flutter Scanner App (`apps/scanner`)

Android + iOS app. It is built for warehouse PDAs (tested against a Chainway C90; Munbyn resells
the same class of hardware) and falls back to the camera on ordinary phones, so the same build
runs on a rugged handheld, an Android phone and an iPhone. German and English, like the web —
see "Localisation" below.

**The API client is generated** into `lib/api/generated/` from `apps/web/openapi.yaml`. Don't
hand-edit it; regenerate after any spec change:

```sh
cd apps/scanner
dart run swagger_parser && dart run build_runner build
```

## Localisation

`flutter_localizations` + gen_l10n, configured in `l10n.yaml`. `flutter: generate: true` in
`pubspec.yaml` is what makes it run on build; without it `flutter gen-l10n` refuses outright.

- `lib/l10n/app_en.arb` — **the source catalogue.** English is what strings are authored in,
  mirroring the web, where `en.po` is the source and `de.po` the translation.
- `lib/l10n/app_de.arb` — German. Never leave an entry missing: German is the language the
  warehouse actually works in, so a gap here is a gap in production, not a fallback.
- `lib/l10n/generated/` — generated, committed, do not edit.
- `lib/l10n/labels.dart` — server vocabulary (`CHECKED_OUT`, `AVAILABLE`). Kept apart from UI
  copy because the value on the wire never moves; only its display name does.

The generated class is called `S`, so call sites read `S.of(context).lookup` — the same name the
old flat constants class used. Convention is one `final l10n = S.of(context);` per method.
**In an async method, read it before the first `await`**: resuming through a context that may no
longer be mounted is how that ends in a crash rather than a label.

API error text is localised client-side (`describeError` in `lib/api/client.dart`). The API
stays language-neutral — that is what the stable `code` is for — and an unrecognised code falls
back to the server's own message, which may explain something we haven't anticipated.

Language follows the device, with an override persisted by `localeProvider`. The picker is in
Settings _and_ in the pairing screen's app bar, because Settings sits behind pairing and is
therefore unreachable exactly when someone who cannot read the device's language needs it.

## Theme

`lib/theme.dart` is a port of the web's tokens, not a Flutter theme that happens to look
similar. `apps/web/src/routes/layout.css` writes them as oklch with **zero chroma**, so they land
exactly on Tailwind's `neutral` scale and are written here as the hex they resolve to. If a token
moves there, move it here.

The palette has **no accent hue at all**. That's deliberate on the web and matters more on a
handheld: the only colour in the UI is status, so a green or red row means something. Status
lives in a `StatusColors` theme extension — Material's `ColorScheme` carries `error` but has
nothing meaning "this went through", and a scan session is mostly a list of exactly that.

Two places deliberately do **not** follow the theme, both documented where they're defined:

- `OverlayColors` — the camera screen draws over a live video feed, which is neither surface, so
  a theme-following banner would be unreadable half the time.
- The launcher icon, which is dark-tile/light-mark in both themes.

Fonts are **bundled, not fetched** — these devices work in a warehouse and can't rely on a
network at launch. Static Inter instances, not the variable font: Flutter doesn't map
`fontWeight` onto a variable axis without explicit `fontVariations`, so a variable Inter would
silently ignore every `FontWeight` in the codebase.

Theme mode follows the device. The web remembers a per-user choice in `localStorage`; a shared
handheld has no per-user anything.

## Scan intake

Two inputs, one path. **`ScanBus` (`lib/scan/scan_bus.dart`) is the only place a decoded barcode
enters the app**, and every screen listens to it — never to `ScanChannel.scans` directly. That is
what keeps one screen working on all three device classes without knowing which it is on, and it
is where the echo suppression lives, keyed per code with a window that depends on the source: a
trigger fires twice per pull, so **2s** is enough there, while the camera re-reads a label on
every frame it stays in view and gets **10s**. `add()` returns whether the code was passed on, so
a caller with a running count doesn't count the echoes it can't see.

- **Hardware** — the PDA's engine emits scans as Android broadcast Intents. `ScanReceiver.kt`
  registers a BroadcastReceiver and forwards decoded text over an EventChannel. Android only:
  `ScanChannel.isSupported` is false everywhere else and every entry point degrades to nothing
  rather than throwing MissingPluginException.
- **Camera** — `CameraScanScreen` (mobile_scanner) reads codes _into the bus_ rather than
  returning them, so a camera scan reaches the screen behind it through exactly the same path as
  a trigger pull. One-shot for pairing and lookup, continuous for a session.

**The action string and extra key are not knowable in advance** — they differ between PDA vendors
and between firmware revisions of one model. So they are configurable (Settings › Scanner-
Konfiguration), seeded with the pairs we've seen, and the Diagnose screen dumps every broadcast
received with all its extras so the real values can be read off the device. Never hardcode a guess.

Simulate a scan without hardware (works on an emulator too):

```sh
adb shell am broadcast -a com.scanner.broadcast --es data "40000001"
```

## Which input a device uses

`ScanSettings` (`lib/scan/scan_settings.dart`) resolves `ScanMode.auto` into an `effectiveMode`,
and `cameraEnabled` follows from that: a handheld with a real trigger shows **no camera UI at
all**, because a camera button there is only ever a mis-tap.

Android has **no API that answers "does this device have a barcode engine"** — the engine is a
vendor service, invisible until it broadcasts. Two signals stand in, in order of trust:

1. `hardwareSeen` — this device has actually delivered a scan (`hardwareSeenProvider`, persisted).
   Proof, and it outlives any list we maintain.
2. `DeviceIdentity.isKnownPda` — the model is one we know ships an engine: manufacturer/brand
   `sunmi` or `chainway`, or a model containing `c90`. Read over the method channel from Android's
   `Build` (no extra dependency). The C90 is matched by model as well as maker because resellers
   rebrand it — Munbyn sell the same hardware under their own name.

**The list only moves the starting answer; it is not the mechanism.** A PDA missing from it still
switches to trigger-first the moment it delivers its first scan, so a new model costs one tap,
never the feature. Anything unrecognised gets the camera. Settings › Scan-Eingabe overrides the
whole thing (Automatisch / Hardware-Auslöser / Kamera) and shows what the device reported.

`hardwareSeenProvider` is deliberately **separate from `scanModeProvider`**: it flips while a scan
is being delivered, and `scannerConfigProvider` watches the raw mode to decide whether to register
the receiver — sharing one notifier would tear the receiver down at exactly the wrong moment.

## Running against a dev server on a real device

- **Android** — `adb reverse tcp:5179 tcp:5179`, then the device reaches `http://localhost:5179`.
  Cleartext HTTP is off in release builds except for loopback, which is exactly this flow (the
  tunnel is a USB cable). Debug and profile builds override
  `res/xml/network_security_config.xml` with a permissive one, so a LAN address works there —
  use `flutter run --profile` when pointing a phone at `pnpm --filter web dev --host`.
- **iOS** — no `adb reverse` equivalent. Use the Mac's LAN address (`pnpm --filter web dev --host`).
  `NSAllowsLocalNetworking` in `ios/Runner/Info.plist` is what lets ATS allow plain HTTP to a
  private address; everything outside private ranges still requires HTTPS.
- **Both at once** — a `cloudflared`/`ngrok` tunnel. Point `PUBLIC_BETTER_AUTH_BASE_URL` at the
  tunnel URL, since device-code pairing and bearer tokens are issued against that origin.

## Demo mode

App-store reviewers have no Technikpool server to pair with, so `lib/demo/` is a warehouse that
runs on the device. "Explore the demo" on the pairing screen stores `demo://technikpool` as the
base URL like any other pairing, so the whole app — home screen, sign-out, `isPaired` — needs no
knowledge of it; `apiClientProvider` is the single place that branches.

**It intercepts at the Dio layer, not per screen.** `DemoBackend.dio()` resolves every request
from memory, so the generated clients, the error envelopes and every screen behave exactly as
they do against a real server, and the demo cannot drift from the app it demonstrates. Two
consequences worth knowing:

- Responses go through `jsonEncode`/`jsonDecode` rather than `toJson()` alone. A generated
  `toJson` is **shallow** — nested models come back as model instances — and `fromJson` on the
  other side casts them to maps.
- The request body arrives as the model's own `toJson` map, _before_ Dio would have serialised
  it, so `targetType` is still an enum where a server would only ever see a string. `_scan`
  reads it either way.
- `handler.resolve(response, true)` runs the response through `ApiClient`'s own interceptor,
  which is what turns a 404 envelope into an `ApiException`.

`test/demo_backend_test.dart` covers it, because it is the one path with no server behind it to
catch a mistake. Tags run 40000001–40000015 and are printed in Inventory and hinted on Lookup —
a reviewer has no sticker to scan and has to type one.

## Releasing and store uploads

**The server and the app version separately**, because they ship on separate schedules to
separate places, and a fix to one is no reason to move the other's number.

| Command                                                | Bumps                       | Tag              |
| ------------------------------------------------------ | --------------------------- | ---------------- |
| `pnpm release <patch\|minor\|major\|x.y.z>`            | root `package.json`         | `v1.2.3`         |
| `pnpm release:app <patch\|minor\|major\|build\|x.y.z>` | `apps/scanner/pubspec.yaml` | `scanner-v1.2.3` |

Both refuse to run on a dirty tree, and both refuse to run without a changelog entry for the
version being cut (see "What's new"), then commit, tag and push.

`pubspec.yaml`'s `version: x.y.z+n` is the only place a store build's version is decided: it
drives versionName/versionCode on Android and MARKETING_VERSION/CURRENT_PROJECT_VERSION on iOS.
`release:app` always increments the `+n`, because **the build number only ever goes up** — both
stores reject one they have already seen, even for a version that was never released. That is
what `build` is for: it re-cuts the same version with a fresh build number and moves the tag,
which is what a rejected or replaced binary needs.

Deploying the server is Watchtower's job — it pulls the new image itself. There is no upgrade
script any more.

### What the tags trigger

| Tag pattern       | Workflow                               | Result                                                                   |
| ----------------- | -------------------------------------- | ------------------------------------------------------------------------ |
| `v[0-9]*`         | `.github/workflows/docker-publish.yml` | Docker image to Docker Hub                                               |
| `scanner-v[0-9]*` | `.github/workflows/app-release.yml`    | `.aab` to Play, `.ipa` to App Store review, `.apk` on the GitHub release |

The globs are mutually exclusive by design — `v*` would have been enough today, but only because
no other component has a tag yet. Any new component gets its own prefix, and both workflows are
narrow enough that a new prefix can't land in the wrong one.

`app-release.yml` also takes a `workflow_dispatch` with an optional ref, so a failed upload can
be retried without inventing a version bump.

**Each store is switched on by a repository variable**, not by whether its secrets happen to be
set: a release that silently skipped a store would look exactly like one that succeeded. Set
`RELEASE_ANDROID` / `RELEASE_IOS` to `true` under Settings › Secrets and variables › Actions ›
Variables once that store's credentials are in.

Repository secrets the workflow needs:

| Android                     | iOS                              |
| --------------------------- | -------------------------------- |
| `ANDROID_KEYSTORE_BASE64`   | `ASC_KEY_ID`                     |
| `ANDROID_KEYSTORE_PASSWORD` | `ASC_ISSUER_ID`                  |
| `ANDROID_KEY_ALIAS`         | `ASC_KEY_P8` (base64 of the .p8) |
| `ANDROID_KEY_PASSWORD`      | `MATCH_GIT_URL`                  |
| `GOOGLE_PLAY_JSON_KEY`      | `MATCH_PASSWORD`                 |
|                             | `MATCH_GIT_PRIVATE_KEY`          |

`key.properties` is assembled in CI from the four Android secrets rather than being a secret of
its own, so the same file works locally and on a runner without ever being committed. The App
Store Connect key is written to disk for the length of a job and shredded in an `if: always()`
step.

### iOS signing: match

The distribution certificate and App Store profile live in a **separate private git repo**,
encrypted by `match`. Nothing signing-related is a GitHub secret except the passphrase and read
access to that repo, and no `.p12` is ever exported by hand.

Why a second repo rather than base64 secrets: a certificate has to be identical on every machine
that signs. Apple allows very few distribution certificates, and generating a second one to put
on a runner silently invalidates builds signed with the first. match makes one identity and
hands it out; `readonly: true` everywhere except the `certificates` lane means CI can never
create or revoke one.

One-time setup, on a Mac:

```sh
# 1. Create an empty *private* repo, e.g. RuegerEvents/technikpool-certificates.
#    Not this monorepo — read access to signing must be a separate grant.
export MATCH_GIT_URL=git@github.com:RuegerEvents/technikpool-certificates.git
export MATCH_PASSWORD=…            # invent it here; this is what decrypts the repo
export ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_PATH=/path/to/AuthKey_XXXX.p8

cd apps/scanner/ios
bundle exec fastlane certificates   # creates the identity and pushes it, encrypted
bundle exec fastlane validate       # proves both credentials work, uploads nothing
```

`MATCH_GIT_PRIVATE_KEY` is a **read-only deploy key** on the certificates repo, not a PAT: a
deploy key reaches exactly one repo, where a token carries everything its account can see. It is
only for CI — a laptop uses your own git access, and the local `certificates` lane needs write,
which the deploy key deliberately does not have.

`build` deliberately does **not** use `flutter build ipa`: that signs with Xcode's _automatic_
signing, which picks its own profile and ignores the one match installed. Instead Flutter builds
unsigned (`--no-codesign`) and gym archives and signs it, with the profile passed as `xcargs`
build settings. The Xcode project stays on automatic signing and is never rewritten — a second
writer to `project.pbxproj` is how that file ends up corrupted, and a lane that edited it would
leave a developer's tree dirty after every build.

Android has no equivalent: there is no `match` for Play, and the upload keystore is a base64
secret. That is less alarming than it sounds — Play signs the app itself, so this is only the
_upload_ key, and Play support can reset it if it is lost. The app signing key is the one that
can't be.

### The APK on the GitHub release

Most warehouse PDAs ship without Play, and a phone without a Google account cannot install
from it either, so the Android job also puts a plain `.apk` on a GitHub release of the tag
(`technikpool-scanner-1.2.3.apk`, one universal build for every ABI). The `apk` lane builds it
after the Play upload, with the same `key.properties`, and refuses to run without one — an APK
signed with the debug key installs just fine, and only fails on the _next_ update, on the device.
The release's notes are the changelog entry in both languages, so `pnpm release:app`'s check
that the entry exists covers this too.

**Two channels, two signatures.** Play re-signs what it distributes with the app signing key,
while the GitHub APK carries the upload key, so a device updates within its channel and never
across: a Play install cannot take the GitHub APK, or the other way round, until the app is
uninstalled. Keep each device on one channel. (If the app signing key was ever set to the upload
key in the Play Console, the two are the same and this does not apply.)

A `workflow_dispatch` that names a `scanner-v*` tag replaces the asset on that tag's release
(`--clobber`), which is what a `build` re-cut needs. A dispatch from a branch builds the APK and
publishes nothing, since there is no tag to hang a release on.

fastlane lives next to each platform, not at the repo root, because that is where its tooling
expects to be:

| Lane                                           | Does                                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------------- |
| `cd apps/scanner/android && fastlane validate` | Checks the upload key and Play credentials, uploads nothing                       |
| `… fastlane production`                        | **What CI runs.** Builds and publishes to production, full rollout                |
| `… fastlane internal`                          | Builds a signed `.aab` and puts it on the internal track as a draft               |
| `… fastlane promote`                           | Promotes internal → production at 20%, without rebuilding                         |
| `… fastlane apk`                               | Builds the signed universal `.apk` that CI puts on the GitHub release             |
| `cd apps/scanner/ios && fastlane validate`     | Checks the App Store Connect key and the signing identity                         |
| `… fastlane release`                           | **What CI runs.** Uploads, submits for review, releases on approval               |
| `… fastlane beta`                              | Uploads to TestFlight only, submitting nothing                                    |
| `… fastlane resubmit`                          | Re-submits the uploaded build of pubspec's version, withdrawing one still waiting |

**A tagged release goes all the way.** `scanner-v*` publishes to Play production at 100%,
submits to App Store review with automatic release on approval, and puts the APK on a GitHub
release — there is no staging step and no console click between a green build and every
device. Both stores still review, so "published" means queued, not live; and neither review is
something CI can shorten. The GitHub release is the one place it is live the moment the job is
green.

Two consequences worth keeping in mind:

- **The App Store version has to be ready before the tag, except What's New.**
  `ios/fastlane/metadata/<locale>/release_notes.txt` is the only metadata file that exists on
  disk, so deliver uploads just that field per locale and leaves title, description, keywords
  and screenshots alone. **Those two files are generated** — `pnpm release:app` writes them
  from the newest changelog entry, so don't edit them by hand; write the changelog entry
  instead (see "What's new"). Everything else in the listing
  still has to already exist in App Store Connect (screenshots, description, ...), or the
  submission is rejected for incomplete metadata; the workflow log is where that shows up. On
  the very first App Store Connect version for the app there's nothing yet to attach release
  notes to, so deliver logs a warning and skips them rather than failing.
- **`submission_information` is answered in the Fastfile**, not the console. An unanswered
  export-compliance or IDFA question doesn't fail a submission — it silently parks it, which
  looks exactly like a slow review queue. The answers there match
  `ITSAppUsesNonExemptEncryption` in `Info.plist`: the app encrypts nothing itself, and reads
  no advertising id.

A tag cut while the previous version still **waits for review** used to fail: Apple refuses a
new build on a version in the queue, and deliver had already renamed that version to the new
number. `release` now withdraws a waiting submission first (`withdraw_pending_review`), and stops
before changing anything if Apple has already started reviewing. To submit a build that is
already uploaded, run the workflow by hand with `resubmit` ticked and `ref` = `main` — it builds
nothing, skips Android, and runs `fastlane resubmit`.

For a build that should _not_ go straight out, use `fastlane internal` / `fastlane beta` by
hand instead of tagging.

Neither platform's lanes push store metadata: the listings are edited in the consoles, and a lane
that also wrote them would silently revert whatever was changed there. Two exceptions are kept in
the repo: `ios/fastlane/metadata/<locale>/release_notes.txt`, which `pnpm release:app` generates
from the changelog, and `ios/fastlane/review_information/`, which tells a reviewer how to reach
demo mode and is pasted in by hand.

**Secrets, none of which are in the repo** (all gitignored):

- `apps/scanner/android/key.properties` — the Play _upload_ key. See `key.properties.example`.
  Without it a release build silently falls back to debug keys: it runs, it just can't be
  uploaded.
- `apps/scanner/android/play-store-key.json` (or `$GOOGLE_PLAY_JSON_KEY`) — a Play service
  account with "Release manager".
- `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_PATH` — an App Store Connect API key (`.p8`). A key
  rather than an Apple ID because it needs no 2FA prompt, so the same command works in CI.

## Gotchas

- **One platform subscription, fanned out.** `ScanChannel.scans` subscribes to the EventChannel
  once and never cancels it. `EventChannel.receiveBroadcastStream()` builds a new controller per
  call and re-fires the platform's onListen/onCancel, so subscribing per screen means the newest
  listener replaces the Kotlin sink and the first disposal clears it for everyone.
- **The home tabs live in an IndexedStack, so they all stay mounted and all hear every scan.**
  `activeTabProvider` is how a screen knows it is the one in front; without that check, scanning
  during a session also fires a lookup.
- **Typed entry does not go through `ScanBus`.** Retyping a tag by hand is deliberate, and the
  bus would swallow it as an echo.
- **iOS has no `Podfile`** — Flutter resolves the plugins through Swift Package Manager. Don't
  add one back; `flutter build ios` wires it up.
- **iOS signs with `DEVELOPMENT_TEAM = M273PG74WU`** (Hannes Rueger). `flutter create` stamps in
  whichever team Xcode used last, which is not this one — check `ios/Runner.xcodeproj` after any
  regeneration of the iOS target.
- **A `PopupMenuItem` whose value is `null` never fires `onSelected`.** Popping with null is
  how the menu reports being dismissed, so the two are indistinguishable and the item silently
  does nothing. The language menu uses `''` for "follow the device" instead. `RadioGroup` has no
  such limitation, which is why the Settings copy of the same choice can use `Locale?`.
- **`flutter_launcher_icons` corrupts a build setting on every run.** It writes
  `ASSETCATALOG_COMPILER_GENERATE_SWIFT_ASSET_SYMBOL_EXTENSIONS = AppIcon` into
  `ios/Runner.xcodeproj/project.pbxproj`, where the value is a boolean. Set the two occurrences
  back to `YES` after running it.
- **Never run `dart format` over `lib/` wholesale.** It rewrites `lib/api/generated/`, which is
  generated from `openapi.yaml` and deliberately left unformatted. Format the files you touched.
- **`build.yaml` sets `include_if_null: false`.** Optional request fields must be _absent_ when
  unset; better-auth rejects an explicit null where it expects a string or nothing.
- **`compileSdk = 37` must be paired with `compileSdkMinor = 0`.** API 37 ships under Android's
  minor-SDK-version scheme, so the platform installs as `android-37.0`; `compileSdk` alone looks
  for `android-37` and the build fails with "Failed to find target with hash string". Needs
  AGP 9+. `minSdk` is 24, required by `flutter_secure_storage`.
- **Flutter's Gradle migration rewrites `android/app/build.gradle.kts` on build** and will revert
  hand-edited values in `defaultConfig` (it silently put `minSdk` back to `flutter.minSdkVersion`
  once). Re-check the file after a build if you changed something there.
- **Riverpod 3 wraps provider errors in `ProviderException`,** and nests them across dependent
  providers, so `unwrapError` peels those before type-checking. Any new `is ApiException` check
  must go through it or it will silently stop matching.
- **Riverpod 3 retries failed providers automatically.** The policy is set once on `ProviderScope`
  in `main.dart`: retry transport failures and 5xx, give up immediately on 4xx. Retrying a 401
  just burns battery.
- Avoid single-value enums in `openapi.yaml` — they generate unusable Dart identifiers when the
  value isn't a valid identifier (e.g. a URN). Use a documented constant string.
