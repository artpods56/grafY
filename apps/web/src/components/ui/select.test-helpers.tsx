import { act } from "react";

/**
 * Open the kit `Select` a trigger belongs to and choose the option whose text
 * reads `label`, the way a person does. Feature suites use this instead of the
 * old native `select` value-write + change dispatch.
 */
export async function pickSelectOption(
  trigger: Element,
  label: string,
): Promise<void> {
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  const item = Array.from(
    document.body.querySelectorAll<HTMLElement>('[role="option"]'),
  ).find((option) => option.textContent?.trim() === label);
  if (!item) {
    throw new Error(`no select option labelled "${label}"`);
  }
  await act(async () => {
    // Base UI commits the pick on a full press-release, not a bare click.
    item.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, bubbles: true }),
    );
    item.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 1, bubbles: true }),
    );
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** The closed trigger that carries `aria-label`, for finding one select among many. */
export function selectTriggerByLabel(
  root: ParentNode,
  label: string,
): HTMLElement {
  const trigger = root.querySelector<HTMLElement>(
    `button[aria-label="${label}"]`,
  );
  if (!trigger) {
    throw new Error(`no select trigger labelled "${label}"`);
  }
  return trigger;
}
