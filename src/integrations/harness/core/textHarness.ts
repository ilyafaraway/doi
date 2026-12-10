import type { HarnessId } from "../../../features/sessions/model/session";
import { projectForCwd } from "../../../features/projects/model/projectForCwd";
import { spaceProviderBlock } from "../../../features/spaces/model/spaceProviders";
import { isHarnessAvailable } from "./availability";
import type { PrContent } from "../../../features/source-control/model/gitText";
import {
  generateHarnessCommitMessage,
  generateHarnessPrContent,
  warmupHarnessText,
} from "./registry";

const TEXT_HARNESSES: HarnessId[] = [
  "claude",
  "cursor",
  "codex",
  "grok",
  "opencode",
];

/** Pick the harness used for titles, commit messages, and PR text. */
export function pickTextHarness(
  preferred?: HarnessId,
  /** doi fork: skip agents this folder's space does not allow. */
  cwd?: string,
): HarnessId {
  const ordered =
    preferred && TEXT_HARNESSES.includes(preferred)
      ? [preferred, ...TEXT_HARNESSES.filter((id) => id !== preferred)]
      : TEXT_HARNESSES;
  for (const id of ordered) {
    if (isHarnessAvailable(id) && !(cwd && textBlock(cwd, id))) return id;
  }
  return preferred && TEXT_HARNESSES.includes(preferred) ? preferred : "cursor";
}

function textBlock(cwd: string, id: HarnessId): string | null {
  return spaceProviderBlock(projectForCwd(cwd), id, undefined);
}

function allowedTextHarness(cwd: string, preferred?: HarnessId): HarnessId {
  const id = pickTextHarness(preferred, cwd);
  const block = textBlock(cwd, id);
  if (block) throw new Error(block);
  return id;
}

export async function warmupText(
  cwd: string,
  preferred?: HarnessId,
): Promise<void> {
  return warmupHarnessText(allowedTextHarness(cwd, preferred), cwd);
}

export async function generateCommitMessage(
  cwd: string,
  preferred?: HarnessId,
  signal?: AbortSignal,
  paths?: readonly string[],
): Promise<string> {
  return generateHarnessCommitMessage(
    allowedTextHarness(cwd, preferred),
    cwd,
    signal,
    paths,
  );
}

export async function generatePrContent(
  cwd: string,
  preferred?: HarnessId,
): Promise<(PrContent & { base: string; head: string }) | null> {
  return generateHarnessPrContent(allowedTextHarness(cwd, preferred), cwd);
}
