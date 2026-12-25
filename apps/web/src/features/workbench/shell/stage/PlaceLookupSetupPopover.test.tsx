// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pickSelectOption } from "@/components/ui/select.test-helpers";

import {
  DEPLOYMENT_DEFAULT_ACCOUNT,
  type GeoNamesAccounts,
} from "../../authoring/place-lookup-graph";
import {
  defaultTargetMaps,
  initialPlaceLookupSetup,
  NEW_GEONAMES_TOOL,
  NEW_SGKP_TOOL,
  placeLookupSetupBlocker,
  PlaceLookupSetupForm,
  RECORD_LABEL_COLUMN,
  type PlaceLookupSetupDefaults,
  type PlaceLookupSetupFormProps,
} from "./PlaceLookupSetupPopover";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ONE_ACCOUNT: GeoNamesAccounts = {
  credentials: [{ id: "cred-1", label: "Team GeoNames" }],
  hasDeploymentDefault: false,
  initial: "cred-1",
};
const NO_ACCOUNT: GeoNamesAccounts = {
  credentials: [],
  hasDeploymentDefault: false,
  initial: null,
};

const MAPS = [
  { id: "companion", title: "Seats map" },
  { id: "reference", title: "1795 survey" },
];

function defaults(
  overrides: Partial<PlaceLookupSetupDefaults> = {},
): PlaceLookupSetupDefaults {
  return {
    canCreateGeoNames: true,
    tools: [
      {
        key: "graph:atlas",
        title: "Historical place search",
        graphId: "atlas",
        nodeId: null,
      },
      {
        key: "node:graph:lookup",
        title: "Place-name lookup",
        graphId: null,
        nodeId: "lookup",
      },
    ],
    accounts: ONE_ACCOUNT,
    labelColumn: "name",
    lonColumn: "lon",
    latColumn: "lat",
    maps: MAPS,
    primaryMapId: "companion",
    ...overrides,
  };
}

const COLUMNS = [
  { id: "seat", title: "Seat" },
  { id: "name", title: "Name" },
  { id: "parish", title: "Parish" },
  { id: "lon", title: "Longitude" },
  { id: "lat", title: "Latitude" },
];

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) React.act(() => root.unmount());
  document.body.replaceChildren();
});

function mount(props: Partial<PlaceLookupSetupFormProps> = {}) {
  const onEnable = vi.fn();
  const onCancel = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() =>
    root.render(
      <PlaceLookupSetupForm
        defaults={defaults()}
        columns={COLUMNS}
        onEnable={onEnable}
        onCancel={onCancel}
        {...props}
      />,
    ),
  );
  return { container, onEnable, onCancel };
}

function triggerFor(container: ParentNode, label: string): HTMLElement {
  const span = [...container.querySelectorAll("span")].find(
    (element) => element.textContent === label,
  );
  const trigger = span?.id
    ? container.querySelector<HTMLElement>(`[aria-labelledby="${span.id}"]`)
    : null;
  if (!trigger) throw new Error(`no control labelled ${label}`);
  return trigger;
}

/**
 * The options of the list one trigger opens. Closed lists stay in the document,
 * and the output role lists all hold the same columns, so the search is held to
 * the list this trigger controls.
 */
async function openOptions(trigger: HTMLElement): Promise<HTMLElement[]> {
  await React.act(async () => {
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  const list = document.getElementById(
    trigger.getAttribute("aria-controls") ?? "",
  );
  if (!list) throw new Error("the trigger opened no list");
  return [...list.querySelectorAll<HTMLElement>("[role='option']")];
}

async function pickOwnOption(trigger: HTMLElement, label: string) {
  const item = (await openOptions(trigger)).find(
    (option) => option.textContent?.trim() === label,
  );
  if (!item) throw new Error(`no option labelled "${label}"`);
  await React.act(async () => {
    item.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, bubbles: true }),
    );
    item.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 1, bubbles: true }),
    );
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function press(element: Element | null | undefined): void {
  if (!element) throw new Error("nothing to press");
  React.act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function enable(container: ParentNode): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(
    "[data-place-lookup-enable]",
  );
  if (!button) throw new Error("no Enable");
  return button;
}

