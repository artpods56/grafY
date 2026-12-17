import * as React from "react";

/**
 * Tells when the person has left `area`: after the click that landed elsewhere,
 * or after the key that moved the focus out. Blur is too early. It comes as the
 * mouse goes down, the lines below move, and the click misses its button.
 */
export function useLeaving(
  area: React.RefObject<HTMLElement | null>,
  watching: boolean,
  onLeave: () => void,
) {
  const leave = React.useEffectEvent(onLeave);
  React.useEffect(() => {
    if (!watching) return;
    const check = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && area.current?.contains(target)) return;
      leave();
    };
    document.addEventListener("click", check, true);
    document.addEventListener("keyup", check, true);
    return () => {
      document.removeEventListener("click", check, true);
      document.removeEventListener("keyup", check, true);
    };
  }, [area, watching]);
}
