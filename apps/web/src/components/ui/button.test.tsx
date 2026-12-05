// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Menu } from "@base-ui/react/menu";
import * as stylex from "@stylexjs/stylex";

import {
  Button,
  type ButtonSize,
  type ButtonVariant,
  ButtonLink,
  IconButton,
  type IconButtonSize,
  type IconButtonVariant,
} from "./button";
import { TOOLTIP_DELAY_MS } from "./tooltip";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mountedRoots = new Set<ReturnType<typeof createRoot>>();

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
  vi.useRealTimers();
});

async function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);

  await act(async () => root.render(element));
  return container;
}

function onlyButton(container: HTMLElement) {
  const buttons = container.querySelectorAll("button");
  expect(buttons).toHaveLength(1);
  const button = buttons.item(0);
  if (!button) throw new Error("expected exactly one button");
  return button;
}

const buttonVariants: ButtonVariant[] = [
  "primary",
  "secondary",
  "soft",
  "ghost",
  "danger",
  "plain",
  "dashed",
];
const buttonSizes: ButtonSize[] = ["xs", "sm", "md", "lg", "text"];
const iconButtonVariants: IconButtonVariant[] = [
  "ghost",
  "soft",
  "primary",
  "danger",
  "accent",
];
const iconButtonSizes: IconButtonSize[] = ["2xs", "xs", "sm", "md", "lg"];
const iconButtonShapes = ["square", "round"] as const;