describe("initialPlaceLookupSetup", () => {
  it("starts a new GeoNames lookup that follows the record near its pin", () => {
    expect(initialPlaceLookupSetup(defaults())).toEqual({
      toolKey: NEW_GEONAMES_TOOL,
      account: "cred-1",
      nameColumn: "name",
      near: "original",
      lonColumn: "lon",
      latColumn: "lat",
      radiusKm: 10,
      sgkpScope: "headwords",
      sgkpMatchMode: "contains",
      sgkpRadiusKm: null,
      mode: "follow",
      targetMapPaneIds: ["companion"],
      outputIdColumn: null,
      outputLabelColumn: null,
      outputLonColumn: null,
      outputLatColumn: null,
    });
  });

  it("starts a new SGKP lookup when GeoNames cannot be added", () => {
    const value = initialPlaceLookupSetup(
      defaults({
        canCreateGeoNames: false,
        canCreateSgkp: true,
        lonColumn: null,
        latColumn: null,
      }),
    );
    expect(value).toMatchObject({
      toolKey: NEW_SGKP_TOOL,
      near: "none",
      sgkpScope: "headwords",
      sgkpMatchMode: "contains",
      sgkpRadiusKm: null,
    });
    expect(
      initialPlaceLookupSetup(defaults({ canCreateSgkp: true })).toolKey,
    ).toBe(NEW_GEONAMES_TOOL);
  });

  it("starts from the first existing tool when GeoNames cannot be added", () => {
    const value = initialPlaceLookupSetup(
      defaults({ canCreateGeoNames: false, lonColumn: null, latColumn: null }),
    );
    expect(value.toolKey).toBe("graph:atlas");
    expect(value.near).toBe("columns");
  });

  it("reads the open pane back when adjusting it", () => {
    expect(
      initialPlaceLookupSetup(
        defaults({
          labelColumn: null,
          current: {
            toolKey: "graph:atlas",
            paused: true,
            nameColumn: "parish",
            lonColumn: "lon",
            latColumn: "lat",
            targetMapPaneIds: ["reference"],
          },
        }),
      ),
    ).toMatchObject({
      toolKey: "graph:atlas",
      mode: "manual",
      nameColumn: "parish",
      near: "columns",
      targetMapPaneIds: ["reference"],
    });
    expect(
      initialPlaceLookupSetup(defaults({ labelColumn: null })).nameColumn,
    ).toBe(RECORD_LABEL_COLUMN);
  });

  it("marks the only map, else the companion map alone", () => {
    expect(defaultTargetMaps([], null)).toEqual([]);
    expect(defaultTargetMaps([MAPS[1]!], "companion")).toEqual(["reference"]);
    expect(defaultTargetMaps(MAPS, "reference")).toEqual(["reference"]);
    expect(defaultTargetMaps(MAPS, null)).toEqual(["companion"]);
  });
});

describe("placeLookupSetupBlocker", () => {
  const value = initialPlaceLookupSetup(defaults());
  it("asks for an account before creating a GeoNames Graph", () => {
    expect(
      placeLookupSetupBlocker({ ...value, account: null }, NO_ACCOUNT),
    ).toBe("Add a GeoNames API key in Settings first.");
    expect(
      placeLookupSetupBlocker(
        { ...value, account: null },
        { ...ONE_ACCOUNT, initial: null },
      ),
    ).toBe("Choose a GeoNames API key.");
    expect(placeLookupSetupBlocker(value, ONE_ACCOUNT)).toBeNull();
  });

  it("never asks SGKP for an API key", () => {
    expect(
      placeLookupSetupBlocker(
        { ...value, toolKey: NEW_SGKP_TOOL, account: null },
        NO_ACCOUNT,
      ),
    ).toBeNull();
  });

  it("asks for both coordinate columns", () => {
    expect(
      placeLookupSetupBlocker(
        { ...value, near: "columns", latColumn: null },
        ONE_ACCOUNT,
      ),
    ).toBe("Choose a longitude and a latitude column.");
  });
});

