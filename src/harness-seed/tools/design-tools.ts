/**
 * The game's Design tab, for a local model's chat: `show_design` answers how to design on the board
 * and what it holds, opens the tab on an artboard with a card in the chat, and tells the canvas
 * what is being made or chosen among. The same tool, by the same name and words, that a coding
 * CLI's chat session is handed by the host (`main/core/design-board-prompts.ts`).
 */
import { ProjectTool } from "../loop/folder-facts.ts";
import { HostMethod } from "../loop/host-methods.ts";
import type { AnyRecord, HarnessTool } from "../types/harness.d.ts";

/** Told to a call with no game or no chat open. */
const NO_PROJECT = "Open a project first.";

/** The fields a call may pass on, each only as text. */
const FIELDS = ["page", "spot", "making", "choose", "note"] as const;

/** What the model wrote for each field, as text; anything else is no field at all. */
function textFields(args: AnyRecord): Partial<Record<(typeof FIELDS)[number], string>> {
  return Object.fromEntries(FIELDS.flatMap((field) => (typeof args[field] === "string" ? [[field, args[field]]] : [])));
}

export const tools: HarnessTool[] = [
  {
    name: ProjectTool.ShowDesign,
    description:
      "Genex's Design tab: this game's design as artboards on a canvas the person looks at beside the game, with a block in the chat that points to it. An artboard is a file in docs/design/: a picture, a 3D model, or a page (HTML and CSS) for what needs words and layout (the pitch, a map with call-outs, the core loop, rules as a table, the game's screens). A folder there is a section (world/, characters/, game-ui/). Put the design here before you build a new game or a large new part of one, once its direction is settled, and build what the person agrees to. Also when they ask for a design, a concept, ideas, options or a look. Not for a small fix or tweak, a question a sentence answers, or a progress report, and not when they said to just build. The person can drop their own pictures on the canvas; they land in docs/design/from-you/. Look at them before you design. The canvas is live: it shows a new or changed file within seconds, so put the first artboards up early and add the rest in front of the person. Call it with no page first: it answers how to design on the board and what the board holds now. After adding or changing artboards the person should look at now, call it with one of them and a note of a few words (what to look at, or what changed): the Design tab opens on it. With a spot it points at one place of that artboard and says the note there. Before you make artboards that take a while (pictures, models), new ones or ones already there that you make again, call it with making: the person watches them being drawn. When the person is to choose among artboards, call it with choose: only those wear Use this and Not this.",
    parameters: {
      type: "object",
      properties: {
        page: {
          type: "string",
          description:
            "An artboard's path below docs/design/, e.g. world/town.png or 01-pitch.html. Leave it out to read how to design on the board and what it holds.",
        },
        spot: {
          type: "string",
          description:
            'With a page: where on it to point, as percent across and percent down ("40,70" is a little left of the middle, two thirds down). The note is said at that spot. Leave it out to show the whole artboard.',
        },
        making: {
          type: "string",
          description:
            "The artboards you are about to make, in order, by the paths they will have below docs/design/, one to a line: new ones, and ones already there that you make again under the same path. The canvas shows each as being drawn until its file is written. At most 8.",
        },
        choose: {
          type: "string",
          description:
            "Artboards of the board the person is to pick among, one path to a line: each wears Use this and Not this, and no other artboard does. A new list replaces the last; an empty one ends the choosing. At most 12.",
        },
        note: {
          type: "string",
          description:
            'With a page: a few words for its block in the chat, on what to look at or what changed ("Three directions: pick one", "Added the swamp"). At most 200 characters.',
        },
      },
    },
    async execute(args, ctx) {
      const threadId = typeof ctx.threadId === "string" ? ctx.threadId : "";
      if (!ctx.project || !threadId) return { ok: false, content: NO_PROJECT };
      return ctx.call(HostMethod.GameShowDesign, { project: ctx.project, threadId, ...textFields(args) });
    },
  },
];
