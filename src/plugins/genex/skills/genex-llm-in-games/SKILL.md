# Genex models at play time in AI Game Studio

You are building inside AI Game Studio. Below the upstream marker is Genex's card on calling a
model from a running game, with the passages of advice Studio does not ship taken out. Where it
disagrees with this preface, this preface wins.

## Commands, as Studio tools

- `npx genex llm models`, `llm status` and `llm cancel <id>`: `genex__cli`, for example
  `genex__cli {"command":"llm models","options":{"all":true}}` or
  `genex__cli {"command":"llm cancel","args":"<id>"}`.
- `npx genex llm usage`: `genex__cli {"command":"llm usage","options":{"days":1}}` (`days` 1 to 90,
  7 when left out). The published game's model calls as its owner sees them: how many, what
  players were charged, and the code of each call that failed (`failuresByCode`). It lists only
  calls Genex admitted. A call refused before that (low credits, a ceiling or a model outside the
  approved budget, an ended sign-in) is not in it, so no calls after a play that failed means the
  call was refused, not that it never arrived.
- `npx genex llm calls`: `genex__cli {"command":"llm calls","options":{"failed":true,"limit":10}}`
  (`failed` true for the calls that did not answer, `limit` 1 to 100, 20 when left out). The same
  game's recent calls one by one: when, which model, how it ended and with which code, its ceiling
  and what was charged, the token cap it ran with and the one it asked for, the tokens it used
  (thinking counted apart), whether it was cut off, and the budget's per-call ceiling. A failed
  call carries a `hint` saying what to change, and `refusedBeforeStart` lists the codes of calls
  refused before they started, which leave no row here, each with what to change. Run it first
  when the person reports a failed play of the published game; for a cut-off answer it says
  which limit cut it. Where Studio answers that it cannot list calls yet (an older Genex), use
  `llm usage`.
- `npx genex llm bench "<prompt>" --schema ./answer.schema.json --samples 3 --max-credits <n>`:
  `genex__cli-paid`, with the prompt in `args` and the flags in `options`:
  `{"command":"llm bench","args":"<prompt>","options":{"schema":"answer.schema.json","samples":3,"max-credits":5}}`.
  The user approves each bench because it spends their own Genex credits (1 credit is 1 cent),
  never Nex: `max-credits` is the most one attempt may spend, and the card shows it. Studio adds
  the approval flag itself, so never pass `user-approved`. `max-coins`, the flag's old name, is read
  as `max-credits`.
- `schema` names the game's answer-shape file: one `.json` file inside this game, by its path
  relative to the game's folder, of at most 16 KB. The CLI runs in a folder of Studio's own, not
  the game, so Studio checks the file and hands the CLI a copy. No other flag reads a game file.
- The bench's answer is JSON. `recommendedMaxCredits` is the card's `Declare maxCredits`,
  `recommendedPerCallMaxCredits` its `Grant perCallMaxCredits`, `averageCreditsPerCall` its
  `Per-call estimate` and `recommendedPerCallEstimateCredits` its `Grant perCallEstimateCredits`.
- `npx genex llm budget`, for a native game (Unreal) only: `genex__cli {"command":"llm budget","args":"status"}`
  reads what the game declares; `genex__cli-paid {"command":"llm budget","args":"set"}` sends the
  game's declaration and `"args":"clear"` withdraws it. `set` and `clear` spend nothing; the person
  approves them because they change what the published game's page offers its players. The
  declaration is read from the game's folder (Studio hands the CLI a copy): `"modelBudget"` in
  `genex.json` at the game's root, or `"genex": { "modelBudget": … }` in its `package.json`. When
  the tool answers that this version of Genex cannot declare a budget yet, say so to the person and
  go on: nothing needs declaring for the game to answer in the Unreal editor (see An Unreal game).
- `llm price` is not available: it reprints a file the CLI leaves in the folder it ran in, and
  Studio removes that folder after every command. Write the bench's numbers into the game when you
  read them, and bench again only when the prompt, the schema or the model changed.
- Project commands (`llm bench`, `llm status`, `llm cancel`, `llm usage`, `llm calls`) need the game's hosted project:
  publish a draft with `genex__publish {"operation":"draft"}` first. `init --convert` does not
  apply in Studio.

## The model calls ship on

- A game that calls a model ships with the calls enabled. No switch, flag or setting leaves them
  off by default; the written lines are what the game plays when a call cannot answer.