describe("PlaceLookupSetupForm", () => {
  it("searches an existing tool once, and offers no Search once for a new Graph", async () => {
    const onSearch = vi.fn();
    const searchOnce = vi.fn(() => ({ recordLabel: "Alpha", onSearch }));
    const { container } = mount({ searchOnce });
    // A new GeoNames Graph cannot answer yet: it opens a pane.
    expect(
      container.querySelector("[data-place-lookup-search-once]"),
    ).toBeNull();
    await pickOwnOption(
      triggerFor(container, "Search with"),
      "Place-name lookup",
    );
    const once = container.querySelector("[data-place-lookup-search-once]");
    expect(once?.getAttribute("title")).toBe(
      "Search Place-name lookup for Alpha once, without a pane",
    );
    press(once);
    expect(searchOnce).toHaveBeenCalledWith(
      expect.objectContaining({ toolKey: "node:graph:lookup" }),
    );
    expect(onSearch).toHaveBeenCalledOnce();
  });

  it("leaves its title to the inspector it sits in", () => {
    const popover = mount().container;
    expect(popover.querySelector("h2")?.textContent).toBe("Look up places");
    const inspector = mount({ variant: "inspector" }).container;
    expect(inspector.querySelector("h2")).toBeNull();
    expect(inspector.querySelector("form")?.getAttribute("aria-label")).toBe(
      "Lookup settings",
    );
  });

  it("pre-selects the only GeoNames account and enables at once", () => {
    const { container, onEnable } = mount();
    expect(triggerFor(container, "Search with").textContent).toContain(
      "GeoNames (new tool Graph)",
    );
    expect(triggerFor(container, "API key").textContent).toContain(
      "Team GeoNames",
    );
    expect(triggerFor(container, "Search radius").textContent).toContain(
      "10 km",
    );
    press(enable(container));
    expect(onEnable).toHaveBeenCalledWith(
      expect.objectContaining({
        toolKey: NEW_GEONAMES_TOOL,
        account: "cred-1",
        near: "original",
        mode: "follow",
        targetMapPaneIds: ["companion"],
      }),
    );
  });

  it("offers the deployment's account as the Workspace default", () => {
    const { container } = mount({
      defaults: defaults({
        accounts: {
          credentials: [],
          hasDeploymentDefault: true,
          initial: DEPLOYMENT_DEFAULT_ACCOUNT,
        },
      }),
    });
    expect(triggerFor(container, "API key").textContent).toContain(
      "Workspace default",
    );
    expect(enable(container).disabled).toBe(false);
  });

  it("guides a person with no GeoNames account to Settings", () => {
    const onOpenCredentialSettings = vi.fn();
    const { container, onEnable } = mount({
      defaults: defaults({ accounts: NO_ACCOUNT }),
      onOpenCredentialSettings,
    });
    expect(
      container.querySelector("[data-place-lookup-no-account]"),
    ).not.toBeNull();
    expect(enable(container).disabled).toBe(true);
    press(container.querySelector("[data-place-lookup-settings]"));
    expect(onOpenCredentialSettings).toHaveBeenCalledOnce();
    expect(onEnable).not.toHaveBeenCalled();
  });

  it("hands over the chosen columns, maps and mode", async () => {
    const { container, onEnable } = mount();
    await pickSelectOption(triggerFor(container, "Place name"), "Parish");
    await pickSelectOption(
      triggerFor(container, "Near"),
      "Longitude and latitude columns",
    );
    await pickSelectOption(triggerFor(container, "Search radius"), "25 km");
    press(
      [...container.querySelectorAll("[role='radio']")].find(
        (radio) => radio.textContent === "On request",
      ),
    );
    const survey = [...container.querySelectorAll("[role='checkbox']")].find(
      (box) =>
        document.getElementById(box.getAttribute("aria-labelledby") ?? "")
          ?.textContent === "1795 survey",
    );
    press(survey);
    press(enable(container));
    expect(onEnable).toHaveBeenCalledWith({
      toolKey: NEW_GEONAMES_TOOL,
      account: "cred-1",
      nameColumn: "parish",
      near: "columns",
      lonColumn: "lon",
      latColumn: "lat",
      radiusKm: 25,
      sgkpScope: "headwords",
      sgkpMatchMode: "contains",
      sgkpRadiusKm: null,
      mode: "manual",
      targetMapPaneIds: ["companion", "reference"],
      outputIdColumn: null,
      outputLabelColumn: null,
      outputLonColumn: null,
      outputLatColumn: null,
    });
  });

  const PANE = {
    toolKey: "node:graph:lookup",
    paused: false,
    nameColumn: null,
    lonColumn: null,
    latColumn: null,
    targetMapPaneIds: null,
  };

  it.each([
    { setup: "a new lookup", current: null },
    { setup: "an open lookup pane", current: PANE },
  ])(
    "offers a name-only search for records with coordinates to $setup",
    async ({ current }) => {
      const { container } = mount({ defaults: defaults({ current }) });

      const options = await openOptions(triggerFor(container, "Near"));

      expect(options.map((option) => option.textContent)).toEqual([
        "Original coordinates",
        "None (name only)",
        "Longitude and latitude columns",
      ]);
    },
  );

  it("shows None for a pane that searches by name alone", () => {
    const { container, onEnable } = mount({
      defaults: defaults({
        current: { ...PANE, ignoreCoordinates: true },
      }),
    });

    press(enable(container));

    expect(triggerFor(container, "Near").textContent).toContain(
      "None (name only)",
    );
    expect(onEnable).toHaveBeenCalledWith(
      expect.objectContaining({ near: "none" }),
    );
  });

  it("builds a name-only GeoNames lookup without a radius", async () => {
    const { container, onEnable } = mount({
      defaults: defaults({ lonColumn: null, latColumn: null }),
    });
    await pickSelectOption(triggerFor(container, "Near"), "None (name only)");
    expect(container.textContent).not.toContain("Search radius");
    press(enable(container));
    expect(onEnable).toHaveBeenCalledWith(
      expect.objectContaining({ near: "none" }),
    );
  });

  it("offers Open in Canvas for an existing sibling Graph only", async () => {
    const onOpenInCanvas = vi.fn();
    const { container } = mount({ onOpenInCanvas });
    expect(
      container.querySelector("[data-place-lookup-open-canvas]"),
    ).toBeNull();
    await pickSelectOption(
      triggerFor(container, "Search with"),
      "Historical place search (Graph)",
    );
    expect(container.textContent).not.toContain("API key");
    press(container.querySelector("[data-place-lookup-open-canvas]"));
    expect(onOpenInCanvas).toHaveBeenCalledWith("atlas");
    await pickSelectOption(
      triggerFor(container, "Search with"),
      "Place-name lookup",
    );
    expect(
      container.querySelector("[data-place-lookup-open-canvas]"),
    ).toBeNull();
  });

  it("hides the map choice when no map is open", () => {
    const { container } = mount({ defaults: defaults({ maps: [] }) });
    expect(container.querySelector("[data-place-lookup-maps]")).toBeNull();
  });

  it("shows a failure and holds the form while busy", () => {
    const { container } = mount({ busy: true, error: "The room is offline." });
    expect(
      container.querySelector("[data-place-lookup-error]")?.textContent,
    ).toBe("The room is offline.");
    expect(enable(container).disabled).toBe(true);
    expect(enable(container).textContent).toBe("Enabling…");
  });

  it("offers SGKP with no API key and hands over its scope, match and radius", async () => {
    const { container, onEnable } = mount({
      defaults: defaults({ canCreateSgkp: true, accounts: NO_ACCOUNT }),
    });
    await pickSelectOption(
      triggerFor(container, "Search with"),
      "SGKP (new tool Graph)",
    );
    expect(container.textContent).not.toContain("API key");
    expect(
      container.querySelector("[data-place-lookup-no-account]"),
    ).toBeNull();
    expect(enable(container).disabled).toBe(false);
    expect(triggerFor(container, "Scope").textContent).toContain("Headwords");
    expect(triggerFor(container, "Match").textContent).toContain("Contains");
    expect(triggerFor(container, "Search radius").textContent).toContain(
      "Any distance",
    );
    expect(container.textContent).toContain(
      "SGKP is searched for each record you move to, until you pause.",
    );
    expect(container.textContent).not.toContain("GeoNames is searched");
    await pickSelectOption(triggerFor(container, "Scope"), "Powiat name");
    await pickSelectOption(triggerFor(container, "Match"), "Pattern");
    await pickSelectOption(triggerFor(container, "Search radius"), "100 km");
    press(enable(container));
    expect(onEnable).toHaveBeenCalledWith(
      expect.objectContaining({
        toolKey: NEW_SGKP_TOOL,
        near: "original",
        sgkpScope: "powiat_name",
        sgkpMatchMode: "regex",
        sgkpRadiusKm: 100,
      }),
    );
  });

  it("lists every SGKP scope, match and radius", async () => {
    const { container } = mount({
      defaults: defaults({ canCreateGeoNames: false, canCreateSgkp: true }),
    });
    const optionsOf = async (label: string) =>
      (await openOptions(triggerFor(container, label))).map(
        (option) => option.textContent,
      );
    expect(await optionsOf("Scope")).toEqual([
      "Headwords",
      "Everywhere",
      "Powiat name",
      "Powiat ID",
    ]);
    expect(await optionsOf("Match")).toEqual([
      "Contains",
      "Exact",
      "Starts with",
      "Pattern",
    ]);
    expect(await optionsOf("Search radius")).toEqual([
      "Any distance",
      "5 km",
      "10 km",
      "25 km",
      "50 km",
      "100 km",
    ]);
  });

  it("builds a name-only SGKP lookup without a radius", async () => {
    const { container, onEnable } = mount({
      defaults: defaults({
        canCreateGeoNames: false,
        canCreateSgkp: true,
        lonColumn: null,
        latColumn: null,
      }),
    });
    await pickSelectOption(triggerFor(container, "Near"), "None (name only)");
    expect(container.textContent).not.toContain("Search radius");
    press(enable(container));
    expect(onEnable).toHaveBeenCalledWith(
      expect.objectContaining({ toolKey: NEW_SGKP_TOOL, near: "none" }),
    );
  });

  it("keeps the keyless SGKP choice when there is nothing else", () => {
    const { container } = mount({
      defaults: defaults({
        canCreateGeoNames: false,
        canCreateSgkp: true,
        tools: [],
        accounts: NO_ACCOUNT,
      }),
    });
    expect(triggerFor(container, "Search with").textContent).toContain(
      "SGKP (new tool Graph)",
    );
    expect(enable(container).disabled).toBe(false);
  });

  describe("Output columns", () => {
    const OUTPUT = [
      { id: "id", title: "ID" },
      { id: "label", title: "Place" },
      { id: "nazwa", title: "Nazwa" },
      { id: "lon", title: "Longitude" },
      { id: "lat", title: "Latitude" },
      { id: "lon_wig", title: "WIG longitude" },
      { id: "lat_wig", title: "WIG latitude" },
    ];
    const current = {
      toolKey: "graph:atlas",
      paused: false,
      nameColumn: "name",
      lonColumn: null,
      latColumn: null,
      targetMapPaneIds: ["companion"],
    };
    const adjusting = (overrides: Partial<typeof current> & object = {}) =>
      defaults({
        current: { ...current, ...overrides },
        outputColumns: OUTPUT,
        detectedOutputColumns: {
          idColumn: "id",
          labelColumn: "label",
          lonColumn: "lon",
          latColumn: "lat",
        },
      });

    it("stays out of a new lookup that has no answer yet", () => {
      const { container } = mount();
      expect(
        container.querySelector("[data-place-lookup-output-toggle]"),
      ).toBeNull();
    });

    it("starts collapsed while every role is detected", () => {
      const { container } = mount({ defaults: adjusting() });
      const toggle = container.querySelector(
        "[data-place-lookup-output-toggle]",
      );
      expect(toggle?.textContent).toBe("Output columns");
      expect(toggle?.getAttribute("aria-expanded")).toBe("false");
      expect(container.querySelector("[data-place-lookup-output]")).toBeNull();
      press(toggle);
      expect(
        container.querySelector("[data-place-lookup-output]"),
      ).not.toBeNull();
      expect(triggerFor(container, "Label").textContent).toContain(
        "Auto (label)",
      );
    });

    it("opens by itself when the pane already names a column", () => {
      const { container } = mount({
        defaults: adjusting({ outputLabelColumn: "nazwa" } as object),
      });
      expect(
        container
          .querySelector("[data-place-lookup-output-toggle]")
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
      expect(triggerFor(container, "Label").textContent).toContain("nazwa");
    });

    it("hands over the columns chosen for label and point", async () => {
      const { container, onEnable } = mount({ defaults: adjusting() });
      press(container.querySelector("[data-place-lookup-output-toggle]"));
      await pickOwnOption(triggerFor(container, "Label"), "Nazwa (nazwa)");
      await pickOwnOption(
        triggerFor(container, "Longitude"),
        "WIG longitude (lon_wig)",
      );
      await pickOwnOption(
        triggerFor(container, "Latitude"),
        "WIG latitude (lat_wig)",
      );
      press(enable(container));
      expect(onEnable).toHaveBeenCalledWith(
        expect.objectContaining({
          toolKey: "graph:atlas",
          outputIdColumn: null,
          outputLabelColumn: "nazwa",
          outputLonColumn: "lon_wig",
          outputLatColumn: "lat_wig",
        }),
      );
    });

    it("goes back to detection for Auto, and for another tool", async () => {
      const first = mount({
        defaults: adjusting({ outputLabelColumn: "nazwa" } as object),
      });
      await pickOwnOption(triggerFor(first.container, "Label"), "Auto (label)");
      press(enable(first.container));
      expect(first.onEnable).toHaveBeenCalledWith(
        expect.objectContaining({ outputLabelColumn: null }),
      );

      const second = mount({
        defaults: adjusting({ outputLonColumn: "lon_wig" } as object),
      });
      await pickSelectOption(
        triggerFor(second.container, "Search with"),
        "Place-name lookup",
      );
      expect(
        second.container.querySelector("[data-place-lookup-output-toggle]"),
      ).toBeNull();
      press(enable(second.container));
      expect(second.onEnable).toHaveBeenCalledWith(
        expect.objectContaining({
          toolKey: "node:graph:lookup",
          outputLonColumn: null,
        }),
      );
    });
  });

  it("keeps to the Review chrome: no amber, no middle dots, no banned words", () => {
    const { container } = mount();
    const copy = container.textContent ?? "";
    expect(copy).not.toContain("·");
    expect(copy).not.toMatch(/\bresults?\b/i);
    expect(copy).not.toMatch(/\bsources?\b/i);
    const sourceText = readFileSync(
      path.resolve(__dirname, "PlaceLookupSetupPopover.tsx"),
      "utf8",
    );
    expect(sourceText).not.toContain("colorWarning");
    expect(sourceText).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
