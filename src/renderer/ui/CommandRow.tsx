/**
 * A terminal command the person runs themselves, with who it is for and a Copy button: the setup
 * screen's install and allow commands, and the stage's line for a program a game's build lacks.
 */
import { type JSX, useState } from "react";
import type { InstallCommand } from "../../shared/boot.ts";
import { SANDBOX_SETUP_WORDS as WORDS } from "../words.ts";
import { Button } from "./Button.tsx";

/** One command, with who it is for and a Copy button; `selector` names the row for the smoke runners. */
export function CommandRow({
  system,
  command,
  selector,
}: {
  system: string;
  command: string;
  selector: Record<`data-${string}`, string>;
}): JSX.Element {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    navigator.clipboard.writeText(command).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return (
    <div {...selector} className="flex items-center gap-3 rounded-[var(--radius-control)] bg-field py-1.5 ps-3 pe-1.5">
      <div className="min-w-0 flex-1">
        <div className="text-micro text-ink-3">{system}</div>
        <code className="block select-text break-all font-mono text-sm text-ink">{command}</code>
      </div>
      <Button aria-label={WORDS.copyCommand(system)} onClick={copy}>
        {copied ? WORDS.copied : WORDS.copy}
      </Button>
    </div>
  );
}

/** One install command, for the systems its package manager serves. */
export function InstallCommandRow({ install }: { install: InstallCommand }): JSX.Element {
  return (
    <CommandRow
      system={WORDS.system[install.manager]}
      command={install.command}
      selector={{ "data-install-command": install.manager }}
    />
  );
}