- The bench is not a gate. Until a bench has run for a prompt, the ceilings are provisional:
  a call starts at `maxCredits` 4, and on a budget `perCallMaxCredits` 16 and `perCallEstimateCredits` 1
  (so a period's credits are its calls × 1). Each sits in a named constant whose comment says it is
  provisional, until `llm bench` measures it. This replaces the card's rule that only a benched
  figure is declared. When a bench runs, its figures replace the provisional ones.
- The provisional 4 is right only for an inexpensive model. A ceiling must cover what the model's
  input alone may cost, or the call is refused `provider_budget_insufficient` before it runs. The
  rule, from the model's row in `llm models` (`inputUsdPerMillion`, `outputUsdPerMillion`) and the
  catalog's `feeBps`:
  `maxCredits` ≥ ((prompt bytes + schema bytes + 2048) × `inputUsdPerMillion` + `maxOutputTokens` × `outputUsdPerMillion`) × (1 + `feeBps` / 10000) / 10000, rounded up.
  A model at 0.75 in and 3.75 out fits 1; one at 10 in and 50 out needs 8 for a 1.5 KB prompt and
  512 tokens, so 4 is refused. Work the number out for the model the game names, set the call's
  `maxCredits` to it and `perCallMaxCredits` to at least twice that, and write the sum in the
  constant's comment. On `provider_budget_insufficient` raise both `maxCredits` and the declared
  `perCallMaxCredits` (`llm budget set` again for a native game); never retry it unchanged. The
  practice helper prices nothing, so only this sum, or a bench, shows the refusal before players do.
- A ceiling also bounds how long an answer may be, so a provisional one needs short answers: the
  prompt states the answer's length, every string in the schema has a `maxLength`, and the call
  passes `maxOutputTokens`. Each ceiling is one named constant, so one edit raises it.
- A call that ends `provider_token_limit` was cut off, by one of two limits, and the result says
  which. When the result's `maxCredits` is lower than the `maxCredits` the call declared, the
  length cut it, not the ceiling, and raising `maxCredits` changes nothing. Most current models
  think before they write (Gemini 3.8 Flash, GPT-6 Astra and Claude Fable 5.1 always do), the
  thinking is counted against the call's `maxOutputTokens`, and a game can turn it down only
  where `llm models` lists `reasoningEffort` for that model; where it lists none, there is no
  setting to pass. So a cap sized for the answer alone (the stand's default is 512) can end with
  no answer at all. Give such a call room: `maxOutputTokens` 2000 to 4000 for a
  short line on Gemini 3.8 Flash, with the answer's own length still stated in the prompt and the
  schema's `maxLength`, and work the ceiling rule above again with that number so the call's
  `maxCredits` and the declared `perCallMaxCredits` fund it. When the two are equal, the
  ceiling cut it: the next call of that prompt declares twice the `maxCredits`, up to the budget's
  `perCallMaxCredits` (16), for the rest of the session. A call's `maxCredits` can never be above
  the approved budget's `perCallMaxCredits`. Either way the game plays the written line with its
  label, and after two cut-offs in a row for the same prompt it stops calling for the session
  rather than retry. That is why the provisional budget allows 16 a call while a call starts at 4. A bench
  settles the figures.
- Ask for the bench once. When its `genex__cli-paid` card is not approved, declined or left
  unanswered, ask no more and keep the feature on with the provisional ceilings; the final message
  says the ceilings are provisional and that a bench would replace them.

## Where the model answers

- Studio's preview runs a game that calls a model beside Genex's practice helper: every call there
  (`requestSpendGrant`, `generate`, `generateStream`, `judge`, `getGenerationModels`) answers at
  once, free and made up, with `source: 'practice'`, and a budget is approved by the helper. Your own
  preview windows get these answers too, so you can watch the feature work. A practice answer is a
  real answer for wiring: the game shows it, streams it and applies it exactly as a model's, and
  never treats `source: 'practice'` as a refusal or a reason to play the written lines. Do not judge
  the writing of a practice answer: it proves the wiring, not the model.
- In Live, the person can press Use real AI and approve a credit cap: real models then answer in
  the preview, billed to the game's project on Genex from their own credits. Only they can switch
  it; your windows always get practice answers. A game that is not on Genex yet is added to their
  account by that press, as a private draft with none of its files sent: never publish a draft so
  that real models can answer.
- In Live, the person can press Use my plan instead: an AI plan of their own that Genex is signed
  in to on this computer (Claude Code, Codex) then answers the game's calls there, with no Genex
  credits spent. Only they can switch it. Its answers are slower, the models are that plan's own,
  and voices and the judge stay practice.
- On genex.games the published draft calls the real model for its owner, signed in (anyone else gets
  `player_wallet_required` on a test build).
- The final message for a game that calls a model says in one line that Live answers with practice
  answers until the person presses Use my plan (their own AI plan, no credits) or Use real AI there
  (which spends their credits up to the cap they choose), and that a draft on genex.games uses the
  real model; give the draft's link when there is one.

## An Unreal game

- The calls come with Genex's Unreal plugin: `unreal__multiplayer` adds it to the project, and the
  game calls `UGenexModelsSubsystem` (a game-instance subsystem; Blueprint category Genex|Models).
  Each call takes its options as JSON text and answers a request id; its end arrives on
  `OnSettled(Request, Call, ResultJson)`, or on `OnRejected` for a read or `Init` that failed.
- The order, in every Unreal game: `Init`, then `RequestSpendGrant` with
  `{"models":["<id>"],"perCallMaxCredits":<n>,"disclosure":{"periodLabel":"session","estimatedCallsPerPeriod":<n>,"estimatedCreditsPerPeriod":<n>}}`,
  then, once it settles `status` `active`, `Generate` with that result's `grantId`
  (`{"grantId":"…","modelId":"<id>","prompt":"…","outputFormat":"text","maxCredits":<n>}`). Always
  ask with `RequestSpendGrant`: it is the one call that works both while the game is made and once
  it is published. Never write `GetActiveSpendGrant` alone, and never leave out `disclosure`: a
  request without it is refused `invalid_request`.
- A character's line is asked with `GenerateStream` (the same options) and shown as it is written:
  `OnDelta(Request, Text, SoFar)` fires for each piece, then `OnSettled`. Put the words on screen
  from the first `OnDelta`; a player must never look at a silent character until the whole answer
  exists. For a JSON answer `SoFar` is the JSON text so far: read the spoken field out of it as
  it grows. With practice answers and with **Use my plan** the text still arrives in pieces.
- A character speaks with `Speak`: `{"grantId":"…","text":"<the line>","voice":"<a voice id>","tier":"standard","style":"<how he says it>"}`.
  Voice ids: `narrator`, `heroine`, `gruff`, `elder`, `robot`, `imp` (every tier) and `sprite`,
  `sage`, `matron`, `herald`, `whisper`, `muse` (tiers `standard` and `economy`); `style` works
  on those two tiers.
  `OnSpeechStarted(Request, Sound)` hands over a `USoundWave` as soon as the first sound exists:
  set it on an audio component at the speaker and play it; it keeps playing as the rest arrives.
  `OnSettled` ("speak") then says how long the line is (`durationMs`). The budget must name
  speech: add `"voice":{"speech":{"tiers":["standard"],"estimatedCharactersPerPeriod":<n>}}` to
  the `RequestSpendGrant` options and declare speech in the game's AI budget before it is
  published, or every line is refused `voice_not_enabled`.
- The player speaks with `Transcribe(Wav, OptionsJson)`: record the microphone yourself while a
  talk key is held (Unreal's `Audio::FAudioCapture`, module `AudioCaptureCore`), make one 16-bit
  mono WAV at 16 kHz, and pass its bytes with `{"grantId":"…","language":"en"}`. `OnSettled`
  ("transcribe") carries `text`, empty when nobody spoke: use it as the player's line. Add
  `"transcription":{"estimatedSecondsPerPeriod":<n>}` beside `speech` in the budget's `voice`.
- A call that wants fields back sends a schema, and the whole options text is one JSON object:
  `{"grantId":"…","modelId":"<id>","prompt":"…","outputFormat":"json","maxOutputTokens":2000,"maxCredits":<n>,"schema":{"type":"object","additionalProperties":false,"required":["line","mood"],"properties":{"line":{"type":"string","maxLength":240},"mood":{"type":"string","enum":["warm","wary","angry"]}}}}`.
  Its answer is the result's `output`, an object. Write the schema exactly this way, because the
  plugin sends it as written and a schema Genex cannot serve is refused `invalid_schema` before
  the call runs (a published game's first call failed this way): `schema` is an object inside the
  options, never JSON text (a quoted string); it goes with `outputFormat` `json`; every object, at
  any depth, has `properties` and `additionalProperties: false`; and it uses only the dialect's
  keywords: `type`, `description`, `title`, `properties`, `required`, `additionalProperties`,
  `items`, `enum`, `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, five
  levels deep at most, with no `$ref`, `anyOf`, `pattern`, `format` or `default`. Build the
  options with Unreal's JSON writer or one raw string literal, never by pasting a schema string
  into another string.
- While the game is being made, a play in the Unreal editor answers. Genex runs its practice
  helper for the game and the plugin sends that play's calls to it: `RequestSpendGrant` is approved
  at once and every call answers, free and made up, marked `[practice]`, exactly as in a web
  game's preview. This holds for your own play-testing (the computer tool plays in the editor's
  play session) and for the person's Play button in Unreal. It needs no page on genex.games, no
  declared budget, no publish and no credits. Check the feature this way, and only this way.
- The person chooses what answers there, in the bar above the game's Unreal card in Live: practice
  answers, **Use my plan** (their own Claude Code or Codex plan, no credits) or **Use real AI**
  (their credits, up to a cap they choose). Only they can switch it, and a change applies from the
  next Play in Unreal. Under their plan, the plan's own model answers whatever `modelId` the game
  names.
- Two conditions for the helper, both yours to keep: the game is the one open in Genex (the helper
  follows the game the window shows), and the game's own code or a Blueprint names
  `GenexModelsSubsystem` (Genex looks every few seconds, so a first call you have just written and
  compiled is found before your next play). If a play in the editor still ends
  `budget_not_approved`, the helper was not there: say so, and do not work around it.
- The packaged app that Genex's Play starts from the game's own folder is answered by the same
  helper on a Mac and on Linux, once the game holds the plugin Genex ships now and was packaged
  again with it (`unreal__package-game`): Genex hands that app the helper's key and it can reach
  nothing else. An app packaged with an older plugin gets no answer there (it is given no way to
  genex.games either), so package again before reading that as a fault. So the person can press Play in Genex and
  hear the game's AI answer with no Unreal editor open. On Windows the packaged app cannot reach
  the helper: check the AI in the editor's play there.
- The same app, once published and installed by a player, or started outside Genex, asks
  genex.games, where a budget exists only after the game is published with a declared budget
  (`llm budget set`, above) and that player approved it on the game's page in the Genex app before
  Play. `budget_not_approved` there is the correct answer for a game nobody approved a budget for,
  and a one-time call is `native_unsupported`: the game plays its written lines with its label.
  Never start the packaged app yourself from a shell to test its AI, and never report that answer
  as a broken feature.
- The published game's budget is the declared one, never what the game's own `RequestSpendGrant`
  options say: the plugin does not send them there. So every `Generate` names a `modelId` that is
  in the declaration's `models` and a `maxCredits` no higher than its `perCallMaxCredits`, and you
  change the declaration (`llm budget set`) whenever you change either in the code. A practice play
  cannot show a mismatch: the helper approves what the game asks for.
- A call that fails settles `status` `failed` with the reason's code in `error`, and, when Genex
  says so beside the code, which rule broke in `reason` and where in `at` (for `invalid_schema`,
  such as `ref_not_supported` at `schema.properties.mood`). The game shows
  `GenerationErrorMessage(<error>)`, a sentence for that code, and keeps the code readable: small
  after the sentence or on a debug key, with `reason` and `at` beside it when the result has
  them. The plugin also writes the code itself, with the HTTP status and those two,
  as one line starting `genex models:` in Unreal's log, and in a packaged Shipping game, which
  keeps no Unreal log, in `Genex.log` in the game's log folder. So nobody rebuilds a game to learn
  a code: when the person reports a failed play of the published game, read the code before
  changing anything. Run `llm calls` with `failed` true (above), ask what the screen said, and ask for that file.
  What the codes mean: `invalid_schema` the schema breaks a rule above (`reason` and `at` say which and where);
  `grant_insufficient_funds` the player's credits do not
  cover the call (they top up, the budget resumes); `grant_price_unreasonable` the call's
  `maxCredits` is above the declared `perCallMaxCredits`; `model_not_available` the `modelId` is
  not in the declared `models`, or Genex does not serve it; `provider_budget_insufficient` the
  `maxCredits` is below what this model's input may cost (the ceiling rule above: raise it and the
  declared `perCallMaxCredits`); `provider_token_limit` the answer was
  cut off (raise `maxOutputTokens` when the result's `maxCredits` is below the call's, else
  `maxCredits`: the rule above);
  `session_revoked` the sign-in that approved the budget ended, so they approve again;
  `budget_not_approved` nobody approved a budget. Say which one it was, and never guess between them.
- The final message for an Unreal game that calls a model says in one line that a Play in the
  Unreal editor answers with practice answers until the person presses Use my plan or Use real AI
  above the game in Live (Genex's own Play of the packaged app is answered the same way on a Mac
  and on Linux), and that the published game needs its budget declared and each player's approval
  on its Genex page.

## Never a provider's key

A game made here reaches a model through Genex, and nothing else. Never put a model provider's key
(OpenAI, Google Gemini, Anthropic, OpenRouter or any other) in the game: not in a `.env`, a config
file, the code, a Blueprint or a build setting. Never call a provider from the game, and never
suggest either to the person, whatever stands in the way. A shipped game hands whatever it holds
to every player, so a key in it is a key given away, billed to the person. When Genex cannot
answer yet (no budget, a command this version lacks, a refusal), the game plays its written lines
with its label, and you tell the person plainly what is missing and what brings it.

## When the written lines play, the game says so

Whenever the game plays its written lines instead of a model (the Genex app's `native_unsupported`,
a guest, a declined or ended budget, a refusal, `local_test_unsupported` where no helper answers),
it shows a small visible label saying so and why, for example "Written lines: no AI budget". Never
an error, and never a silent swap that reads as a broken AI. A practice answer is not a fallback and
gets no such label.

## A game that listens and speaks

- When the person wants the player to talk to the game, or its characters to speak aloud, build it
  on Genex voice. Read
  `genex__skill {"name":"genex-llm-in-games","file":"skills/genex-llm-in-games/references/voice.md"}`
  first: `getVoiceCatalog()`, `voice` on the budget request, `createVoiceRecorder()` and
  `transcribe()` for listening, `createSpeaker()` for speech.
- Never the browser's own `SpeechRecognition`, `webkitSpeechRecognition` or `speechSynthesis`. In
  Studio's preview the recognition object exists but hears nothing (it needs Google's speech
  service, which Studio's browser does not have), the Genex app has none, and where it works it
  sends the player's voice to a company the approval sheet never named.
- Voice is an upgrade of a text conversation that already works. `getVoiceCatalog()` answers
  `enabled: false` wherever voice is not served; the game then takes typed input and shows its
  lines as text, with the small visible label this preface asks for ("Voice: not available here").
  Build and check that path first.
- Studio's preview serves voice through the practice helper, free: `transcribe()` returns made-up words and `speak()` a soft placeholder babble as
  long as the line. That proves the wiring (the recording, the queue, the subtitles, an
  interruption), never how a voice sounds. In Live, once the person presses Use real AI, real voices
  answer inside the same credit cap; a real voice call there costs at least one credit.
- Until a bench has run, the provisional budget covers voice as it stands: `perCallMaxCredits` 16
  holds one spoken line of any length the catalog allows, on any tier. Keep a spoken line to one to
  three sentences, ask for the `standard` tier unless the person asks for the best voice, and
  estimate honestly: `estimatedCharactersPerPeriod` is the lines a period holds times their length,
  `estimatedSecondsPerPeriod` the seconds a player talks.
- A game that records the player always declares the microphone in its `package.json`:
  `"genex": { "capabilities": ["microphone"] }`. Studio's Live reads that line to offer the person
  the microphone, so without it `createVoiceRecorder().start()` is refused in Live however the game
  is written. A draft or gallery publish prints what the build is given
  (`On its Genex page this build is given: microphone.`); an undeclared build is refused the
  microphone on its Genex page without the player being asked. The rules are in
  `genex__skill {"name":"genex-threejs-embed-auth","file":"skills/genex-threejs-embed-auth/references/shells.md"}`.
- Studio's Live preview grants the microphone to a game that declares it, once the person allows it
  in Live's bar. Your own preview windows never get it and the Genex app never grants it, so you
  cannot record there: check the listening path through the typed input, and check speech by
  calling the speaker from a click.
- The final message for a game with voice says in one line that talking to it needs Live with the
  microphone allowed, that the preview's voice is a placeholder until Use real AI is on, and that
  the game also takes typed input.

## Not in Studio yet

These parts of Genex CLI 1.46.5 are left out of the card below because Studio cannot run them yet:

- `llm bench` takes no `system` or `messages` option here. Put the system text and a typical
  history into the bench prompt itself, so the measured size is the real call's.
- Practice mode (`llm practice`) and creator-paid budgets (`llm sponsor`, `sponsored: true`) are
  commands Studio does not run. `features.sponsor` may read true on a stand; a game made here
  still asks the player for the budget.
- Model calls from a multiplayer server room (`shareWithRooms`, `lendSpendGrantToRoom`,
  `ctx.models`) are not built here. `features.roomCalls` may read true on a stand; a game made here
  calls the model from the player's page.
- Unity, Godot and Rust games have no model-call binding in Studio.
- Voice and the judge in an Unreal game: `UGenexModelsSubsystem` has no voice calls, and under Use
  my plan the judge stays practice.

`system`, `messages`, the controls and `features` work: Studio ships the SDK that has them.

## Reading the reference

Read the pricing reference with
`genex__skill {"name":"genex-llm-in-games","file":"skills/genex-llm-in-games/references/pricing.md"}`.

Genex's optional advice on designing the feature (the system instruction and turns, state as
data, legal moves, memory, several characters in one call, rules a character writes, hostile
player text) is `play-time-models` in the `genex-recommendations` plugin.

Other commands map onto Studio tools as the `genex` skill describes (`genex__skill {"name":"genex"}`).

<!-- upstream @genex-ai/cli-demo/templates/skills/genex-llm-in-games/SKILL.md v1.46.10 sha256 37bf08622702adbf0efba8a764dc4b36128dae5a71cf3e08e876dc481b2f222e -->
---
name: genex-llm-in-games
description: Call a language model from a running game — NPCs that answer in their own words, AI opponents, teammates and agents that plan and act, a narrator or game master, a judge of what the player typed, quests written per save — and let players talk to characters that answer aloud. The PLAYER pays and approves on a Genex surface. Covers one-time calls and standing budgets, the ceiling, streaming, the judge, voice and every refusal.
---

# Genex LLM in Games

A Genex game can call a language model **while the player is playing** and get
back text or JSON. Nothing else: no images, no code execution, no tools. Where
the stand serves voice, the same budget can also turn what the player says
into text and speak the game's lines aloud
([references/voice.md](references/voice.md)).

**The player pays, and the player approves.** Funding is their Genex credits —
billed as used, never past the per-call ceiling your game declares — or their
own Claude / ChatGPT plan, chosen on a Genex-drawn surface your game cannot
render, skin or bypass. The game holds no provider key, sees no credential, and
never talks to a model vendor.

Two modes. Picking the wrong one is the most expensive mistake on this lane:

| | One-time | Standing budget |
| --- | --- | --- |
| Shape | `generate()` — one approval popup per call | `requestSpendGrant()` once, then `generate({ grantId })` many times, no popup |
| Fits | a rare, deliberate moment the player asked for | a loop — NPCs thinking, a director reacting, anything per-wave or per-minute |
| Ends | when that call settles | at the player's limit, a Stop, or 24h |
| Gesture | must run inside a click handler | none needed once the grant is active |

A popup per NPC turn is not a feature, it is an interruption. More than a call
or two per session means a grant.

**Deciding, not writing? Use the judge.** When the game needs to KNOW something
— is this NPC lying, which of five moods is the player in, how threatening is
the scene on a scale — and not to produce words, ask the grant's classifier with
`judge()` instead of asking `generate()` for a label. It answers typed questions
(`choice`, `score`, `noul`) with calibrated probabilities in about a third of a
second, writes no prose and cannot drift out of your options. It is grant-only
and billed as used: each call is a small fraction of a credit and accrues on the
budget, so a check every turn is affordable where a generate every turn is not.
`generate()` for words, `judge()` for decisions; a feature often wants both —
the judge picks the branch, generate writes the line.

**Words the player watches appear? Stream them.** Dialogue, narration, an NPC's
reply in a speech bubble: under a grant, `generateStream()` is the same call as
`generate({ grantId })`, but the text arrives while the model writes it instead
of all at once after it. Keep `generate()` for answers the game only uses whole
(a quest object, a list of decisions) — nobody watches those being written.


## Step 0 — is the lane live on this stand?

```bash
npx genex llm models
```

- **live** — it prints the FEATURED models this stand serves, and how many more
  there are.
- **off on this stand** — the routes answer 404.
- **misconfigured** — an operator fix, not a game bug.

The stand's catalog is synced and filtered, so it can hold far more rows than
anyone wants to read. `npx genex llm models --all` lists every
row.

Model ids come from that command and from `getGenerationModels()` at runtime.
Never write one into the game's source: they differ per stand, and a hardcoded
id is a feature that dies on somebody else's environment. **A picker's label
must be the model's own `label`** — a name you invent for a row ("Fast", "Smart")
is a label that differs from the model the player is billed for.

## The SDK surface (exact — do not invent methods)

From `@genex-ai/embed-sdk`, already installed. `initEmbed()` must have run and
identity must be resolved first — `$genex-threejs-embed-auth`.

- `getGenerationModels()` — `{ models, featuredCount, … }`, featured first. Any
  picker renders from this, never from a list you wrote: show the rows where
  `featured` is true (or all of them when `featuredCount` is 0) and offer the
  rest only if the player asks. Each row carries `label`, `vendor`,
  `contextLength`, `personalPlan` and `structuredOutputs`; render `label`
  verbatim, so the name on screen is the model that gets billed.
- `getGenerationModels()` also says what this stand can do beyond the base
  call, as `features`: `messages`, `sponsor`, `sponsorGuests`, `roomCalls`,
  `moderation` (`'off' | 'log' | 'enforce'`), and `paused` beside it. Decide
  from these, never from a version number.
- `generate({ modelId, prompt, outputFormat, schema?, maxCredits,
  allowExternal?, idempotencyKey?, grantId?, timeoutMs?, system?, messages?,
  temperature?, topP?, stop?, seed?, reasoningEffort?, cacheSystem? })` →
  `{ status, generationId, output, source, error }` plus billing fields
  (`billingStatus`, `maxCredits`, `reservedCredits`, `chargedCredits`, their
  display-USD twins). `maxCredits` is the call's CEILING, never a price.
  `system` is the game's own instruction; `messages` is earlier turns
  (`{ role: 'user' | 'assistant', content }`, plain text, starting with `user`
  and alternating), with `prompt` as the newest user turn. Where the stand
  does not take them (`features.messages` false) the SDK folds them into one
  prompt in the same order and drops the controls, so write the game this way
  everywhere. Each model row lists the `controls` it takes; a control it does
  not take is `unsupported_parameter`, refused before any charge. All of it is
  input the player pays for on every call.
- `requestSpendGrant({ models, perCallMaxCredits, perCallEstimateCredits?,
  disclosure: { periodLabel, estimatedCallsPerPeriod, estimatedCreditsPerPeriod },
  maxConcurrent?, maxCallsPerMinute?, allowExternal?, judge?: { enabled,
  estimatedCallsPerPeriod }, idempotencyKey? })` →
  `{ status, grantId, … the limits the player approved }`; status is `active` |
  `canceled` | `expired` | `failed` | `pending`. `perCallEstimateCredits` is the
  honest per-call figure the disclosure is built on; left out, it is the
  ceiling. `periodLabel` is exactly `'minute'`, `'hour'` or `'session'`
  (anything else is `invalid_disclosure`).
- `judge({ grantId, state, questions, idempotencyKey?, timeoutMs? })` →
  `{ status, generationId, answers, error, billing }` — the grant's classifier,
  answered in the same response. `questions` is 1–64 named `choice`
  (`{ instructions, criteria: { option: description } }`), `score`
  (`{ instructions, criteria: [levels, lowest first] }`) or `noul`
  (`{ instructions }`); each answer has its question's type, and `noul` is a
  probability — pick your own threshold. Needs a budget requested with `judge`.
- `generateStream({ …the generate() options, grantId, onDelta?(text, soFar),
  onPartialField?(name, partialText), signal? })` → the same result as
  `generate()`. Grant-only. `onDelta` hands over each piece and all the text so
  far; for `outputFormat: 'json'`, `onPartialField` reports the schema's FIRST
  top-level string property as far as it is written — put the spoken line first
  in the schema. `signal` stops the reading, never the call (it still finishes
  and is charged).
- `getSpendGrant(grantId)` — live state and counters; the ONE source for an
  in-game budget readout.
- `stopSpendGrant(grantId)` — the game's own stop door. Prospective: no further
  calls are admitted, anything in flight drains and settles.
- Voice, where `getVoiceCatalog()` answers `enabled: true` and the budget was
  requested with `voice`: `transcribe({ grantId, audio })` (a recording in,
  the words out), `speak({ grantId, text, voice, tier? })` (a line in, audio
  out), and the two helpers a game should use instead of raw audio code,
  `createVoiceRecorder()` (push to talk) and `createSpeaker({ grantId, voice,
  tier? })` (speaks a streamed reply sentence by sentence). Read
  [references/voice.md](references/voice.md) before writing any microphone or
  speech code; never use the browser's `SpeechRecognition` or `speechSynthesis`.
- `waitForGeneration(id)` / `getGeneration(id)` — re-attach to a call already
  started, including after a reload.
- `generationErrorMessage(code)` — one player-facing sentence for an error code.
- `requestWorkflow(…)` — a registered workflow's own door, unchanged: keep
  sending what that workflow's offerings ask for.

The credit names arrived in `@genex-ai/embed-sdk` 0.27.0. On `generate()`,
`generateStream()` and `requestSpendGrant()` the coin spellings —
`estimateCoins`, `perCallMaxCoins`, `perCallEstimateCoins` and
`disclosure.estimatedCoinsPerPeriod` — are deprecated: still accepted, and read
as the same numbers in credits. Write the credit names in anything new, and
rename them when you touch old code.

```ts
askButton.addEventListener('click', async () => {   // a real click
  const res = await generate({                      // FIRST statement, no await before it
    modelId, outputFormat: 'json', schema: ANSWER_SCHEMA,
    prompt: askPrompt(npc, playerLine),
    maxCredits: NPC_CALL_MAX,                       // benchmarked — see below
    idempotencyKey: `npc:${npc.id}:${turnId}`,
  });
  applyGeneration(res);                             // the one writer — see below
});
```

**`generate()` and `requestSpendGrant()` are the first statement of the click
handler, before any `await`.** The approval popup is reserved synchronously off
the gesture; an `await` in front of it loses the gesture and nothing opens.
`generate({ grantId })` needs no gesture at all — that is what a grant buys.

**Two shells have no approval surface, and say so before anything is asked or
charged.** Inside the Genex app every call on this lane resolves
`{ status: 'failed', error: 'native_unsupported' }`; on a dev server in local
test mode it is `local_test_unsupported`. Neither is a fault in the game. `getShell()`
from `@genex-ai/embed-sdk` names the shell. Which
shell draws what is in `$genex-threejs-embed-auth` (`references/shells.md`).

## `maxCredits` is a ceiling, not a price

The player is billed **as used**: the call's real provider cost plus the
platform fee, in credits. A one-time call is captured rounded UP to a whole
credit when it settles; a call under a budget adds its exact fraction to the
budget, and the player's credits move one whole credit at a time. A failed or
canceled attempt is billed the work the model did; one with no model work at
all costs nothing.

So the game declares no price. It declares a per-call **ceiling** — `maxCredits`
on `generate()`, `perCallMaxCredits` on a budget — and no call is ever billed
past it. The ceiling has a second job: **it also decides how long the answer
may be**, because each call's room to answer is funded from it. A number picked
by feel either cuts answers off or asks the player to approve far more than a
call ever costs.

**Benchmark, then declare:**

```bash
npx genex llm bench "<the real prompt, with a real example filled in>" \
  --schema ./answer.schema.json --samples 3 --max-credits <n> --user-approved
```

It runs on **your own credits**, on the development lane, and prints what each
sample really cost and was charged, then the numbers to declare:

- `Declare maxCredits` — the p95 real cost with the platform fee and the
  server's own recommended headroom applied, never below the room the answer's
  length needs. That is `maxCredits` on every call of this prompt.
- `Grant perCallMaxCredits` — the same over the worst sample. That is a
  budget's `perCallMaxCredits`; declare it verbatim rather than deriving a
  ceiling from the charged `max`, which carries neither the headroom nor the
  answer's length and gets the budget's calls refused.
- `Per-call estimate: about … credits per call` and
  `Grant perCallEstimateCredits` — the measured average, fee included, and that
  average rounded up to a whole credit: the honest figures a budget's disclosure
  is built on.

Declare the printed numbers once a bench has run. Never work them out from a
vendor's price list, never add a margin of your own. Full procedure — reading
p50/p95, turning the loop into disclosure numbers, re-benchmarking after a
prompt change — is in [references/pricing.md](references/pricing.md).

A sample cut off at your `--max-credits` is not a sample: re-run with a higher
one. When the bench says the answer is longer than one call on this stand may
produce, ask for a shorter answer. `--max-coins` is the old name of
`--max-credits` and still works, with a line saying so.

Only samples that **succeeded and settled** are measured. A sample the
provider refused at its door (`provider_http_<status>`) ran no inference and
cost nothing; the bench prints the code, the provider's own message and, for a
401 or 403, that this is the stand's provider configuration refusing the model
— an operator's problem, never something to fix in the game. A sample refused
as `generation_limit` never started: you already have the lane's three ad-hoc
calls open, or recently stopped with their bill still pending. The bench says
how many slots are held and stops. Do not re-run it into the same refusal —
read `npx genex llm status`, then wait for a bill to resolve or
`npx genex llm cancel <id>` an active call.

```bash
npx genex llm status        # this project's open calls: active, or awaiting their bill; N of 3 slots held
npx genex llm cancel <id>   # stop an ACTIVE call; a stopped one is reported, not cancelled
```

## The schema dialect (write exactly this)

`schema` is read by the platform before the call. Write it as a JSON object in
this subset, and it is the whole subset:

- `type`: `object`, `array`, `string`, `number`, `integer`, `boolean`, `null`
- objects: `properties`, `required`, and `additionalProperties: false` on
  **every** object (required, not optional)
- arrays: `items`
- `enum` (strings, numbers, booleans, `null`)
- `minimum` / `maximum`, `minLength` / `maxLength`, `minItems` / `maxItems`
- `description` and `title`, on any node

A schema that is nearly this is repaired and served, not refused, on a stand
that repairs schemas and in `genex llm practice` (CLI 1.46.3+): an object that
leaves out `additionalProperties: false` is closed, a schema sent as JSON text
is parsed, a call with a `schema` is a JSON call whatever its `outputFormat`
says, `const` becomes a one-value `enum`, `["string","null"]` becomes `string`,
and every other keyword is left out (`$schema`, `default`, `examples`,
`pattern`, `format`, …). **Left out means not enforced**: no answer is checked
against a `pattern` or a `format`, so say that rule in the property's
`description` and check it in the game.

What the subset cannot express is still `invalid_schema` at the door (nothing
is charged, nothing runs), and the refusal says which rule and where:
`{ "error": "invalid_schema", "reason": "ref_not_supported", "at": "schema.properties.npc" }`.
The reasons: `ref_not_supported` (`$ref`), `combinator_not_supported` (a real
`anyOf` / `oneOf` / `allOf` choice), `properties_missing` (an object that lists
none), `items_missing` (an array that names none), `type_missing`,
`type_not_supported`, `too_deep` (more than five levels below the top),
`too_many_properties` (over 32), `property_name_not_allowed`,
`enum_not_allowed`, `bound_not_allowed` and `not_a_schema`.

Keep the schema in one file (`./answer.schema.json`), benchmark with that
file, and ship the same object — a schema that passed the bench passes the game.

## Standing budgets

```ts
const grant = await requestSpendGrant({          // inside the click handler
  models: [modelId],
  perCallMaxCredits: NPC_GRANT_MAX,              // the bench's "Grant perCallMaxCredits"
  perCallEstimateCredits: NPC_CALL_ESTIMATE,     // its "Grant perCallEstimateCredits"
  disclosure: {
    periodLabel: 'minute',
    estimatedCallsPerPeriod: 10,                 // 5 NPCs, one decision each per 30s
    estimatedCreditsPerPeriod: Math.ceil(10 * NPC_CALL_AVERAGE),  // calls × the measured average
  },
  maxConcurrent: 2,
  maxCallsPerMinute: 30,
});
if (grant.status !== 'active') { runWithAuthoredLines(); return; }
await savePlayerState({ ...state, grantId: grant.grantId });
```

**The disclosure is computed from this game's own loop, never wished for.** Five
NPCs deciding once every thirty seconds is ten calls a minute. The player sees your estimate
attributed to the game, beside the platform's own worst case built from
`perCallMaxCredits`; an estimate that is transparently low is a grant that dies
mid-session. Each call under the budget still declares its own `maxCredits`,
and it may not be above the budget's `perCallMaxCredits`:

```
perCallEstimateCredits  ≤  perCallMaxCredits  ≤  the limit the player approves
maxCredits on each call  ≤  perCallMaxCredits
```

**Using the judge too?** Add `judge: { enabled: true, estimatedCallsPerPeriod }`
to the same request — the checks you really expect per `periodLabel`, from the
same loop arithmetic. The sheet tells the player the game also uses a fast
classifier billed as used, with the platform's own worst case beside your count.
A judge-only feature passes `models: []`. A budget with the judge is paid from
the player's credits only, and judge calls share the budget's `maxConcurrent` and
`maxCallsPerMinute`: batch questions into one call (up to 64) rather than one
call per question.

**Streaming a reply under the budget:**

```ts
const res = await generateStream({
  grantId, modelId, outputFormat: 'json', schema: LINE_SCHEMA,   // `line` is its first property
  prompt: npcPrompt(npc, playerLine), maxCredits: NPC_CALL_MAX,
  idempotencyKey: `npc:${npc.id}:${turnId}`,
  onPartialField: (_name, soFar) => npc.bubble.show(soFar),     // provisional
});
applyGeneration(res);                                            // the answer is THIS
```

The pieces are provisional: a call can still fail after text has shown (the
model broke off, the JSON missed the schema), so the bubble shows them and
`applyGeneration` decides what the game keeps — the same one writer as always.
Ceiling, benchmark and receipt are `generate()`'s: a started stream is billed the
work it did even when the player walks away mid-sentence. A stream holds one
of the budget's `maxConcurrent` slots until it has settled. Sometimes the reply
arrives whole — a busy stand, a retried call, a budget on the player's own plan —
and `onDelta` then gets the whole text once; the game needs no second path.

What each grant-ending code means:

| code | what happened |
| --- | --- |
| `grant_limit_reached` | the approved limit is spent |
| `grant_stopped` | the player pressed Stop |
| `grant_expired` | 24h passed, or the session ended |
| `waiting_for_plan` | their own plan is rate-limited for the stated time: not a failure, and there is no paid fallback |
| `grant_insufficient_funds` | the player's credits ran out before the next call |

Draw the readout from `getSpendGrant(grantId)` — calls made, credits settled,
what remains — never from a counter the game keeps itself. A finished grant may be
re-requested, but only from a **fresh deliberate click**: a silent auto-renew is
the exact shape a standing approval exists to prevent.

## The receiver pattern — one writer, two entry points

A generation outlives the frame that asked for it; reloads and closed tabs land
in the middle of one.

```ts
function applyGeneration(res) {     // THE only place output becomes game state
  if (res.status !== 'succeeded') return showLine(generationErrorMessage(res.error));
  const parsed = ANSWER.safeParse(res.output);   // validated against YOUR expectation
  if (!parsed.success) return showLine("The voice trails off.");
  speak(parsed.data.line);
  savePlayerState({ ...state, pendingGenerationId: null });
}
```

- The click path writes `generationId` into player state **before** awaiting.
- Boot reads any stored id, calls `waitForGeneration(savedId)`, and passes the
  result to the **same** `applyGeneration`. One writer, two entry points, is the
  difference between "works once" and "survives a reload".
- Output is **data, never authority**: it may not grant Nex, items,
  entitlements, scores or progression by saying so. `source: 'external'` carries
  `modelProvenance: 'unverified'` because it is user-supplied — check it exactly
  as you would check typed player input.

## Errors land on the player's credits

There is no compensation lane, so this is all work you do before the call:

- **Validate inputs first** — a malformed prompt is still billed.
- **Always set `schema` for `outputFormat: 'json'`** — unschema'd JSON is the
  commonest way a call is charged and the result is unusable. Write it in the
  accepted dialect above; a schema that cannot be served is `invalid_schema`
  and costs nothing, but it is a feature that never runs.
- **Keep prompts short.** Long context is most of the bill.
- **Never loop `generate()` without a grant**, and never retry in a loop — each
  attempt is a separate charge, and a one-time call is at least one whole credit.
- **`generationErrorMessage(code)`** turns every code into words a player can
  read.
- **`status: 'unknown'` is not a failure.** It means the charge is not known
  yet, billing pending. Say "still settling", keep the reserved figure in the
  readout, re-read with `getGeneration(id)` — never call it failed, never retry.

## What the Genex side already does — do not rebuild it

The approval sheet shows the model, the prompt, the ceiling and the terms; the
game renders no price sheet. **Subscription funding is chosen only there** —
never add a "Your plan" row to the game's model picker, because a game cannot
offer a funding source. When the player's own watcher is online the personal-plan
answer arrives by itself and the game just waits, exactly as it waits for a
credit-funded call. The Genex dashboard header shows progress, active grants with
their spend, and a Stop; a Stop pressed there reaches the game as `grant_stopped`.

## Never

- **Never execute returned output** — no `eval`, no dynamic import, no scene
  graph or shader built from model text, no URL fetched because the output said so.
- **Never bundle a creator credential in a game.** Benchmarking is a CLI action
  on your machine, never something a shipped build does.
- **Never hand-roll fetch to the runtime API** — the SDK owns the approval
  handshake, and a hand-rolled call cannot obtain one.
- **Never hardcode a model id, a stand URL or a margin.**
- **Never let the model be an authority over money, items or rewards**
  (`$genex-monetization` owns what may move a wallet).

These are source contracts, not a claim that every stand runs this lane —
`npx genex llm models` is what tells you.

## Checklist

- [ ] `npx genex llm models` says the lane is live
- [ ] Model ids come from `getGenerationModels()`, never from source
- [ ] The picker offers the featured set, labelled with the server's own `label`
- [ ] `maxCredits` — and a budget's `perCallMaxCredits` / `perCallEstimateCredits` — are the figures `npx genex llm bench` printed, verbatim, or the provisional ceilings — never a charged number
- [ ] No coin spelling (`estimateCoins`, `perCallMaxCoins`, `estimatedCoinsPerPeriod`) in new code
- [ ] The schema uses only the accepted dialect (no `$ref`, no real `anyOf`; a `pattern` or `format` is not enforced)
- [ ] A bench refused as `generation_limit` was answered with `npx genex llm status`, never a retry
- [ ] `generate()` / `requestSpendGrant()` is the first statement of a click handler
- [ ] A repeated-call feature uses a grant; a one-off uses `generate()`
- [ ] A decision (a label, a yes/no, a level) is a `judge()` question under the grant, not a `generate()` asked for a word
- [ ] Dialogue the player watches appear uses `generateStream()` under the grant; the resolved result, not the pieces, goes to `applyGeneration()`
- [ ] Disclosure numbers derive from the real loop and the bench's measured average
- [ ] Every grant-ending code is handled
- [ ] The in-game readout comes from `getSpendGrant()`
- [ ] Exactly one `applyGeneration()` writer; boot re-attaches with `waitForGeneration()`
- [ ] `generationId` is saved BEFORE the await
- [ ] Output is schema-validated and grants nothing by itself
- [ ] `unknown` reads as "still settling", never as a failure
- [ ] The game renders no price sheet and no funding picker
- [ ] `content_blocked` and a queued call are handled

## Troubleshooting

**A published game's call failed — run this first:**

```bash
npx genex llm calls --failed   # this game's failed calls, newest first; --limit <1-100>, --json
```

It reads what the server recorded for each call (the game's owner only; no
player, prompt or answer is in it): the error code, the call's ceiling beside
the budget's, what it was charged, and its output tokens against the cap it ran
with. Under a code you can fix, one line says what to change. Without
`--failed` it lists the answered calls too. A call refused before it started
(`grant_price_unreasonable`, `provider_budget_insufficient`,
`model_not_available`, `invalid_schema`) is not in the list — the game got that
code as the call's own answer, so log `res.error` in the game.

**The budget dropped but the call says `chargedCredits: 0`** — nothing was
overcharged. While a call runs the budget HOLDS that call's `maxCredits`, so
`remainingCredits` drops by the ceiling, not by the cost, and the hold comes
back when the call settles. What was really spent is `spentCredits`. A call
under a budget always reads `chargedCredits: 0`: its cost is on the budget
(`metered.chargedUsdPicos`), a fraction of a credit at a time.

**Everything on this lane 404s** — runtime generation is off on this stand.
Nothing to fix in the game.

**Nothing opens when the player clicks** — an `await` ran before `generate()`
and the gesture was lost. Move the call to the first line of the handler.

**`player_wallet_required`** — ONE code for the two early dead ends: a guest on
any build, and anyone but the game's OWNER on a `genex preview` test build.
`waitForPlayer()` tells them apart. `guest: true` — guests play but have no
credits to spend. Signed in and still refused on a test build —
that account does not own the game. Open the preview signed in as the owner and
the call works there, before any player sees it: the same sheet, the same
terms, billed to the owner's own credits or plan, marked "test build" on Genex.
Everyone else can use it after `genex promote`. The SDK's stock sentence for
this code covers both causes.

**`grant_price_unreasonable`** — a call under the budget declared a `maxCredits`
above the budget's `perCallMaxCredits` (or a judge call's worst case is above
it). Declare the bench's `Declare maxCredits` on each call and its
`Grant perCallMaxCredits` on the budget — the second is never below the first.

**`insufficient_credits`** — the player's credits cannot cover this one-time
call's ceiling. Say it once in-fiction, keep the authored fallback, and never
retry in a loop; the Genex sheet already offers them a top-up. From
`npx genex llm bench` it is YOUR balance: the bench prints what it can spend.

**`credits_unverified`** — the player's Genex email is not verified, and credits
pay only for a verified account. Show the feature as verify-to-use rather than
hiding it; nothing was charged.

**`generation_paused`** — the platform has paused paid generation for now. Not
the game's fault and not the player's: keep the authored fallback, try again
on a later deliberate click, never in a loop.

**`judge_not_enabled`** — the budget was approved without the judge. Request a
new one with `judge` from the next deliberate click; never auto-renew.
**`judge_requires_grant`** — the judge's model was sent to `generate()` with no
budget; the judge is grant-only and is called with `judge()`.
**`judge_requires_credits`** — a judge call under a budget that is not paid
from the player's credits (their own plan cannot pay the judge). Request the
budget with `judge` and let it be credit-funded; keep the authored branch.
**`judge_period_limit`** — the checks reached the ceiling the player approved for
the period (your own `estimatedCallsPerPeriod` at the largest size): wait, and
if it keeps happening your declared rate is too low — fix the loop or the
estimate, never retry in a tight loop.

**`content_blocked`** — this stand checks what a game sends to a model and what
comes back (`features.moderation` is `'enforce'`). The result says which side:
`contentBlocked: 'input'` (the text sent was refused before the model ran;
nothing was charged) or `'output'` (the answer was withheld; the attempt is
charged like any failed one). Show `generationErrorMessage(res.error)` or an
in-fiction line, let the player change what they typed, and never resend the
same text automatically. Violence and dark themes in a game's fiction are not
what this blocks: do not water prompts down in advance.

**`unsupported_parameter`** — a control (`temperature`, `seed`,
`reasoningEffort`, ...) the chosen model does not take; the answer names it.
Nothing was charged. Read the model's `controls` from `getGenerationModels()`
and send only those. **`invalid_messages`** — `messages` breaks the turn rule
(start with `user`, alternate, plain text).

**A call stays `queued`, or the judge answers `judge_busy`** — the stand or
this game's share of it is busy. Wait for the result; retry a judge check on
the next natural beat, never in a loop. Prefer `generateStream()` where the
player is watching: the first words arrive sooner than a whole answer.


**An old call reads back empty** — a stand may remove the stored prompt and
answer of settled calls after a retention period (`textRemovedAt` on the
view). Save what the game needs when the call resolves; never treat Genex as
the game's memory.

**`stream_requires_grant`** — `generateStream()` was called without a
`grantId`. Streaming is grant-only: a one-time call waits on the player's
approval popup, so use `generate()` for it.

**`generation_limit`** — three ad-hoc calls are already in flight for this
account, or recently stopped with their bill still pending; a pending call
stops counting ten minutes after it was dispatched. From the bench: run
`npx genex llm status`, then wait or `npx genex llm cancel <id>` an active one —
never re-run into the same refusal. In the game: the player is clicking faster
than one-off calls are meant for, which is the signal that this feature wants a
grant.

**`provider_http_<status>`** — the provider refused the call at its door, before
any inference: it cost nothing and is not a sample. Read the provider's own
message (`npx genex llm status` prints it under the row). A 401 or 403 is this
stand's provider configuration refusing the model — tell the operator, and
build nothing around it in the game.

**`provider_token_limit`** — the answer was cut off: the model ran out of room
before it finished, and the attempt is still billed. Run
`npx genex llm calls --failed` first: it says which cause it was, with the
call's own numbers. Three causes, most likely first. The model thinks before it
writes (most current models do, Gemini 3.8 Flash among them) and the thinking
is spent from the same `maxOutputTokens`: an answer that comes back empty at a
small cap is this one. Give the call room (`maxOutputTokens` of 2,000 or more
for a short line on such a model), and where the stand lists `reasoningEffort`
for the model on `npx genex llm models`, ask for its lowest. The declared
`maxCredits` is too low for the answer's length: re-benchmark and declare what
the bench prints, never a charged number. A call under a budget can never run
above the budget's declared `perCallMaxCredits`, whatever the call itself asks
for. Or the answer is longer than one call on this stand may produce, and the
fix is a shorter answer (fewer fields, shorter strings, a length the prompt
states). After two cut-offs in a row stop calling and tell the player; never
retry in a loop.

**`invalid_schema`** — the schema holds something the accepted dialect cannot
express. Nothing was charged. Read `reason` and `at` beside the code (the HTTP
answer's body, the practice helper's answer): they name the rule and the place,
as listed under "The schema dialect". A refusal with no `reason` comes from a
stand that does not repair schemas: there, every object needs
`additionalProperties: false` and no keyword outside the subset is allowed
(`$ref`, `pattern`, `format`, `anyOf`, `default`, `examples`, `$schema`).

**`grant_concurrency` / `grant_rate_limited`** — the game calls faster than the
grant's own limits.

**`payer_busy`** — the player's account was busy on Genex for a moment and
nothing was charged or started. Retry once after a short pause, from the same
action; it is not a refusal.

**`grant_not_active`** — the saved `grantId` is finished. Clear the stored id
and re-request from a fresh click.

**`external_request_active`** — that player already has one personal-plan
request running. Wait for it; never fall back to charging credits instead.

**The call is billed but the result is unusable** — `outputFormat: 'json'`
without a `schema`. Add one; the charge already happened.

**A reload lost the answer** — `generationId` was not saved before the await, or
boot never calls `waitForGeneration()`. Both halves are required.

**The in-game readout disagrees with the Genex header** — the game is counting
calls itself. Read `getSpendGrant()` instead.
