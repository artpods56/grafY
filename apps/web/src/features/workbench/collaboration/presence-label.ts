import { t } from "@/lib/i18n";

import type { PresencePerson } from "./presence-people";

/** The same name inside a sentence or after a verb: "Follow your agent". */
export function presenceInlineLabel(
  person: Pick<PresencePerson, "kind" | "name" | "own">,
): string {
  if (person.kind === "agent" && person.own) {
    return t("project.presence.agent.ownInline");
  }
  return presenceLabel(person);
}

/** What a participant is called, the same in the list and on the canvas. */
export function presenceLabel({
  kind,
  name,
  own,
}: Pick<PresencePerson, "kind" | "name" | "own">): string {
  if (kind === "agent") {
    return own
      ? t("project.presence.agent.own")
      : t("project.presence.agent", { name });
  }
  return own ? t("project.presence.person.own", { name }) : name;
}