describe("Button", () => {
  it("defaults to a secondary md button of type button", async () => {
    const container = await mount(<Button>Save</Button>);
    const button = onlyButton(container);

    expect(button.className).toBe("base secondary md");
    expect(button.textContent).toBe("Save");
    expect(button.getAttribute("type")).toBe("button");
  });

  it.each(
    buttonVariants.flatMap((variant) =>
      buttonSizes.map((size) => [variant, size] as const),
    ),
  )("renders the %s variant at size %s", async (variant, size) => {
    const container = await mount(
      <Button variant={variant} size={size}>
        Save
      </Button>,
    );

    expect(onlyButton(container).className).toBe(`base ${variant} ${size}`);
  });

  it("keeps a submit type", async () => {
    const container = await mount(<Button type="submit">Send</Button>);

    expect(onlyButton(container).getAttribute("type")).toBe("submit");
  });

  it("appends plain class names after the StyleX ones", async () => {
    const container = await mount(<Button className="nodrag nopan">x</Button>);

    expect(onlyButton(container).className).toBe(
      "base secondary md nodrag nopan",
    );
  });

  it("applies xstyle last", async () => {
    const xstyle = {
      __styleName: "override",
    } as unknown as stylex.StyleXStyles;
    const container = await mount(<Button xstyle={xstyle}>x</Button>);

    expect(onlyButton(container).className).toBe("base secondary md override");
  });

  it("draws a colour chip before the label when the action carries a colour", async () => {
    const container = await mount(
      <Button swatch="#c2554a">Annotation colour</Button>,
    );
    const button = onlyButton(container);
    const chip = button.firstElementChild;
    expect(chip?.tagName).toBe("SPAN");
    expect(chip?.getAttribute("aria-hidden")).toBe("true");
    expect((chip as HTMLElement).style.backgroundColor).toBe(
      "rgb(194, 85, 74)",
    );
    expect(button.textContent).toBe("Annotation colour");
  });

  it("adds no chip when the action carries no colour", async () => {
    const container = await mount(<Button>Save</Button>);
    expect(onlyButton(container).querySelector("span")).toBeNull();
  });

  it("fills the row when the action appends to a list", async () => {
    const container = await mount(
      <Button variant="dashed" block>
        Add field
      </Button>,
    );

    expect(onlyButton(container).className).toBe("base dashed md block");
  });

  it("is disabled and calls onClick only when enabled", async () => {
    const onClick = vi.fn();

    const enabled = await mount(<Button onClick={onClick}>Save</Button>);
    const enabledButton = onlyButton(enabled);
    await act(async () => enabledButton.click());
    expect(onClick).toHaveBeenCalledTimes(1);

    const disabled = await mount(
      <Button onClick={onClick} disabled>
        Save
      </Button>,
    );
    const disabledButton = onlyButton(disabled);
    expect(disabledButton.disabled).toBe(true);
    await act(async () => disabledButton.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });
  it("draws a toggle without the call site writing aria-pressed", async () => {
    const on = await mount(<Button pressed>Extra fields</Button>);
    expect(onlyButton(on).getAttribute("aria-pressed")).toBe("true");
    expect(onlyButton(on).className.endsWith(" pressed")).toBe(true);

    const off = await mount(<Button pressed={false}>Extra fields</Button>);
    expect(onlyButton(off).getAttribute("aria-pressed")).toBe("false");
    expect(onlyButton(off).className.includes("pressed")).toBe(false);

    const plain = await mount(<Button>Extra fields</Button>);
    expect(onlyButton(plain).hasAttribute("aria-pressed")).toBe(false);
  });

  it("paints the pressed look on every text variant, and only while pressed", async () => {
    for (const variant of buttonVariants) {
      const on = await mount(
        <Button variant={variant} pressed>
          Extra fields
        </Button>,
      );
      expect(onlyButton(on).className.split(" ")).toContain("pressed");

      const off = await mount(
        <Button variant={variant} pressed={false}>
          Extra fields
        </Button>,
      );
      expect(onlyButton(off).className.split(" ")).not.toContain("pressed");
    }
  });

  it("keeps xstyle above the pressed look", async () => {
    const container = await mount(
      <Button
        pressed
        xstyle={{ __styleName: "override" } as unknown as stylex.StyleXStyles}
      >
        Extra fields
      </Button>,
    );

    expect(onlyButton(container).className).toBe(
      "base secondary md pressed override",
    );
  });
});

describe("ButtonLink", () => {
  it("is a link styled as a button", async () => {
    const container = await mount(
      <ButtonLink href="/workspaces" variant="secondary" size="lg">
        Teams &amp; access
      </ButtonLink>,
    );

    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    const link = links.item(0);
    if (!link) throw new Error("expected exactly one link");

    expect(link.getAttribute("href")).toBe("/workspaces");
    expect(link.className).toBe("base secondary lg");
    expect(link.textContent).toBe("Teams & access");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });
});

describe("IconButton", () => {
  it("labels itself", async () => {
    const container = await mount(
      <IconButton label="Configure">
        <svg />
      </IconButton>,
    );
    const button = onlyButton(container);

    expect(button.getAttribute("aria-label")).toBe("Configure");
    expect(button.getAttribute("title")).toBe("Configure");
    expect(button.className).toBe("base ghost sm square");
    expect(button.hasAttribute("aria-pressed")).toBe(false);
  });

  it("lets title differ from the label", async () => {
    const container = await mount(
      <IconButton label="Configure" title="Open settings">
        <svg />
      </IconButton>,
    );
    const button = onlyButton(container);

    expect(button.getAttribute("aria-label")).toBe("Configure");
    expect(button.getAttribute("title")).toBe("Open settings");
  });

  it.each(
    iconButtonVariants.flatMap((variant) =>
      iconButtonSizes.flatMap((size) =>
        iconButtonShapes.map((shape) => [variant, size, shape] as const),
      ),
    ),
  )(
    "renders the %s variant at size %s with the %s shape",
    async (variant, size, shape) => {
      const container = await mount(
        <IconButton
          label="Configure"
          variant={variant}
          size={size}
          shape={shape}
        >
          <svg />
        </IconButton>,
      );

      expect(onlyButton(container).className).toBe(
        `base ${variant} ${size} ${shape}`,
      );
    },
  );

  it("shows the pressed state", async () => {
    const on = await mount(
      <IconButton label="Fullscreen" pressed>
        <svg />
      </IconButton>,
    );
    const onButton = onlyButton(on);
    expect(onButton.getAttribute("aria-pressed")).toBe("true");
    expect(onButton.className.endsWith(" pressed")).toBe(true);

    const off = await mount(
      <IconButton label="Fullscreen" pressed={false}>
        <svg />
      </IconButton>,
    );
    const offButton = onlyButton(off);
    expect(offButton.getAttribute("aria-pressed")).toBe("false");
    expect(offButton.className.includes("pressed")).toBe(false);
  });

  it("omits the tooltip when title is given as null", async () => {
    // `title` is a native HTML attribute too, so the prop type has to drop the
    // inherited `string` before it can accept `null`.
    const container = await mount(
      <IconButton label="Toggle rail" title={null}>
        <svg />
      </IconButton>,
    );
    const button = onlyButton(container);

    expect(button.hasAttribute("title")).toBe(false);
    expect(button.getAttribute("aria-label")).toBe("Toggle rail");
  });

  it("paints the pressed look on every icon variant but the tinted one", async () => {
    for (const variant of iconButtonVariants) {
      const container = await mount(
        <IconButton label="Fullscreen" variant={variant} pressed>
          <svg />
        </IconButton>,
      );
      const classes = onlyButton(container).className.split(" ");

      if (variant === "accent") {
        expect(classes).toContain("accentPressed");
        expect(classes).not.toContain("pressed");
      } else {
        expect(classes).toContain("pressed");
        expect(classes).not.toContain("accentPressed");
      }

      const off = await mount(
        <IconButton label="Fullscreen" variant={variant} pressed={false}>
          <svg />
        </IconButton>,
      );
      const offClasses = onlyButton(off).className.split(" ");
      expect(offClasses).not.toContain("pressed");
      expect(offClasses).not.toContain("accentPressed");
    }
  });

  it("works as a Base UI trigger's render target", async () => {
    const container = await mount(
      <Menu.Root>
        <Menu.Trigger render={<IconButton label="Actions" />}>
          <svg data-icon="more" />
        </Menu.Trigger>
      </Menu.Root>,
    );
    const button = onlyButton(container);

    expect(button.getAttribute("aria-label")).toBe("Actions");
    expect(button.querySelector('svg[data-icon="more"]')).not.toBeNull();
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.className).toBe("base ghost sm square");
  });
});

