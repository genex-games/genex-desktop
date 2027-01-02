# Play and the Genex account

Play is genex.games inside the app: its games, tools and assets, the person's Genex account, their
friends, profiles and stats. The sidebar's Play/Create switch opens it; Create is the studio.
What Play sends is in [PRIVACY](../PRIVACY.md#play).

## The account belongs to the app

- Main owns it (`src/main/core/genex-account.ts`): one view the plate, Settings and Publish read
  (signed out, signing in, signed in, or ended), sign-in, cancel and sign-out. It rides on the
  bundled Genex plugin's account: the registry's `appAccount` keeps that account, its credential
  and the account and Publish actions (`GENEX_ACCOUNT_ACTIONS`) while Genex is off, and keeps its
  backend running. Off takes only the agent's tools, MCP servers and skills. Genex can be turned
  off, never removed.
- Sign-in opens genex.games in the browser; two presses open one page, and a cancel while it starts
  wins. When it finishes, Genex turns on unless the person turned it off themselves (the record's
  `turnedOff`).
- Only genex.games refusing the token (a 401 on any account call) ends a sign-in. Offline is never
  signed out: the last account and balance are remembered on this Mac (`studio.genex.me`,
  `studio.genex.credits`); signing out, which Studio asks first, forgets them.
- The sidebar plate: signed out (a quiet generated face, Sign in to Genex), finishing in the
  browser (× cancels), signed in (avatar, name, and in Play beside it the Nex the account may spend
  (`studio:store.coins`, read as Play opens, as the purchase sheet closes and on focus) opening Get
  Nex; nothing beside it in Create; a Pro's name has a PRO tag and their row lights up with their
  nameplate under the pointer), offline (the last account with the offline mark), ended (dimmed,
  Sign in again). Its menu: Profile, Friends, Genex credits with the whole balance (the Genex plugin
  page's Credits tab; at zero Get credits under it, genex.games' dark buy button, opening its
  plans), Nex (Get Nex), Account settings, Sign out.
- Credits show where they are spent, never as a balance by the account: building runs on the
  person's own Claude or ChatGPT plan, and credits pay only for Genex tools. A Genex card on its way
  shows its price (Genex's quote or charge, else the price list's for its operation; none for an
  unlimited account); Approve on a review shows what its next step costs, and Get credits in its
  place when the balance cannot pay. A request Genex refused for too few credits (the plugin reads
  the balance against the price list and records `blocked: credits`) keeps its card, Not enough
  credits with Get credits, then Make it once the balance read on return pays for it, which asks
  the game's chat to make it.
- The sidebar's friends, signed in, in Play and Create: at the sidebar's foot, right on the account
  plate, with the games taking the room above. The word Friends with the requests waiting after it,
  then ↗ (the Friends page), and a chevron that folds them to that one line or opens them again,
  remembered on this Mac for Play and Create alike. Open, each friend in the API's order, their game
  on one green line while they play (no online or offline); a Pro friend's row lights up with their first nameplate under the pointer. A row opens the profile; hovering a friend
  in a game offers Join. About 4½ rows show (at most half the list in a short window), then they
  scroll; faces and names start where the games' and the plate's do. The page is read every 20
  seconds, as genex.games polls. Offline nobody is playing.
- Settings › Genex account: avatar (generated or photo, Regenerate), a Pro's nameplate (New one), name, nickname (`@handle` and
  Edit, once genex.games knows nicknames), credits with Get credits, Sign out by the title. Signed
  out it is the sign-in stage, with the account-card drawing.
- Publish needs only the account: signed out it asks to sign in. It shares no assets: a game's
  assets go to Play one by one from the Assets panel. Multiplayer needs the Genex plugin on, since the
  agent builds it with Genex's tools.

## The dashboard

