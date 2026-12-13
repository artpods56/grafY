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
      mode: "follow",
      targetMapPaneIds: ["companion"],
    });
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
      mode: "manual",
      targetMapPaneIds: ["companion", "reference"],
    });
  });

  it("builds a name-only GeoNames lookup without a radius", async () => {
    const { container, onEnable } = mount();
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
