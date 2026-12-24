/**
 * The renderer's own remembered choices in `localStorage`: every `studio.*` key, named once, and
 * reads and writes that never throw. Storage can be unavailable (a locked profile, a full disk,
 * a test without a window); a choice that cannot be remembered simply is not, and a value that
 * cannot be read is the default. The log and the stores hold state; these are preferences.
 */

/** Keys with one value each. */
export const STORAGE_KEYS = {
  sidebarOpen: "studio.sidebarOpen",
  chatWidth: "studio.chatWidth",
  previewView: "studio.previewView",
  activeThread: "studio.activeThread",
  lastGameThread: "studio.lastGameThread",
  reviewProject: "studio.reviewProject",
  effort: "studio.effort",
  lastModel: "studio.model.last",
  studioChatModel: "studio.studioChat.model",
  /** Which subscription models the picker lists, as set in Settings (`state/model-picker.ts` owns the format). */
  pickerModels: "studio.models.picker",
  terminalHeight: "studio.terminalHeight",
  /** The Live game's sound switch (`panels/stage/game-sound.ts` owns the values). */
  gameSound: "studio.gameSound",
  appearance: "studio.appearance.v1",
  /** The app's language: a locale or "system" (`renderer/language.ts` owns the values). */
  language: "studio.language",
  /** Home's background picture and effect (`home-backdrop/settings.ts` owns the format). */
  homeBackdrop: "studio.homeBackdrop.v1",
  /** Live backgrounds a model made for home (`home-backdrop/made-shaders.ts` owns the format). */
  homeBackdropShaders: "studio.homeBackdropShaders.v1",
  /** Set ("1") once home's Background panel has been opened: its button stops glinting. */
  homeBackdropFound: "studio.homeBackdropFound",
  /** The holiday look switched off on this computer: "off" (`holiday/season.ts` owns the value). */
  holidayLook: "studio.holidayLook",
  /** The season the standard background was chosen over the snow in (`holiday/season.ts` owns the value). */
  holidayBackground: "studio.holidayBackground",
  /** The notifications feed (`notifications.ts` owns the format). */
  notifications: "studio.notifications",
  /** Set once the first-launch welcome is finished or skipped on this profile. */
  welcomed: "studio.welcomed",
  /** The person's answer about usage analytics and its consent version (`analytics/consent.ts` owns the format). */
  analytics: "studio.analytics",
  /** Whether this install records replays and until when, drawn once (`analytics/consent.ts` owns the format). */
  analyticsReplay: "studio.analytics.replay",
  /** The newest log record analytics has counted, so a reload never counts one twice (`analytics/observers.ts`). */
  analyticsLogSeen: "studio.analytics.logSeen",
  /** A random id per game, never derived from its name (`analytics/game-ref.ts` owns the format). */
  analyticsGames: "studio.analytics.games",
  /** The screen an unfinished welcome stood on, gone once it ends (`analytics/welcome-report.ts` owns the value). */
  analyticsWelcomeScreen: "studio.analytics.welcomeScreen",
  /** The Genex promo after the welcome: queued, then settled (`genex-promo.ts` owns the values). */
  genexPromo: "studio.genexPromo",
  /** The games last opened in Play, newest first (`play/play-model.ts` owns the format). */
  playRecent: "studio.play.recent",
  /** Play's Genex card in the sidebar: "done" once dismissed (`play/play-model.ts` owns the value). */
  playPromo: "studio.play.promo",
  /** The sidebar's friends folded to their one line: "1" while folded (`play/SidebarFriends.tsx`). */
  sidebarFriendsFolded: "studio.sidebar.friendsFolded",
  /** Play's cover clips paused by the row's control: "1" while paused (`play/clip-playback.ts` owns the value). */
  playClipsPaused: "studio.play.clipsPaused",
  /** The Genex account last signed in on this Mac, for an offline start (`state/people.ts` owns the format). */
  genexMe: "studio.genex.me",
  /** The Genex account's balance as last read, shown while genex.games can't be reached. */
  genexCredits: "studio.genex.credits",
  /** The developer colour tweaker: open ("1") or not. */
  colorTweakerOpen: "studio.dev.colorTweaker.open",
  /** The developer colour tweaker's drafts and place (`appearance/tweaker/tweaker-memory.ts` owns the format). */
  colorTweaker: "studio.dev.colorTweaker",
} as const;