- Games, Tools and Assets, each with tabs and search (the sidebar's Assets row is hidden until its
  rework, [#654](https://github.com/genex-games/genex-desktop/issues/654)); Recent once something
  was played (opened in the viewer, a native-only game's page shown however it was reached, or a
  native app launched), each row a small rounded-square cover and the title. A
  Recent row takes the newest cover any card or page shows for its game; one still without a cover,
  or whose cover no longer loads, reads its game's page once a window. A game with no cover shows a
  still wire floor (`NoCover.tsx`) on its row and card. Top creators (the last 30 days) above
  Games' tabs, in the order genex.games ranks them. The promo card shows until the first sign-in or
  its ×.
- Assets are square tiles under two switchers: kind (All · 3D · Images · Sounds · Videos, a kind
  read from the whole catalog) and Everyone · Mine (the account's library, Saved/Shared tags, signed
  out a sign-in line). A tile with no thumbnail shows the file the library keeps, by what that file
  is (its content type, else its `ext`, else its address's extension): a picture an `<img>` shows,
  loaded as its tile nears the screen, or a model drawn by the Assets tab's viewer. Main reads the
  file (`studio:assets.file`: https on genex.games' asset hosts, no redirects, 32 MiB, one minute)
  and answers a refusal as a code; tiles on screen draw two at a time, and each picture is kept for
  the session. Main also says the file's format (`fbx`, `gltf`), which picks the 3D loader. A file
  that is too large, redirected, refused (a 4xx other than 408 or 429) or unreadable as a model is
  not tried again; one that failed otherwise (a 5xx, a 408 or 429, offline, a timeout, a lost
  graphics context) is tried when its tile is next on screen, 30 s on, three tries in all. Until
  then, and for sounds, the kind's glyph stays.
  Sounds with a known file play on the tile; Use (on hover) adds the asset to one of the person's
  games (`studio:assets.add`). No Remix or plays on assets.
- A card's five-second clip plays while hovered (after a short dwell). The first row of Games' feed
  plays up to four clips by itself, as genex.games' Featured grid does: after its covers and an
  idle moment, staggered, only while half in view and the window shows (none under the viewer);
  out of view for 10 s a clip lets its decoder go. One pause after the tabs stops every clip and is
  remembered; Reduce Motion, a failed clip or a refused play stops them for the session.
- A read that fails is tried again by itself, so a network not up yet as Genex starts, or genex.games
  restarting, never leaves Play empty until a press. Main reads a GET again after 1 s and 3 s when its
  connection fails or the edge answers 502, 503, 504, 52x or 530 (never a write, never after a
  timeout, never while the computer is offline, and never the store's reads, which a purchase's
  `STORE_SHEET_OPEN_MS` bounds) and logs each failed read in `studio.log` (`genex api <route>: …`). A tab's games, a
  game's page, a profile, and the Assets catalog or library that still failed are read again after
  3 s, 10 s, 30 s and then each minute (never on the timer while offline), and at once when the Mac
  is back online or Genex's window comes forward (`useTriesAgain` in `renderer/ui/use-online.ts`).
  Until its first try again also failed (`QUIET_TRIES`, about 10 s), the failure stays out of sight
  and the screen shows it loading; then "Couldn't load" and Try again show. Offline, the offline
  notice shows at once.
- A card's ⋯ (on the cover's corner while hovered or focused, or a right-click on the card) is
  genex.games' card menu (`src/renderer/play/card-menu/`). The game's owner gets Copy link,
  remixing off or on, Rename, Change link, Change cover, Unpublish and Delete game; an account `/api/me` names
  `isAdmin` also gets, on any game, an Admin block with Mobile support and Edit tags. Anyone else
  gets no ⋯, and neither does a search's card. Featuring stays on genex.games. Its server checks
  every call against its own admin list, so the app only decides what shows
  (`src/shared/play-manage.ts`). A change shows on every card at once. Change cover crops the
  picture to 1536×864 in the renderer and sends it through main (presigned PUT, then commit);
  genex.games may keep the old cover and says why. Change link moves the game to a new address and
  keeps its name (`keepTitle`; genex.games keeps the old one opening it, and refuses a taken or
  reserved link, one past the game's link changes, or one while a publish of the game runs,
  `LinkBusy`); a copy installed here moves to the new link with its saves
  (`NativeInstaller.follow`, also on the update check). On the page of an app-only game (no web
  build), its owner sets Players (Single player or Multiplayer) from the fact itself.
- Friends: requests, playing now (Join), friends, sent, people search, the invite card and whether
  friends see the game the account is in. The invite link (`/api/referrals/me`, on the website
  only) opens genex.games' download page with a card from the account; the card has Copy, Post on
  X and, on a Mac, Share… (its share menu). Its credits are the API's `inviterBonus`. Offline it
  shows the page as last read with nobody playing, and every press waits.
- Profiles: the avatar, name, `@handle`, chips, friends and games. The account's own adds Share
  beside the pencil (a popover: the link preview drawn in the app, its avatar body flat as the
  preview draws it, the link, Copy, Post on X, Share…) and a 7-day strip opening Stats (7, 30 or 90 days; tiles, plays per day, every game; a game's row opens
  its [analytics](#a-games-analytics)).
- Nicknames: a handle is the profile's address, `genex.games/@<handle>` (by id while there is
  none). Its shape (3–20 of a–z, 0–9 and inner dashes) is judged as it is typed
  (`src/shared/handle.ts`, genex.games' rules); whether it is free is genex.games' to say. The
  avatar welcome asks for one once while `/api/me` says `handleChosen: false` (a new account, and
  each older one once, whichever of app or site comes first), and never after; a genex.games
  without handles gets the avatar-only welcome once per account on this Mac.
- Generated avatars come from the account's id (`src/shared/avatar-recipe.ts`, the same recipe
  genex.games draws): a WebGPU body with a 2D fallback, eyes and gear in 2D, 25 frames a second,
  at most 28 avatars a frame, still under Reduce Motion, while idle and under a modal. The
  avatar welcome builds the account's under a beam and offers Regenerate beside Continue.
- Pro nameplates: moving art behind a Pro's name (`src/shared/plate-recipe.ts`): 20 abstract
  pieces, each with its own takes and eight shared dials (zoom, speed, warp, mirror, hue, glow,
  grain, colour steps). The first plate is one of the avatar body's pieces in its colours; New one
  rolls any piece (`studio.genex.plateVariant.<id>`, this Mac only). A light theme draws the piece
  on paper (its lightness turned over: a pale ground, deep colour). A sidebar plate is lit only under
  the pointer, never while its menu is open (always in Settings' preview); WebGPU, a 2D still without it, 30
  frames a second only while lit and on screen, held while idle, under a modal or Reduce Motion.

## A game's analytics

Only a game's creator sees it. It opens from the game's row on the Stats page (profile › the 7-day
strip › Stats; the row's title is the button, and its press area is the whole row) as a page of
Play's own (`PlayPage.GameAnalytics`: the game's slug and the tab); Back returns to Stats.
`openPlayGameAnalytics` (`play/open-play.ts`) brings Play up on one from elsewhere, with the same
Back. genex.games computes every number: Studio asks, checks what came back, and draws it.

- **Tabs** (`renderer/play/game-analytics/tabs.ts`): Overview, Acquisition, Retention, Engagement,
  Events, Revenue and Installs, then Campaign links and SDK set apart at the row's end. Installs is
  listed only for a game with an app build (`hasAppBuild`, in the game the answers describe), or
  while it is the tab shown. The arrows, Home and End move along the row. Beside it, 7 · 30 · 90
  days: on every tab but SDK, whose events are not counted over a period. The period is the Stats
  page's own, one value in the store: a game's page opens on the period chosen there, and Back finds
  Stats as it was left. A report's options (Acquisition's breakdown, attribution and campaign tag;
  Retention's mode, cohort and group; Events' event and split property: `REPORT_OPTIONS`) and the
  SDK tab's origin (the published game or Studio's preview) belong to the page and last while it is
  up. The header names the game, its link with Copy and how many play it now, and a line of facts:
  the days the numbers cover, what changes compare with, how long ago genex.games computed them.
- **What is read, and when.** Only what the tab shown needs, only while it is shown. A report or the
  links list is read as its tab shows, and again the next time it shows once it is two minutes old
  (`REPORT_STALE_MS`, `LINKS_STALE_MS`), when the connection comes back, or at Try again. Another
  period or option is another question: the tab keeps its last answer, dimmed (`data-refreshing`),
  until the new one lands. A failed re-read keeps the last answer with a stale line saying so, and
  the forms keep what was typed; with nothing read yet a failed read says so, or that this computer
  is offline. The SDK tab reads the game's events status as it shows and every 5 seconds after
  (`EVENTS_STATUS_POLL_MS`; not while the window is hidden), and does not dim for it. Leaving what
  was asked for (another tab, period or option, or the page) drops the read on its way. Answers live
  in memory only, for the account that asked, at most 40 reports, 12 links lists and 6 events
  statuses (`REPORTS_KEPT`, `LINKS_KEPT`, `EVENTS_KEPT`; the oldest go first): none reach
  `localStorage`, and a change of account or a sign-out empties them. An answer sent before a save
  or a removal never lands over it; the question is read again while it is shown.
- **Campaign links and funnels.** The Campaign links tab builds a link to the game's page with
  `utm_` tags (`campaignUrl`; a source, a medium and a campaign, with content and term optional) and
  saves it on genex.games, which then counts what it brings; a saved link has Copy and a Remove that
  asks first. The Events tab saves funnels: up to `FUNNEL_STEPS_MAX` steps, each an event,
  optionally with one property at one value (both or neither), done within `FUNNEL_DAYS_MAX` days at
  most. A game keeps at most `CAMPAIGN_LINKS_MAX` (200) links and `FUNNELS_MAX` (20) funnels; a tag
  is at most `CAMPAIGN_TAG_MAX` characters, a funnel's name `FUNNEL_NAME_MAX` and a property's name
  `PROPERTY_NAME_MAX` (`shared/game-analytics-asks.ts`), and main refuses longer text instead of
  cutting it. A saved or removed link changes its list at once; a saved or removed funnel reads the
  Events report shown again. Saving tags a game already keeps answers that link. A save past a limit
  is answered 409 with the contract's `AnalyticsWriteRefusal.Limit` as its `code`: main throws it
  across IPC as the coded error `AnalyticsSaveRefusal.Limit`, and the form says to remove one first
  (typing or a removal clears it); any other refusal is a plain failure to try again. The saves and
  removals answer only Studio's own page (`STUDIO_UI_ONLY`).
- **The read path.** `StudioApi` has seven calls, one channel each: `playGameReport`,
  `playGameEvents`, `playCampaignLinks`, `playCampaignLinkSave`, `playCampaignLinkRemove`,
  `playFunnelSave` and `playFunnelRemove` (`studio:play.game-report`, `.game-events`,
  `.campaign-links`, `.campaign-link-save`, `.campaign-link-remove`, `.funnel-save`,
  `.funnel-remove`; all fixture-safe), registered by `main/ipc/game-analytics.ts` over the client in
  `main/play/game-analytics/`. The renderer names a game by its slug and the rest by values of the
  contract's vocabularies; `asked.ts` checks every field and `routes.ts` builds every path, so no
  page names one. `read.ts` reads as the Genex account and tells apart what the page says
  differently: no token, or a 401 (which ends the sign-in as any account call does), is a sign-in
  needed, and the page shows its signed-out face; a 404 whose body carries `code` `no_game` or
  `no_report` (`ReadKind`) is that answer (not this account's game; no such report, as Installs for
  a game with no app build); a 404 with no code, or one Studio does not know, is "not served yet"
  (`unavailable`), a genex.games with no analytics; a success is read by the report's parser
  (`reports.ts`, `report-<name>.ts`, built on `kit.ts`). Any other status, or a body a parser cannot
  read (the wrong shape, an impossible count such as more payers than players, another game, report
  or option than was asked) throws a `GalleryError` and shows as a failed read, never as "not served
  yet" or as zeros. Nothing is kept in main between calls. A saved link's address is kept only on
  the Play website's origin with the game's own path.
- **Fixtures** (`main/dev/fixture-game-analytics/`): a fixture launch answers every route of the
  fixture account's own games from one made-up game per slug (`sample.ts`), so the reports agree
  with each other and with the game's row on the Stats page: three games (a rich one, the first with
  an app build, a steady one and a young one published two days ago; the `quiet` account's went
  silent two weeks ago and the `fresh` account has the young one alone). Another account's game
  answers `no_game`, Installs for a game with no app build `no_report`. A saved link or funnel lives
  for the launch.
- **The renderer.** The store is `state/game-analytics.ts` (`studio().gameAnalytics`, read with
  `useGameAnalytics`). `GameAnalyticsPage.tsx` is the container: it reads the stores, asks the store
  for what the tab shown needs and hands everything to `AnalyticsFace.tsx`, which draws the header,
  the tabs, the period switch and one face per state of the read (signed out, loading, offline,
  failed, not served yet, no such game, no such report: `data-game-analytics-state`). Each tab has a
  component that draws from props alone, with its pure `*-view.ts` and its copy in `*-words.ts`
  beside it, over a kit (`kit/`: tiles, charts, tables, funnels, heatmaps; a missing or unknown
  value is a dash, never a zero; days are UTC, instants the viewer's own time). The period switch is
  shared with Stats (`PeriodSwitch.tsx`). Styles are `renderer/styles/game-analytics*.css`.
- **Selectors.** Entry: a game's row in `[data-stats-table]` on the Stats page, signed in to a
  fixture account (`STUDIO_FIXTURE_GENEX_ACCOUNT=1`; `quiet`: games silent, `fresh`: one young
  game); its own games only. `[data-game-analytics-open="<slug>"]` (the row's title) →
  `[data-game-analytics-page="<tab>"]`;
  `[data-game-analytics-tab="overview|acquisition|retention|engagement|events|revenue|installs|links|sdk"]`
  (installs only with an app build), `[data-game-analytics-period="7|30|90"]` (none on sdk); the
  panel
  `[data-game-analytics-state="signed-out|offline|loading|failed|unavailable|no_game|no_report|ready"]`
  with `data-refreshing`, `[data-game-analytics-stale]`, `[data-game-analytics-retry]`; tab roots
  `[data-game-analytics-report="<report>"]`, `[data-game-analytics-links]`,
  `[data-game-analytics-sdk]`; inside (prefix `data-game-analytics-`): `section`, `tile`, `switch` →
  `option="<value>"`, `chart`, `table` (`row`, `expand`, `pick`), `funnel`, `bars`, `heatmap`,
  `cohorts`, each `="<id>"`; links: `link-form` (`link-field`, `link-source`, `link-save`,
  `link-refused`), `link-remove="<id>"` → `link-confirm`, `link-keep`; funnels: `new-funnel` →
  `funnel-form` (`field`, `add-step`, `save-funnel`), `funnel-card="<id>"` (`remove-funnel` →
  `remove-yes`, `remove-keep`); `copy-text="<what>"`. Back returns to Stats; the period is Stats'; a
  failed re-read keeps the last numbers with the stale line; sdk re-reads every 5 s; replays mask
  names (`data-analytics-mask`).
- **The contract** is `shared/game-analytics.ts`: its header says what a player, a play, a visit and
  a source are, and lists the wire; `game-analytics-asks.ts` holds what it leaves open (the options
  each report takes, the limits on what is typed). Usage analytics names the page by its tab, never
  the game ([usage analytics](usage-analytics.md#what-leaves)).

## Playing a game

- A game plays in a sandboxed view (`persist:genex-play`) filling the window below the app's bar, a
  48px strip of its own across the top that never covers the game and never fades, as on the
  genex.games game page. The bar is drawn in a transparent view of its own above the game's
  (`renderer/play-bar.html`, `main/play/bar-layout.ts`): back, the name and facts, Like, Comments,
  Share (its icon), Invite a friend (multiplayer games), Remix, Full screen (its icon, once the game
  plays), Exit. Only full screen gives the game the whole window: the game's own, or the bar's Full
  screen, which asks the game's page for that same full screen; Esc ends it and the bar comes back.
  A held Esc gives the bar the keyboard. The browser's focus ring is hidden on the game's canvas (a
  user-origin rule); the keyboard stays with the game, and the page's other focus rings stay. Only Studio's own page and the bar's may post or delete a comment. A single-use ticket in the address's fragment signs the player in; a guest is offered
  sign-in. The rest of the app is inert until the game closes. Closing the window closes it; another
  window over the studio's, another desktop or minimizing leaves it playing (`view-drop.ts`).
- The address that opens a game (`playAddress`, `main/play/game-address.ts`) carries
  `genex_r=1&genex_place=genex_app&genex_surface=<surface>` in its query, before the ticket (or the
  guest marker) in its fragment: genex.games counts a play in the Genex app, and the place in the
  app that led to it, for a creator's Acquisition report (`PlayPlace`, `GenexSurface`). The embed
  SDK leaves `genex_` keys out of what it shows the game. `studio:play.open` takes an optional
  `surface`; a missing one means `other`, and any value that is not a `GenexSurface` is refused.
  Each place passes its own: the Featured tab `featured`, the other feed tabs and the Assets shelf
  `feed`, a search (of games, of assets) `search`, a profile's games `profile`, a friend's Join
  `friends`. Recent, a `genex://` link, a notification and the item shelf count as `other`. A game's
  page remembers the surface that opened it for its Play in browser, and the viewer's Try again
  repeats the surface of the open it retries. No place in Studio sends `remixes`.
- Comments (the count, or the icon alone) opens a modal over the dimmed game: its count as the
  title, genex.games' comments newest first in pages of 20, a footer pinned under the list (Sign in
  signed out, else the field with Post inside it once something is typed; at most 500 characters).
  The account's own comments can be deleted. Main reads and writes them for the game on screen
  (`main/play/comments.ts`); Esc, ✕ or a click outside closes it and the game gets the keyboard back.
- Paying in coin: a game's purchase (the embed SDK's `buy()` or `requestPayment()`) opens Studio's
  own sheet over the dimmed game in the bar's layer (`main/play/viewer-purchase.ts`,
  `renderer/play/PlayPurchase.tsx`), never genex.games' confirm page. The SDK's popup is made hidden,
  at most one per game and only while the viewer may show a sheet; only the game's own top frame's
  counts, its first move ends it, and it never loads the confirm page. While one lives, Play's session
  cancels any request for a confirm page; with none alive it cancels nothing
  (`main/play/purchase-window.ts`, `purchase-address.ts`). Main reads the purchase as the app's Genex
  account, then the coin balance
  only for a purchase the game may ask for, and shows a sheet only for the game on screen while the
  purchase is open to pay (`main/play/coin.ts`); an ask it drops waits 5 seconds like a Cancel.
  Pay counts once the page has shown Ask for a second with no press in it; a press, a held key or the
  window's focus changing starts that second again. Main confirms the purchase it holds, never one the
  page names, and the game learns how it went from its own SDK. Cancel, Esc, ✕ or a click outside
  cancels it on genex.games, and the next sheet waits 5 seconds; a page that reloads or leaves, or a
  viewer that closes, cancels one still unpaid. Its states: Ask (`× N` above one; a game-priced
  payment's terms whole, in a scroll area), Paying, Paid (the receipt and what is left), Not enough
  coin (Get Nex opens genex.games' Buy Nex picker, `/inventory?buy=nex`; once the coin arrives,
  Review; after genex.games refused Pay for want of coin, try again in the game), Sign in (Review
  once signed in), Pending (genex.games has not answered; asked every 2 seconds) and Failed (timed
  out, canceled, refused or refunded). A purchase
  genex.games still holds open never times out sooner than its two minutes after the game asked, by
  the app's own clock, however far that clock runs ahead. Signing in from the sheet signs the bar in
  too. UNCONFIRMED with genex.games: confirming from Studio on the `native_modal` surface, one
  constant (`STUDIO_CONFIRM_SURFACE`). Get Nex's page is the website's own coin page (`playCoinPageUrl`).
  A development profile pointing Studio at another API catches nothing.
- The page stays on Genex games' addresses; a link it opens goes to the browser, at most one every
  few seconds. A coin purchase's popup is the exception above: its confirm address no longer goes to
  the browser.
- Voice chat: a game that asks for a microphone gets the bar's mic switch, remembered per game.
  Main lets the page open the microphone only right after it asked it to, and only on the game's
  own origin.
- Remix clones the game's public source from Genex's git (https only, no hooks or filters; its Git
  LFS files come from the same repository's batch API over https, with no git-lfs needed, and each
  replaces its pointer only once its SHA-256 and size match; a download fails only once it stalls
  for a minute; a failed remix logs why in `studio.log`) into a
  hidden folder. Download links are short-lived, so `lfs.ts` asks for them a hundred objects at a
  time, right before those download, and once more for a link that has run out (its `expires_in` or
  `expires_at` passed, or storage answers 401 or 403); a second refusal fails the remix. Before the
  first byte the games folder's disk must have room for the files still to come, the files' whole size
  once more (the copy's first save puts each into its history) and 1 GiB
  (`LFS_RESERVE_BYTES`), or nothing is made (`PlayRemixRefusal.NoSpace`). When a file fails, the
  copy goes but the files that came whole stay in `.remix-kept.<slug>` in the games folder, each
  named by its SHA-256; the next remix of that game checks each one's size and SHA-256 again and
  downloads only the rest, dropping whatever else is there. The folder goes once the copy is made
  or when another game is remixed. A source with no game in it (no `studio.json`, root page, npm scripts or engine
  project: a creator who never shared its project, `game-source.ts`) makes nothing and says so
  (`PlayRemixRefusal`). Cards and the viewer offer Remix only once main has looked at the source
  (`studio:play.remix-ready`, `remix-ready.ts`: the head commit by `git ls-remote`, its file names by a
  blobless shallow clone, kept by commit in `play-remix-ready.json`). A Mac without Apple's developer
  tools has only a stand-in for Git, which asks to install them; there the app runs its own git
  ([Bundled git](mac-bundled-git.md)), and Remix stays hidden only where no git runs, as in a
  development build without it (`hostGitRuns`, asked once a minute).
  A game reaches Genex with its project only from a Publish that allowed remixing (the dialog's
  Allow remixing, ticked by default; Rights says what remixers may do): Studio stages the files the
  game's git keeps, without history, packages, agent settings, secrets or an engine's caches and
  builds, an Unreal plugin's too, its packaged apps (`Builds/`) included; an engine game whose project
sits in a folder of its own also leaves out `assets/` (its models, already imported) and `docs/proof/`
screenshots; an Unreal project leaves out what it got from Fab, `Content/Fab` and
`Plugins/Marketplace`, whether or not checkpoints hold it (Fab's licence lets a game ship those
files, not hand them on), and its `fab-installs.json` goes instead, so a remixer's agent installs
the same listings again ([Fab](plugins.md)) (`remix-source.ts`; at most
100 GiB and 50,000 files, all files together: Studio's own ceiling, never below what genex.games keeps, whose limit for the account the CLI enforces; every model, picture, sound, video and Unreal package, and
any file of 50 MB or more, goes to Git LFS, whose blobs Genex keeps in R2 rather than on the git
server's disk), and the CLI pushes that folder as the source
  (`--source`; a game with only apps sends it with `make-remixable` once they are live). The copy
  goes once its push is over, and a draft carries none. Otherwise, or when the project can't
  go (too big, no repository), the publish turns remixing off on Genex.
  It then installs its packages with npm without running any of their scripts (a stale or
  another manager's lockfile: from package.json), moves it to `<slug>-remix`, adopts it without trusting its settings and builds it
  once, so it opens playing. One remix at a time. Remix (a card's, or the viewer's, which closes
  the viewer) switches to Create at once: a sidebar row with the cover in a ring (the adopted game
  stays off the list until it opens) and, over the workspace, the chat it will have (title, status
  line, a composer that takes nothing yet) beside the stage's loader with the step and a step bar
  (`UiEvent.PlayRemix`, the models with their bytes), fading out when the new game opens. Going
  elsewhere sets it aside and its row brings it back; one finished meanwhile is a toast, and its
  game takes the row. A failure is a toast, and Play comes back for a person still with it. A remix
  keeps its scripts off until a build fails and the person trusts it: the stage's Run setup scripts.

## Native builds

A game made in Unity, Godot or Unreal can carry a Mac app, a Windows program or a Linux one besides
(or instead of) its web build. The app's copy of the contract is `src/shared/play-native.ts`; genex.games does
not serve it yet, and every field is optional, so a server that sends none of it leaves Play as it
is.

- A gallery item (feed, search catalog, a profile's games, `/api/gallery/world/<slug>`) may add
  `builds` (a list of rows), `web` (false when there is no web build; absent means there is one)
  and `engine` (an engine id: `unity`, `godot`, `unreal`). The world item may add `shots` (https
  images on Genex's image hosts, four at most) and `updatedAt`. Multiplayer stays `multiplayer`.
- A build row: `platform` (`mac`, `windows`, `linux`), `arch` (`arm64`, `x64`, `universal` for a
  Mac app), `version` (the author's build id), `sizeBytes` (the archive), `installedBytes`
  (unpacked), `sha256` (hex of the archive), `url`, `entry` (what runs, from the archive's root: a
  `.app` bundle at the root for a Mac, an `.exe` for Windows, a plain path such as `Dust.x86_64` or
  `Dust/Binaries/Linux/Dust-Linux-Shipping` for Linux), optional `minOs` (`13.0`,
  `10.0.19041`; Linux has none to meet: a kernel's release says nothing of a build's C library) and
  `publishedAt`. The archive is a zip; its `url` is https on a build host the app
  trusts (`NATIVE_BUILD_HOSTS`: `cdn.genex.technology` by exact name, so a game's own
  `<slug>.genex.technology` site never hands out an app), with no port or credentials, never
  redirecting elsewhere, and answers `Range`. A row with anything off is dropped, the rest kept.
  A row with `format: "chunks"` is a chunked build (`ChunkedBuild`, `isChunkedBuild`): it has no
  `url` but `chunksUrl`, an https folder on a build host ending in `/` (no port, credentials or
  query), which holds its manifest (`<sha256>.manifest.json`; the row's `sha256` is the
  manifest's) and its chunks (`<hash>.bin`); its `sizeBytes` is what a fresh install downloads. A
  row naming both `url` and `chunksUrl`, or any other `format` than `zip`, is dropped.
  A Windows app Genex built from an Unreal game's project on its own computers (Publish's Build on
  Genex, [plugins](plugins.md)) comes as any other row.
- The build a computer installs is its platform's for its own processor, else a universal Mac app,
  else, on Apple silicon with Rosetta installed, an Intel-only one, where its `minOs` is met
  (`buildFor`). Games launch on the Mac, on Linux and on Windows. Play names the computer "this Mac" on a Mac and "this
  computer" elsewhere (`nativeHereWords`). When nothing installs, the game page says why in place of
  Install (`whyNotHere`): this system runs no downloaded games (naming where Genex can run it), no
  build for this system, one for a different processor (Apple silicon, Rosetta), or a newer macOS
  needed. A card not installed shows its systems' marks on one plate. A game with no web
  build and no build for this computer is left out of the tabs and search; its maker's profile
  still lists it.
- A native game's page (`play/GamePage.tsx`, its top `play/GameHero.tsx`, the rules in
  `play/game-hero.ts`) opens on its art under the window's top edge, with the title, maker,
  counts, the primary block and Like · Comments · Share over it: the cover clip over the cover
  (it plays by the clip rules above, with the page bar's pause), the cover alone (it settles in
  once and has no pause), or, with nothing, the no-cover floor on a shorter top in the theme's
  colours. Two pictures or more (the cover, then the world item's `shots`) run as a slideshow
  with thumbnails and a Shots section; Reduce Motion or the pause holds it. A picture that fails to
  load leaves the run, so a broken cover falls back to the floor. Below: Runs on, Size (of the
  build for this computer), Players and Made with, About when there is a description, and the
  Store. Share copies the page's link and turns into a check; a ⋯ after it holds the card's menu (Show in Finder and Remove from this Mac for an installed game, the owner's items). On Windows in a dark theme the
  window buttons have no box over the art (`setPictureUnderControls`); a light theme there and
  Linux keep the bar in its own colour above it.
- Installing (`main/play/native-installs.ts`, `studio:play.install`, progress as
  `UiEvent.PlayInstalls`): one install at a time, the rest queued; a free-space check (download,
  unpacked game and 1 GiB); the archive downloaded to `installed-games/.downloads/`
  (`native-download.ts`): an archive of two ranges or more as 32 MiB ranges over six connections,
  each pinned to the archive's ETag (`If-Range`) and written at its offset, the finished ones
  recorded in `<partial>.ranges.json` so a later try asks only for the rest; a host without ranges,
  or any answer that is not the range asked for, is not written and the archive starts over as one
  stream (resumed by range). Each connection is given up after a minute without a byte; a cancel
  throws the saved bytes away, a failure keeps them. The page's install bar fills with the percent
  and says the smoothed speed, with the time left on a line under it (`shared/download-speed.ts`),
  then Verifying and Unpacking.
  Its sha256 is checked, its zip directory read before
  anything is unpacked (`native-zip.ts`: no entry or link outside it, nothing written through a
  link, no more than the stated size), unpacked with `ditto --noqtn`, every link resolved inside it,
  its program made runnable (an app packed on Windows carries no execute bit), the app's signature
  (ad hoc is enough) and processor checked (its Mach-O header read in the app, since `lipo` needs
  Apple's developer tools; an Intel-only app on Apple silicon without Rosetta fails as
  `needs-rosetta`), then its bundle id set to
  `games.genex.play.<slug>` and signed again ad hoc, so it can only write its own preferences. A
  Linux build is unpacked by the app itself (`unpackZip`: the same checks, each file no larger than
  its record, execute bits kept, links last) and its `entry` must be a regular file, an ELF program
  for this computer's processor, made runnable; the whole version folder is its app (`entry` `.`). A
  Windows build is unpacked the same way, and its `entry` must be a PE `.exe` for this computer's
  processor (`unpackWindowsBuild`). Each
  game keeps `installed-games/<slug>/<version>/` and `saves/`; `index.json` lists them. Removing a
  game (refused while it runs) keeps its saves; an update keeps the running version until it quits.
- Installing a chunked build (`native-chunks.ts`, `native-chunk-assemble.ts`; the `genex-chunks`
  format, version 1). There is no archive: a manifest lists the game's files, links and empty
  folders, and chunks of up to 16 MiB tile the bytes of its files in manifest order.
  - **The manifest** (64 MiB at most) is downloaded by the archive's host rules, must hash to the
    row's `sha256`, and is refused whole unless every rule holds: no unknown key; paths plain,
    sorted, no two alike in another case, none under a file, a link or an empty folder (in any
    case); links relative and inside the game read as text; chunk sizes adding up to the files' and to the
    row's `installedBytes`; the row's `entry` present. Nothing is written before that. A later
    manifest version or an unknown chunk codec fails as `needs-update` ("needs a newer Genex").
  - **Assembling** happens in `installed-games/.downloads/<slug>-<sha16>.chunked/`: the files are
    laid out at their sizes under `game/` (each folder made part by part, never through a link),
    then six chunks at a time are finished. A chunk whose hash the installed version's manifest
    lists is rebuilt from the installed files (a file of another size gives none), else downloaded
    (`<hash>.bin`: at most its size and a codec byte, asked for up to three times after a network
    or checksum failure, one then two seconds apart, given up after a minute without a byte) and
    decoded (as stored or raw deflate, never past its size). Either way it is written only once
    its sha256 is the manifest's. Genex changes a Mac app's programs and Info.plist when it signs
    it, so those chunks fail the check and are downloaded: that is expected.
  - **Resuming.** Each finished chunk is added to `done.log`. The next try reads every recorded
    chunk back and checks it (Verifying), since a power loss can leave the record ahead of the
    disk, does only the rest, and starts the folder afresh when the record is another manifest's.
    A cancel throws the work folder away; a failure keeps it.
  - **Finishing.** Whatever the work folder holds that the manifest does not list is removed
    (Verifying); empty folders, program modes and, last, links are set; the game moves to the
    staging folder and is checked, made Genex's and recorded exactly as an unpacked zip is
    (`finishMacBuild`, `finishLinuxBuild`, `finishWindowsBuild`), and the work folder goes.
  - **The next update.** The manifest is kept as `installed-games/<slug>/.manifest.json`, named
    by `manifestSha256` in the index; clearing old versions leaves it, a changed link moves it
    with the game and Remove deletes it. A zip install drops it, so the first chunked update
    after a zip downloads every chunk.
  - **Space and progress.** The space check asks for the part of the game the work folder does
    not hold on disk yet, and 1 GiB. Progress counts the game's bytes in finished chunks,
    downloaded or reused, out of `installedBytes`.
- Playing (`main/play/native-launch.ts`): one copy per game, in the game sandbox (`spawnNativeGame`:
  the app read-only, `saves/` its HOME and `CFFIXED_USER_HOME`, its own preference domain, its
  `NSIRD_` atomic-save folder, window, GPU and sound; its only network is its Genex gateway, below).
  Genex finds its window by pid and
  brings it forward (macOS does not). On Linux (`spawnLinuxGame`, `substrate/plugins/linux-game.ts`)
  the game runs in bubblewrap: `/usr`, `/etc` and the library folders read-only, its version folder
  read-only, `saves/` its HOME, a fresh `/tmp`, `/run` and process table, and none of the person's
  files; it gets the X11 socket and cookie or the Wayland socket, `/dev/dri`, NVIDIA's nodes, the
  GPU's `/sys`, the PulseAudio or PipeWire socket and `/dev/input`, and a network namespace of its
  own. Linux has no window list every session shares, so a game counts as on screen once it has
  kept running for three seconds (`native-windows-linux.ts`), and the window manager brings it
  forward. On Windows (`windowsGames`, `substrate/plugins/windows-game.ts`) srt-win can't serve:
  it puts every program on a desktop of its own, with no window on screen. A game runs instead
  through Genex's game host (`windows-game-host.ts`, compiled once with .NET Framework's `csc.exe`
  into `<userData>/game-host/`) in an AppContainer of its own (`Genex.Play.<slug>`). It reads its
  version folder, writes only `saves/` and its scratch folder (each an ACL entry for the
  container's SID, plus a Low integrity label on the write folders), and its AppData goes to the
  container's own folder. It reads none of the person's files. An AppContainer reaches no loopback
  port without an administrator's exemption, so no gateway can serve it: with a way to Genex, its
  container gets one capability, `internetClient` (outbound to the internet, never loopback, the
  local network Windows knows of or a server of its own), and it is told the API's own https address; with
  none, it gets no capabilities and no network. It gets the person's desktop, GPU, sound and
  input. It runs in a job killed with the host (also with no other desktops, logging off, clipboard
  reads or system settings); the host ends it when Genex's process or the host's stdin ends, says when its window
  is up (Genex counts it as on screen then), brings that window forward once, and passes Quit on as
  `WM_CLOSE`. An Unreal game whose binary carries Microsoft's Visual C++ runtime beside it (Build on
  Genex ships it there) starts past Unreal's launcher: the launcher reads the runtime from the
  registry and would ask to install one the game already has, so Play starts the binary its
  resources name, inside the app, with their arguments (`unreal-launcher.ts`); any other app
  starts its launcher, which offers its installer. A game opens full screen with its engine's own argument
  (`launchArgs`: Unity `-screen-fullscreen 1`, Godot `--fullscreen`, Unreal `-fullscreen`; the
  engine is the catalog's, kept in the install record), unless its app sets `GenexWindowed` in its
  Info.plist (read at unpack, `WINDOWED_KEY`); the page's Quit asks it to quit, then ends its process tree;
  quitting Genex ends every game, and the next start ends a leftover only while it is the same
  process. A game with a web build and an app opens its page from its card, as an app-only game
  does (`opensPage`), and the page offers both (`webPlayOn`, `WebPlay`): **Play in browser** leads
  with Install and its size beside it while the app isn't installed, and steps back beside the
  installed app's Play; with no app for this computer the page has the one Play, and while the app
  installs, runs, waits for an update or failed, the block is the app's alone. Its Runs on tile
  names Web first. The app is also offered in the viewer's bar (install, progress, play: the viewer
  gives way), and opening a game whose app runs brings the app forward.
- Genex from a native game (`main/play/genex-gateway.ts`).
  - **The gateway.** Each launch opens a gateway on 127.0.0.1: one port for Genex's API, six for
    relays and twelve for authority servers as answers name them (`relayHostsOf`:
    `relay[-<region>].<api's domain>`; `authorityHostsOf`: `authority[-<region>[-<node>]].<domain>`),
    and eight UDP ports for fast@1 endpoints (`gateway-datagrams.ts`).
  - **The sandbox.** The game's profile allows outbound TCP to the TCP ports and UDP to the datagram
    ports, each by its own protocol (`remote tcp`/`remote udp`), plus binding a UDP socket of its own
    (Node, Rust and .NET bind before they connect; Unreal's connected socket needs no bind). Seatbelt
    names no host but `localhost`, so the gateway is how "Genex only" is enforced. On Linux the
    game's own network namespace holds only loopback: socat inside listens on the gateway's ports on
    127.0.0.1 and passes each connection through a unix socket to the gateway outside, and on each
    datagram port gives each game socket a SOCK_SEQPACKET connection (`u<port>`) that Genex's own
    socat outside turns into a UDP socket to the gateway (no socat, no network). Windows has no
    gateway (an AppContainer reaches no loopback port): the game is told the API's own address
    (`directGenexEnv`: an https origin, nothing after it) and reaches it, and the relays, authority
    servers and fast endpoints its answers name, over the internet (`internetClient`, outbound TCP
    and UDP); there "Genex only" is not enforced.
  - **What goes through.** Requests and WebSockets go on to their own Genex host over TLS, on the
    port its address named (443 when none; the API names authority regions on 2053, 2083 and
    8443). Relay and authority addresses in JSON answers (relay lists, `authorityUrls`,
    `authorityRegions`, a seat's `publicAddress`) are rewritten to their local port, which replaces
    the named one, so region probes, joins and room sockets come back through the gateway. Each
    host and port gets a local port of its own; an address naming a port Cloudflare doesn't proxy
    HTTPS on is left as it was. An authority room names its fast@1 endpoint inside its WebSocket
    (`__fast`, multiplayer PROTOCOL.md §17.12): the gateway reads the room's frames (never the
    game's), rewrites that url to a datagram port (`gateway-frames.ts`) and drops the compression
    offer so it can. Each game socket on a datagram port gets its own UDP socket to the endpoint, so
    the room's path check and the seat's key work unchanged; about 0.07 ms is added on loopback.
    Anything else is refused: a port with no host yet, a host once its pool is full, a request over
    1 MB, a fast host that is neither `fast[-<region>].<domain>` nor a public address (or a name that
    resolves to this computer or its network), a datagram over 1,200 bytes. Past eight senders a
    datagram port drops the one the room answered least lately.
  - **What the game is told.** Its environment carries `GENEX_API_URL` (the gateway; on Windows the
    API), `GENEX_GAME` (its slug, so a build made before its first publish knows which rooms to
    join) and, while the Genex account is unlocked, `GENEX_EMBED_TICKET`. That is a single-use
    ticket minted with `delivery: "desktop"` (`gallery.ticket`); otherwise the game plays as a
    guest. Genex signs the player in without asking first: its per-game question (App Review 4.7.3)
    gates only the phone app's `native` delivery, and the desktop app ships outside the App Store.
    Genex's Godot addon and Unity package read both (CLI_INTEGRATION §6b).
  - **Failure and shutdown.** A gateway that can't open leaves the game offline, not unplayable. The
    gateway closes when the game ends. A fixture launch opens none, and a game being made (Play
    from its own folder) stays offline.
  - **Its play count** (`main/play/native-plays.ts`). Most native builds never redeem the ticket, so
    once a game counts as running (its window on screen, or a minute up without one) Play reports
    the play itself (`POST /api/embed/native-play`): genex.games counts the signed-in account, or,
    signed out, this computer's own random id (`installed-games/player.json`, sent only with no
    account), once per game, like a web play. A refused token (401) ends the sign-in and the report
    goes again as this computer's, as do later ones while the account still holds that token. A
    game quit before it was running, or a failed report, counts nothing; a failed report is logged.
    A fixture launch reports nothing.
- Install reports (`main/play/install-reports.ts`): only the app installs and opens app builds, so
  it tells genex.games each moment (`InstallMoment`) for a creator's Installs report: one
  `InstallReport` (game, moment, system family `OsFamily`, build version, and what the moment needs:
  the seconds a download took, an `InstallFailure` code or an `InstallBlock`) to
  `POST /api/embed/native-install` (`PlayRoute.NativeInstall`), from main and never from a page.
  - **Moments.** Pressed when an install is queued (a press on a game with no build for this
    computer sends Pressed and then Failed `not-offered`; one already installed at that version,
    queued or installing sends nothing); Downloaded when the archive is down, or chunk assembly ends
    (so a chunked build's seconds include checking the chunks already on disk); Installed; Failed,
    which can follow a Downloaded (a checksum failure); Removed after an uninstall of an installed
    game; Opened each time an installed game's session turns Running, beside the play report. A
    cancelled install sends nothing after Pressed. Offered and Blocked are told only while a game's
    page is shown (`studio:play.game` carries `shown`, which the page on screen sets and the Recent
    list's cover lookup does not): Offered (the version that would install) when it shows Install,
    Blocked (`InstallBlock`: an old system, an Intel Mac given Apple-silicon builds, an Arm Linux
    computer given other processors' builds, else other, which also covers a missing Rosetta and a
    system with no build) when the game's app builds offer this computer none; once per game per
    start of Genex, for a game with app builds that is neither installed nor installing here.
  - **Sending.** As the signed-in account, else with this computer's random id, the one the play
    report uses (`computerIdOf`, `native-plays.ts`: one function, so two reports sent at once never
    make two ids); a refused token (401) is sent again as the computer's, as the play report does
    (`launcherSender`). Reports go one after another and never hold up an install, a launch or an
    uninstall; a refusal, an outage or an unreadable id drops that report. A 404 (genex.games takes
    none yet) drops every report for an hour (`NOT_SERVED_PAUSE_MS`) and logs one line. A fixture or
    smoke launch sends nothing.
- AI budget (`main/play/ai-budget.ts`, `renderer/play/AiBudget.tsx` with its decisions in
  `play/ai-budget-model.ts`, the contract in `shared/play-ai-budget.ts`). A native game can ask AI
  models for things while it is played, paid from the player's Genex credits under a budget the
  player sets on the game's page before Play. The maker declares it for the published game with the
  Genex CLI; genex.games is the authority on every number, and the app never computes a price.
  - **One shape for every state**, the website's ("A game's AI budget" on genex.games' design
    page): the state or the question as words, at most one sentence, the amount as the largest
    thing, everything else behind one closed Details, one button that leads and one quiet one. A
    budget's numbers are never a bare pair ("198 of 200 credits left" was read as what one call
    cost): Used and Left stand under their own words, and credits on hold for calls still running
    are named.
  - **The block.** Under the primary block, while the page offers Install, Play or Update or the
    game runs. A game that declared nothing shows nothing, as does a read that failed, a
    genex.games that serves no budgets (any 404) and a signed-out app that never read the game. A
    declared budget nobody approved reads "AI is off in this game" with **Turn AI on** (signed out
    since the read, the button signs in first); a declared model that is not served now reads as
    unavailable, with nothing to press. A running budget reads "AI is on" with **Turn AI off**,
    asked once in place, and **Change limit** while the game is not running; under it Used and
    Left over one bar whose empty part is what is left, then "Limit 200 credits · 2 on hold for
    requests still running". A budget paused for want of credits reads "AI is paused: not enough
    Genex credits" with **Get credits** and no numbers. While the game runs under a budget the
    count is read again every 30 seconds and when the window comes back (`watchBudget`).
  - **The sheet** (`DialogSurface`): "Let {game} use AI?", one sentence on who pays, the limit as
    its largest thing over a slider (the limits the quote offers, starting on its default), the
    game's estimate when genex.games gave one, a short tag when approving replaces a running
    budget, and one closed **Details** with the rest (the models' names and an AI judge, the most
    one call may cost, what it replaces, when it ends: the player's stop, signing out of Genex,
    24 hours). **Allow N credits** repeats the limit and **Not now** closes. Allow shows the
    budget only once genex.games answers that it runs. A refusal gets
    one sentence and its next step (`sheetFailureOf`, `sheetNext`): not enough credits (Get
    credits), an unverified email, a quote that lapsed (Try again opens a new one), AI in games
    paused, signed out (Sign in, then a new quote), anything else.
  - **The four calls**, under `/api/runtime/projects/<id>/budget`, as the app's Genex account:
    `GET` (what the game declared and the running budget), `POST` (a quote, good for five
    minutes), `POST <grantId>/confirm` (the quote's id and billing policy, `funding: "credits"`
    and the chosen limit) and `POST stop`. The renderer names a game by its slug and chooses only
    a limit (`studio:play.ai-budget`, `-open`, `-confirm`, `-stop`, registered in
    `main/ipc/play-ai-budget.ts`); main reads the game's id from the catalog, keeps the quote an
    approval names, and sends only a limit the quote offers (`limitOffered`). Answers are read as
    hostile input: one that does not read whole is never shown. A 401 on the read ends the
    sign-in; on an approval or a stop it is a refusal like any other, and neither is ever sent
    twice.
  - **What the game is told.** Nothing new: launched with the sign-in ticket as before, it finds
    the running budget on genex.games itself (the Unreal kit's `UGenexModelsSubsystem`).
  - **Voice.** A budget that covers listening or speaking is not offered: the line says the
    game's voice AI is not available in the app yet, a quote that carries voice terms is refused
    in main, and no approval carries a `voice` key.
  - **Fixtures** (`dev/fixture-ai-budget.ts`): signed in as a fixture account, Iron Tide declares
    a budget that approves and is spent a little as time passes; Night Patrol's approval is
    refused for want of credits, Frigate's first one finds its quote lapsed, Puck Rush's budget
    is paused and SKATE's model is not served; every other game declares none.
- Links (`main/play/game-links.ts`): the website's Open in Genex sends `genex://game/<slug>`.
  The packaged app declares the scheme (`protocols` in `forge.config.cjs`, the Linux packages'
  `x-scheme-handler/genex`) and registers it at start; macOS hands a link over `open-url`, Windows
  and Linux start Genex with it (`second-instance`, or the first start's arguments). Only that exact
  shape with a Play slug is taken. Main shows the window and keeps the newest link until the page
  takes it once (`studio:play.take-game-link`, announced by `play.game-link`); the page then opens
  the game's own page in Play (`use-game-links.ts`), which shows its own error when the game
  cannot be read. Developer and test launches register nothing. A third shape,
  `genex://editor/<folder>`, comes from the Genex button the Unreal editor helper puts on the level
  editor's toolbar ([plugins](plugins.md)): `<folder>` is the project's folder in unpadded
  base64url. Main finds the game of the library whose folder holds it by real path
  (`main/play/editor-game.ts`) and the page opens that game's chat, with no Publish and no Play;
  a folder no game here holds, when it is an Unreal project's folder (a `.uproject` directly in
  it, `unrealProjectFolder`), is looked at as Open folder does and the Open Game sheet asks; nothing
  is written until its button is pressed. Any other folder brings the window forward and opens
  nothing. A game's chat opens as the
  small window: `studio:window.beside` (`main/beside-window.ts`) makes the studio window narrow, at
  the right edge of its screen and kept over other programs, and the page shows the chat alone
  (`shell/beside-window.ts`, the layout store's `beside`). Full window in the chat's header
  (`[data-full-window]`), or opening Play, Plugins, Create › Items or Settings, gives the window
  its earlier size and the stage back. A full-screen window stays as it is.
- A creator's own published game opens there too: Open on the chat's live card and on Publish's
  public link shows the game's page in Play (`openPlayGame` in `play/open-play.ts`; Publish closes
  first), for a game whose public address is on this Play's website (`playPageSlug` in
  `shared/play.ts`). A game on another Genex (a development stand's) has no page here, so its Open
  goes to the browser through the plugin's checked `publish-open`.
- Notices: an install finished or failed, and a newer build of an installed game (checked at start
  and every six hours, once per version), are written to the log (`play_install_finished`,
  `play_install_failed`, `play_update_available`); the feed shows them as Play rows that open the
  game's page. Settings › Storage lists installed games with Remove; they are not a "Free up" kind.
- Fixtures: every fixture launch has native games (Dust Runners, Iron Tide, Frigate, Puck Rush,
  Harbor Lights, and SKATE's Mac app) on `builds.genex.invalid`, which never resolves. The
  `native-games` fixture builds their Mac apps on this Mac (Xcode, `dev/fixture-native-app.ts`),
  serves the archives from the profile at a few MB a second, and starts with Frigate installed,
  Puck Rush one version behind, and a Mac build in the library game's `Builds/Mac`, so its Publish
  dialog lists platforms ([Genex publish](plugins.md#first-party-privileges)). Their pages show
  each top: Dust Runners and Frigate a slideshow, Puck Rush its cover alone (as genex.games sends
  every page today: no shots), Iron Tide nothing at all (no cover, shots or description).
- `studio:play.game` reads a game's own page (`StudioApi.playGame(slug, shown)`): its card, likes,
  comments, description, screenshots and when it changed; `shown` says the page is on screen, so
  main may report Offered or Blocked ([install reports](#native-builds)).

## The item store

Games sell items for Nex, Genex's currency, which players buy with real money (the code, the API
and genex.games' routes still call it coin; marketplace plan; `/api/store`, off while `STORE_MODE` is).
An item is a SKU: a name, a description, a picture (maybe a 3D model), a price or Free, and
consumable or durable. A **shared item** is a durable its author lets other games use; a game that
adds one holds an **allowance** for it, and sells it once a live build made after the add is promoted.
Main reads every store answer as hostile input as the app's Genex account (`main/play/store.ts`,
channels `studio:store.*` and `studio:items.*` in `main/ipc/store.ts`, answered for Studio's main
frame only, `STUDIO_UI_ONLY`); prices, shares and counts are genex.games' own, never computed here.

- A game's page has a **Store** section with **Store / My items N** (`play/GameStore.tsx`): cards
  with the render, the name and the price, Free or Owned, a shared item's "N games" badge; My items
  marks each owned item Works here, N left, or dimmed Not in this game. It hides while the store is
  off, unreadable or empty. A card opens the item's sheet (`play/ItemSheet.tsx`): Works in N games,
  the price, Balance X → Y (short: You have X · Y more needed, and, when genex.games holds earned
  coin, "N of your coin is on hold until <date>.") and one button: Pay N runs Play's purchase sheet in the studio window
  (`main/play/store-sheet.ts`, confirmed on `STUDIO_CONFIRM_SURFACE`; `followStudioWindow` makes Pay
  wait again when the window loses or regains focus, and a reload, a dead page or a closed window
  cancels a purchase still unpaid), Get claims a Free item, Get Nex opens genex.games and Review
  follows the coin; ⋯ reports the item (Copy, Doesn't work, Inappropriate, Scam). Drag to turn loads
  the item's GLB only from Genex's asset hosts, the only ones main passes on and the window's
  `connect-src` allows. A profile shows up to five owned items over its stats (`play/ItemShelf.tsx`),
  each with **Get in \<game>** and that game's cover, which opens the game's page; an item that game
  no longer sells (`onSale: false`; absent reads as true) stays, without the button (P21).
  The Store tab is read again when Store or My items is chosen again and when the window comes
  back to the front, a burst of those once (`play/game-store-reads.ts`, `REREAD_GAP_MS`).
- A web game's card opens the viewer, not its page (a web game's page is the game, as on
  genex.games), so the viewer's bar has the **Store** door, after Share, for a game whose Store tab
  has items (`PlayViewerDeps.store`; none while the store is off, empty or unreadable). It opens
  the same `GameStore` in the game's place on the app's own page (`PlayViewerLayer.tsx`), never over
  the game in the bar's layer: main hides the game's view and never closes it, so the game keeps its
  session (a player mid-run loses nothing; an item bought here reaches the game when it reads its
  entitlements again), and the item sheet, its purchase machine and `STUDIO_UI_ONLY` stay the studio
  window's. The keyboard goes to the page; the door again, **Back to game** or Esc closes it and
  gives the game its place and keyboard back (an item sheet's own Esc closes only the sheet,
  `viewerEscape`). While it is open, a game that finishes loading stays hidden, and Full screen and
  Resume do nothing. A native game's card still opens its page, with its Store under it.
- **Create › Items** (sidebar row `[data-sidebar-room="items"]`, `panels/items/`,
  `state/items.ts`) is a room over the workspace, like Plugins. Its sidebar row is hidden until its
  rework ([#654](https://github.com/genex-games/genex-desktop/issues/654)). **Browse** lists other creators'
  shared items with a search, read once the typing pauses; the intro and You get per sale name the
  selling game's share genex.games sends (`sellerShareBps`, `panels/items/browse-model.ts`), else the
  design's words; the panel shows Players pay, You get per sale, **For \<game ▾>** (the account's
  local games whose Genex publish record names a project) and **Add to game**: it adds the
  allowance, then opens that game's chat and sends the prompt that has the agent run
  `genex items add <id>` (`panels/items/items-prompts.ts`, `composeInChatWhenOpen`): the agent calls
  `genex__cli-paid` `items add`, and Studio moves the CLI's `genex-items/<id>/` into the game
  ([host tools](plugins.md#first-party-privileges)). An item already in the chosen game (Browse's
  detail names the account's games it was added to) says **Added to your game**, "Players see it after
  your next publish." until a build made after it goes live (Q5), then **On sale in your game**, and
  **Remove from game**, asked first, calls `itemsRemoveFromGame`. Both tabs share one frame (at most
  1,160 px wide), so the page keeps its width when the tab changes. **Selling**
  shows Ready to use and On hold for N days with **What is Nex?**, each opening the **Nex sheet**
  (`play/NexSheet.tsx`, also opened by the coin beside the account's name in Play and the account
  menu's Nex): what Nex is, the account's Nex and what Selling holds back, how it is got, spent and
  earned, that credits are separate, and **Get Nex**. Then the account's items (Draft, put on sale; Report
  under review; Off sale, dimmed) with Put on sale, Take off sale, Other games can use it and Ask the
  agent to change it, which leaves words in the item's game's composer; a Free item's price says Free.
  Items are made in a game's chat, so the page has no New item.
  A tab chosen, the sidebar's Items row pressed again and the window coming back read the tab on
  show again (a burst once, `REREAD_GAP_MS`); Put on sale, Take off sale and sharing read Selling
  again at once, Add to and Remove from the item's detail.
- The **Listing draft card**: when `genex__cli` runs `shop add` (no card asks first; it refuses an item
  without its picture, `image`, and a picture that is not a square PNG or WebP of at least 768 × 768,
  since the card shows it edge to edge (`item-pictures.ts` `fitsItemCard`); it runs at any time, with
  or without a build) or `genex__cli-paid` runs `shop set` and the pinned
  CLI answers its `--json` draft (`kind: "genex.item_draft"`, version 1) for the game's own hosted
  project, main records `item_drafted` in the chat (`main/core/item-draft.ts`) and announces
  `item.drafted`. The harness may write neither, and a draft an agent writes in words is text. The
  card goes up after the turn's reply, one per item (a newer draft replaces it), with the price,
  **Other games can use it** (main's `itemSetShared`, on an item genex.games holds) and where its sale
  stands: "Draft · goes on sale when you publish", On sale (read from Selling too, so a sale Studio
  made shows), or Off sale; the description shows two lines at most; changes are the agent's ("Ask for
  changes below"). Nothing on the card puts an item on sale, and Studio's
  CLI runs never publish (`shop publish` is not in its command table): Studio itself does, after a
  publish (below). `picture_missing` / `picture_invalid` ask the agent to upload the picture. The
  agent's `shop add|set` takes the description, tags, sharing, Free and the game's picture, model
  and package files ([host tools](plugins.md#first-party-privileges)). The card needs CLI 1.36.14
  (`kind`/`version` in `--json`); the pin is 1.36.15.
- **Local drafts** (an item made before its game is on Genex, contract "Local item drafts"): the CLI
  keeps it in the game's `.genex/items/` (`<localId>.json` and a `<localId>/` folder). Studio copies
  those drafts into each `shop` run's folder and carries a `shop add|set|remove`'s change back
  (`main/core/local-item-files.ts`: drafts only, never through a link, capped). A Loop's builder makes
  its drafts in its build's copy of the game, which reaches the game's folder only when the build
  lands, so Studio also keeps its own copy of each draft's picture as the CLI wrote it
  (`<userData>/item-pictures/<game>/`, `main/core/item-pictures.ts`; a plain file, never through a
  link): the card reads that copy first, then the game's folder. Its card (`state:
  "local"`, keyed by local id) says "Draft · goes on sale when you publish" and offers no **Other games
  can use it**, since no other game can reach an item before its game is on Genex. Once the game's publish
  record says its publish made it public (`status: "published"`, written last: a publish that failed
  part-way or is still running has none), `main/core/local-items.ts` settles the game while one of its
  chats shows a local card or Studio's record (`<userData>/item-approvals.json`) holds a draft not yet
  uploaded: on open, on focus (at most every 15 s, one at a time) and at once when a Genex publish
  finishes (`chat/use-local-items.ts`). It runs Studio's own `shop sync --json` (never an agent's;
  uploaded drafts leave the game) and puts every upload on sale (`itemPutOnSale`); right after a
  publish it also puts on sale the game's items still drafts on genex.games (`hostedDraftIds` over
  Selling), never on a mere focus, since only a publish carries the code that delivers them. The card
  then becomes the item's: On sale, or genex.games' refusal; a refused upload stays local with its
  reason, and with genex.games' own code beside the words when Studio has none for it
  (`unwordedRefusalCode`, `[data-listing-refusal]`). When the content Genex got is not the draft the card shows (files edited outside Studio),
  the card offers no sharing and sends the person to Items › Selling. Nothing in the game folder names
  what goes up, so a `last-sync.json` from a terminal `genex publish` uploads nothing.
- The **Shop** tab (`panels/shop/`): beside Live and Builds once the game sells something, every item
  of the game as its chat's cards show it (its local drafts, then its items Selling lists for its
  hosted project), drawn as tiles (`ListingLook.Tile`): the picture on top with the sale's word (Draft,
  On sale, Off sale) and a pencil whose tooltip says **Ask for changes**, which leaves
  `changeItemPrompt` in the game's chat; then the name beside the price, the description and sharing.

Fixtures: with `STUDIO_FIXTURE_GENEX_ACCOUNT=1`, `dev/fixture-store.ts` answers the store (Stick &
Steel's store; the account's Snowball items); `--fixture items-store` makes the fixture game the
account's Snowball on Genex and puts Frost Axe's Listing draft card in its chat, and adds `fixture-duty`
(Claude of Duty, not on Genex yet) with Ice Shield's local draft; once its publish record names the
account's `claude-of-duty` as published, the fixture's own sync uploads it to the fixture store (`dev/fixture-items.ts`).
Selectors: the viewer's door `[data-play-bar="store"]` (`aria-pressed` while open), its Store
`[data-play-viewer-store="<slug>"]` with `[data-play-viewer-store-back]`, a page's Store
`[data-game-store="<slug>"]` (`[data-game-store-view="store|my-items"]`, `[data-store-item="<id>"]`),
the sheet's `[data-item-sheet-held]`, the shelf's `[data-shelf-item="<id>"]` / `[data-shelf-get="<slug>"]`;
`[data-sidebar-room="items"]`; `[data-items-page="browse|selling"]` with
`[data-items-tab="<tab>"]`, `[data-items-search]`, `[data-items-browse]`, `[data-items-grid]`,
`[data-items-card="<id>"]`, `[data-items-detail="<id>"]`, `[data-items-add-to="<game>"]`,
`[data-items-added="<game>"]`, `[data-items-remove-from="<game>"]` → `[data-items-remove-confirm="<game>"]`,
`[data-items-choose-game]` (`[data-items-game="<game>"]`), `[data-items-selling]`, `[data-items-held]`,
`[data-items-about-nex]` (the Nex sheet `[data-nex-sheet]`, `[data-nex-get]`), `[data-items-row="<id>"]`, `[data-items-status="draft|under-review|off-sale"]`,
`[data-items-put-on-sale="<id>"]`, `[data-items-actions="<id>"]` → `[data-items-action="<action>"]`;
in the chat `[data-listing-draft="<id>"][data-listing-sale="offer|pressing|on-sale|taken-down"]`,
`[data-listing-share="<id>"]`, `[data-listing-put-on-sale="<id>"]`, `[data-listing-on-sale]`; a local draft's
`[data-listing-draft="<localId>"][data-listing-local="offer|approved|changed|removed"]`,
`[data-listing-local-status]`, `[data-listing-sell-when-published="<localId>"]` (`aria-pressed`),
`[data-listing-undo-sell="<localId>"]`, `[data-listing-local-changed]`, `[data-listing-stayed-draft]`;
the Shop tab's `[data-shop-stage]`, each tile's pencil `[data-listing-ask]`.

## Where to work

`src/renderer/play/`, `src/renderer/state/play.ts` and `people.ts`, `src/renderer/avatars/`,
`src/main/play/`, `src/main/core/genex-account.ts`; selectors in the
[feature map](agent/feature-map.md). Fixtures: `STUDIO_FIXTURE_GENEX_ACCOUNT=1|admin|new|quiet|fresh|nickname|terms`
signs a fixture launch in (the full account owns Snowball, and `admin` is it as a genex.games
admin; `new` and `nickname` have not chosen a nickname; a few names, such as `rab`, read as taken),
`ended` gives it a refused one. A fixture launch's stand-in game asks for a coin purchase from a
button per case (`[data-fixture-buy="<case>"]`) or keys 1 to 9 and 0 (`dev/fixture-coin.ts`): every
state of the sheet, on a confirm website that resolves nowhere; the account holds 1,240 coin, and Get
coin adds 1,000. A game's analytics: `src/main/play/game-analytics/`, `src/main/ipc/game-analytics.ts`,
`src/main/dev/fixture-game-analytics/`, `src/shared/game-analytics.ts` and `game-analytics-asks.ts`,
`src/renderer/state/game-analytics.ts`, `src/renderer/play/game-analytics/` (with `kit/`) and
`src/renderer/styles/game-analytics*.css`; install reports: `src/main/play/install-reports.ts`.
Tests: `tests/conformance/play-*`, `game-analytics-*`, `install-reports`, `genex-account`,
`app-account-plugin`; the purchase popup in Electron: `npm run test:ui -- play-purchase`.

A live `studio:dev` profile can point Play at a local or test genex.games (a stand) with
`GENEX_DEV_PLAY_API_ORIGIN`, `GENEX_DEV_PLAY_WEB_ORIGIN` and `GENEX_DEV_PLAY_GAMES_ORIGIN` (bare
origins: https, or http on this Mac), plus `GENEX_DEV_PLAY_GAMES_CA` (an absolute PEM path;
`src/main/play/origins.ts` `devStand`). A packaged app, a fixture launch and the normal profile
ignore them. With another API the account signs in on that server's own device sign-in, for the
launch only (`src/main/dev/dev-stand-account.ts`), and `genex__cli` and the Genex plugin's backend
(its publish, and so its asset tools and account page) run against that API with that account
(`launchStand`, `genexPluginAccount`: the registry's `hostAccount` names the API to the backend as
`STUDIO_PLUGIN_API` and hands the stand's token as its lease; its saved genex.games account is
neither read nor written). The games origin counts only with a stand API: the viewer plays
`<scheme>://<slug>.<games host>/`, its pages may hop only to the stand's website, purchases are caught
on that website (`purchaseConfirmOrigin`), and the CA is trusted for those game hosts alone
(`play/dev-games-trust.ts`) and by the Genex plugin's publish, whose backend and CLI runs trust it
beside the system's to push to the stand's source host and check its game host
(`STUDIO_PLUGIN_CA`, `NODE_EXTRA_CA_CERTS`, `GIT_SSL_CAINFO`); that publish tests its draft on the
stand's game host (`STUDIO_PLUGIN_GAMES`, `publish.ts` `stagingLink`). A development launch still takes no `genex://` link, and item pictures and models from hosts other
than Genex's (a local MinIO) still draw the stand-in. Get Nex opens the website's coin page as sign-in
opens its pages (`websitePageOpener`), so a development website's http page opens too. See the
[field guide](STUDIO-DEVELOPER-FIELD-GUIDE.md#run-an-owned-development-profile).

## Asset library and sharing

Every Genex generation is in the account's genex.games library already (`GET /api/generations?scope=library`).
In a game's Assets tab, signed in, cards wear **Saved** or **Shared**; the opened file adds Save
(bookmark) and Share (Play's tint) beside Reveal, and Cmd/Shift-click picks several for a bar (Save,
Share, Clear). Save marks a generation Saved, or sends a file Genex did not make (GLB, PNG/JPEG/WebP,
MP3/WAV/OGG, MP4) to the library through genex.games' import; such a file can be saved but not
shared. Share opens one window (a name per asset, one line of what sharing means). The name offered
is the first line of what the asset was made from, shortened to the 40 characters a page's name
keeps on Play: at its last whole clause that fits, else its last whole phrase or word. Then each
card shows a step line (Send · Check · Live), a bare ✓ On Play, or an orange refusal with Try again
or Send a report; a shared one offers Open on Play and Stop sharing. genex.games keeps one page per
asset: a second share answers the page it has and puts back one taken off Play.

The Assets tab's search answers from the game, My library and Community; Add copies a library asset
into `assets/library/<id>/` and a shared one into `assets/community/<id>/` (a code-only asset into
`src/assets/`). Which generation a saved or added file became is kept in the game's
`.studio/library-links.json` (ignored by git, builds and Publish). The @ panel tags library assets the
same way (copied into `assets/library/`). Signed out, Save and Share are hidden and nothing errs.

Code: `main/play/asset-library.ts` (the calls), `main/core/library-sharing.ts` (a game's files, Save,
Share, Add), `ipc/asset-library.ts` (`studio:assets.*`), `renderer/state/sharing.ts`,
`renderer/panels/assets/`, Play's tiles in `renderer/play/` (`asset-tiles.ts`, `tile-pictures.ts`,
`use-tile-picture.ts`); fixtures answer from `dev/fixture-asset-library.ts` (fixture `asset-library`,
whose window also gets the library's files from the fixture).