describe("IconButton tooltips", () => {
  /** Rests a mouse on `target` for `ms`. */
  async function hover(target: Element, ms: number) {
    await act(async () => {
      target.dispatchEvent(
        new PointerEvent("pointerenter", { pointerType: "mouse" }),
      );
      target.dispatchEvent(new MouseEvent("mouseenter"));
      target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
  }

  const tooltipPopup = () => document.body.querySelector(".popup");

  it("keeps the native title and the markup it always had by default", () => {
    // Pinned as a string: every card button in the canvas draws this, and a
    // kit tooltip there would be a card-face change.
    const markup =
      '<button type="button" tabindex="0" aria-label="Run step" title="Run step" aria-pressed="false" class="base ghost sm square"><svg></svg></button>';
    expect(
      renderToStaticMarkup(
        <IconButton label="Run step" pressed={false}>
          <svg />
        </IconButton>,
      ),
    ).toBe(markup);
    expect(
      renderToStaticMarkup(
        <IconButton label="Run step" pressed={false} tooltip="native">
          <svg />
        </IconButton>,
      ),
    ).toBe(markup);
  });

  it("never opens a kit tooltip in native mode", async () => {
    vi.useFakeTimers();
    const container = await mount(
      <IconButton label="Run step" shortcut="R">
        <svg />
      </IconButton>,
    );

    await hover(onlyButton(container), TOOLTIP_DELAY_MS * 2);
    expect(tooltipPopup()).toBeNull();
  });

  it("draws the kit tooltip instead of a title when asked", async () => {
    vi.useFakeTimers();
    const container = await mount(
      <IconButton label="Zoom in" tooltip="kit" shortcut="⌘+">
        <svg />
      </IconButton>,
    );
    const button = onlyButton(container);

    expect(button.hasAttribute("title")).toBe(false);
    expect(button.getAttribute("aria-label")).toBe("Zoom in");
    expect(button.className).toBe("base ghost sm square");

    await hover(button, TOOLTIP_DELAY_MS - 50);
    expect(tooltipPopup()).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(tooltipPopup()?.textContent).toBe("Zoom in⌘+");
    expect(tooltipPopup()?.querySelector("kbd")?.textContent).toBe("⌘+");
  });

  it("shows title in the kit tooltip when it differs from the label", async () => {
    vi.useFakeTimers();
    const container = await mount(
      <IconButton label="Hide panel" title="Hide the Files panel" tooltip="kit">
        <svg />
      </IconButton>,
    );

    await hover(onlyButton(container), TOOLTIP_DELAY_MS + 10);
    expect(tooltipPopup()?.textContent).toBe("Hide the Files panel");
  });

  it("draws no tooltip at all for a null title in kit mode", async () => {
    vi.useFakeTimers();
    const container = await mount(
      <IconButton label="Toggle rail" title={null} tooltip="kit">
        <svg />
      </IconButton>,
    );
    const button = onlyButton(container);

    expect(button.hasAttribute("title")).toBe(false);
    await hover(button, TOOLTIP_DELAY_MS * 2);
    expect(tooltipPopup()).toBeNull();
  });

  it("still works as a Base UI trigger's render target in kit mode", async () => {
    const container = await mount(
      <Menu.Root>
        <Menu.Trigger render={<IconButton label="More" tooltip="kit" />}>
          <svg data-icon="more" />
        </Menu.Trigger>
      </Menu.Root>,
    );
    const button = onlyButton(container);

    expect(button.getAttribute("aria-label")).toBe("More");
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.querySelector('svg[data-icon="more"]')).not.toBeNull();
    expect(button.hasAttribute("title")).toBe(false);
  });
});