/** Keys kept per thread, engine, model, game or run. */
export const storageKeyFor = {
  /** A game chat's own model pick. */
  threadModel: (threadId: string): string => `studio.model.${threadId}`,
  /** The model a provider last named its default, per engine (`follow-default.ts` owns the value). */
  providerDefault: (engineId: string): string => `studio.model.providerDefault.${engineId}`,
  /** The roles panel's picks, per engine (`stored-roles.ts` owns the format). */
  roles: (engineId: string): string => `studio.roles.${engineId}`,
  /** Effort per model; Studio's assistant keeps its own apart from game chats. */
  effort: (studio: boolean, modelKey: string | null): string =>
    `${studio ? "studio.studioChat" : "studio"}.effort.${modelKey}`,
  /** Model preferences (context size, …) per model, split the same way. */
  preferences: (studio: boolean, modelKey: string | null): string =>
    `${studio ? "studio.studioChat" : "studio"}.preferences.${modelKey}`,
  /** A game chat's own effort; the per-model effort only seeds fresh chats. */
  threadEffort: (threadId: string): string => `studio.threadEffort.${threadId}`,
  /** The engine steps offer a game's Not now hid, by its record id (`chat/EngineStepsCard.tsx`). */
  engineStepsDismissed: (project: string): string => `studio.engineSteps.dismissed.${project}`,
  /** A game's asks for another Genex cover or clip and how long the last took (`genex/cover-asks.ts` owns the format). */
  coverAsks: (project: string): string => `studio.genex.coverAsks.${project}`,
  /** The stamp of a game's design board as the person last saw it (`panels/design/use-design-board.ts`). */
  designSeen: (project: string): string => `studio.design.seen.${project}`,
  /** The Live view last chosen for a game whose folder has more than one, as its observer key (`live-views.ts`). */
  liveView: (project: string): string => `studio.liveView.${project}`,
  /** Set ("1") once a Genex account has met its generated avatar (`play/AvatarWelcome.tsx`). */
  avatarWelcomed: (accountId: string): string => `studio.genex.avatarWelcomed.${accountId}`,
  /** The welcome asked this account for its nickname on this Mac (saved or closed): it never asks again here. */
  nicknameWelcomed: (accountId: string): string => `studio.genex.nicknameWelcomed.${accountId}`,
  /** The nameplate variant a Pro account rolled on this Mac (`nameplate/plate-variant.ts` owns the format). */
  plateVariant: (accountId: string): string => `studio.genex.plateVariant.${accountId}`,
} as const;

/** The IndexedDB database of cover sphere stills (`ui/cover-stills.ts` owns the format). */
export const COVER_STILLS_DB = "studio.coverStills";

/** The IndexedDB database of pictures added for home's background (`home-backdrop/images.ts`). */
export const HOME_BACKDROP_IMAGES_DB = "studio.homeBackdropImages";

export type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The window's storage, or null where there is none or touching it throws. */
export function browserStorage(): KeyValueStorage | null {
  try {
    return (globalThis as { localStorage?: KeyValueStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function readText(key: string, storage: KeyValueStorage | null = browserStorage()): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** False when the value could not be kept. */
export function writeText(key: string, value: string, storage: KeyValueStorage | null = browserStorage()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeKey(key: string, storage: KeyValueStorage | null = browserStorage()): void {
  try {
    storage?.removeItem(key);
  } catch {
    /* nothing to forget */
  }
}

/**
 * The same storage as an object for code that takes one (the model and role pickers), with every
 * call made safe: nothing it does can throw.
 */
export function safeStorage(storage: KeyValueStorage | null = browserStorage()): KeyValueStorage {
  return {
    getItem: (key) => readText(key, storage),
    setItem: (key, value) => void writeText(key, value, storage),
    removeItem: (key) => removeKey(key, storage),
  };
}

/** A JSON value, or `fallback` when the key is missing or does not parse. */
export function readJson<T>(key: string, fallback: T, storage: KeyValueStorage | null = browserStorage()): T {
  const raw = readText(key, storage);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown, storage: KeyValueStorage | null = browserStorage()): boolean {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    return false;
  }
  return writeText(key, text, storage);
}

/** A number kept as text, when it is finite and inside [min, max]; otherwise null. */
export function readNumber(
  key: string,
  min: number,
  max: number,
  storage: KeyValueStorage | null = browserStorage(),
): number | null {
  const raw = readText(key, storage);
  if (raw === null || raw === "") return null;
  const value = Number(raw);
  const inRange = Number.isFinite(value) && value >= min && value <= max;
  return inRange ? value : null;
}
