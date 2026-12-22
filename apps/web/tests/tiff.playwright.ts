import type { InstanceStateList } from "../src/lib/api/contract";
import { test, expect, type Locator } from "@playwright/test";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { post, savedTiffCanvas } from "./fixtures/tiff";
import { signIn } from "./fixtures/session";

test("real TIFF artifacts on a saved canvas", async ({ page }) => {
  const fixtures = process.env.TIFF_FIXTURE_DIR;
  if (!fixtures || !process.env.E2E_STACK_ORIGIN)
    throw new Error(
      "Set TIFF_FIXTURE_DIR and E2E_STACK_ORIGIN; see docs/how-to-run-e2e.md",
    );
  const evidence = resolve("../../artifacts/e2e-tiff");
  await mkdir(evidence, { recursive: true });
  await signIn(page);
  await page.getByRole("button", { name: "Account menu" }).click();
  const account = page.getByRole("menu", { name: "Account menu" });
  await expect(account).toContainText("dev@grafy.local");
  await account.press("Escape");
  const { url, artifacts } = await savedTiffCanvas(
    page,
    [
      "register-rgb.tif",
      "register-gray16.tif",
      "register-pages.tif",
      "register-alpha.tif",
    ],
    (name) => readFile(resolve(fixtures, name)),
  );
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/image/")) requests.push(request.url());
  });
  await page.goto(url);
  // Selection leaves the thumbnail draggable until the hand tool is pressed.
  const cards = page.locator('[data-artifact-preview="tiff"]');
  await expect(cards).toHaveCount(4);
  await page.getByRole("button", { name: "Fit to screen" }).click();
  const selectScan = async (filename: string) => {
    const card = cards.filter({
      has: page.getByAltText(filename, { exact: true }),
    });
    await card.click();
    await expect(card.locator("[data-tiff-viewport]")).toHaveCount(0);
    await card.getByRole("button", { name: "Pan and zoom" }).click();
    const scan = page.getByRole("region", { name: filename + " scan" });
    await expect(scan.locator("[data-tiff-viewport]")).toBeVisible();
    await expect(
      scan.getByRole("button", { name: "Zoom in", exact: true }),
    ).toBeEnabled();
    await expect(scan.getByText("Loading image…", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      scan.getByText("This file cannot be displayed.", { exact: true }),
    ).toHaveCount(0);
    return scan;
  };
  await selectScan("register-gray16.tif");
  await selectScan("register-alpha.tif");
  const first = await selectScan("register-rgb.tif");
  const tileUrls = () => requests.filter((url) => url.includes("/tiles/"));
  const initial = requests.slice();
  const zoomIn = first.getByRole("button", { name: "Zoom in", exact: true });
  // One step still shows tiles from the fitted view. Three steps reach a
  // level where a drag across the card has to fetch new tiles.
  for (let step = 0; step < 3; step += 1) {
    const before = tileUrls().length;
    await zoomIn.click();
    await expect.poll(() => tileUrls().length).toBeGreaterThan(before);
  }
  await expect
    .poll(async () => {
      const mark = tileUrls().length;
      await new Promise((resolveQuiet) => setTimeout(resolveQuiet, 500));
      return tileUrls().length === mark;
    })
    .toBe(true);
  await page.screenshot({ path: resolve(evidence, "zoom.png") });
  const zoom = requests.slice(initial.length);
  const box = await first.locator("[data-tiff-viewport]").boundingBox();
  if (!box) throw new Error("No image viewport");
  const tilesBeforePan = tileUrls().length;
  const requestsBeforePan = requests.length;
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.7, {
    steps: 24,
  });
  await page.mouse.up();
  await expect.poll(() => tileUrls().length).toBeGreaterThan(tilesBeforePan);
  const pan = requests.slice(requestsBeforePan);
  const pages = await selectScan("register-pages.tif");
  await pages.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.getByText("Page 2 of 3", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      requests.some((url) => url.includes("/tiles/") && url.endsWith("page=1")),
    )
    .toBeTruthy();
  await page.screenshot({ path: resolve(evidence, "canvas.png") });
  const denied = await page.request.get(
    `/api/v1/workspaces/${randomUUID()}/artifacts/${artifacts[0]?.id}/image/info`,
  );
  expect([403, 404]).toContain(denied.status());
  await writeFile(
    resolve(evidence, "requests.json"),
    JSON.stringify(
      {
        url: new URL(url, process.env.E2E_STACK_ORIGIN).href,
        initial,
        zoom,
        pan,
        all: requests,
        wrongWorkspaceStatus: denied.status(),
      },
      null,
      2,
    ),
  );
});

test("Select area saves, runs only the step and returns to a static cropped card", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.request.get("/api/v1/auth/oidc/login", { maxRedirects: 0 });
  const { url, head, projectPath, artifacts } = await savedTiffCanvas(
    page,
    ["register-rgb.tif"],
    (name) => readFile(resolve(process.env.TIFF_FIXTURE_DIR!, name)),
  );
  const viewer = head.document.graphs[0]!.document.presentation!.viewers![0]!;
  const outputId = "artifact-viewer-" + randomUUID();
  const commands = [
    ...["area", "downstream"].map((id, index) => ({
      kind: "add_node",
      node: {
        id,
        kind: "builtin",
        operator_id: "image.select_tiff_window",
        operator_version: 1,
        config: { scope: "Whole TIFF page" },
        position: { x: 650, y: index * 550 },
      },
    })),
    {
      kind: "add_origin",
      origin: {
        id: "scan",
        to_node: "area",
        to_port: "tiff",
        source_card_ids: [viewer.id],
        value: {
          artifact_type: "file.tiff",
          schema_version: 1,
          artifact_id: artifacts[0]!.id,
        },
      },
    },
    {
      kind: "add_edge",
      edge: {
        id: "next",
        from_node: "area",
        from_port: "window",
        to_node: "downstream",
        to_port: "tiff",
      },
    },
    {
      kind: "replace_presentation",
      presentation: {
        viewers: [
          viewer,
          {
            id: outputId,
            position: { x: 1075, y: 0 },
            layout: { width: 400, body_height: 325 },
          },
        ],
        links: [
          {
            id: "artifact-viewer-edge-" + randomUUID(),
            source_node_id: "area",
            source_port_name: "window",
            target_viewer_id: outputId,
          },
        ],
      },
    },
  ];
  await post(page, projectPath + "/commands", {
    command_id: randomUUID(),
    room_epoch: head.room_epoch,
    observed_sequence: head.collaboration_sequence,
    commands: commands.map((command) => ({
      kind: "in_graph",
      graph_id: "main",
      command,
    })),
  });
  const instances = async (): Promise<InstanceStateList> =>
    (
      await page.request.get("/api/v1" + projectPath + "/graphs/main/instances")
    ).json();
  await post(page, projectPath + "/runs", {
    graph_id: "main",
    targets: [{ node_id: "area", call_path: [] }],
  });
  await expect
    .poll(
      async () =>
        (await instances()).instances.find((i) => i.key.node_id === "area")
          ?.state,
    )
    .toBe("fresh");
  await page.goto(url);
  const step = page.locator('[data-card-id="area"]');

  const output = page.locator(`[data-card-id="${outputId}"]`);
  await expect(step.getByRole("button", { name: "Draw area" })).toBeVisible();
  await page.getByRole("button", { name: "Fit to screen" }).click();
  const img = output.locator("[data-artifact-preview] img").first();
  await expect(img).toBeVisible();
  const original = await img.getAttribute("src");
  const gate = Promise.withResolvers<void>();
  await page.route(
    `**/artifacts/${artifacts[0]!.id}/image/info?*`,
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await step.getByRole("button", { name: "Draw area" }).click();
  const slots = page.locator(
    '[data-pane-slot="sub-header"],[data-pane-slot="tool-rail"],[data-pane-slot="viewport-bar"]',
  );
  const boxes = () =>
    slots.evaluateAll((els) =>
      els.map((el) => {
        const { offsetTop, offsetLeft, offsetWidth, offsetHeight } =
          el as HTMLElement;
        return [offsetLeft, offsetTop, offsetWidth, offsetHeight];
      }),
    );
  await expect(slots).toHaveCount(3);
  const initial = await boxes();
  await expect(
    page.getByRole("button", { name: "Use this area", exact: true }),
  ).toBeDisabled();
  gate.resolve();
  const target = page.getByRole("application", {
    name: /area selected|Selected area/,
  });
  await expect(target).toBeVisible();
  expect(await boxes()).toEqual(initial);
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const drag = async (a: number, b: number, c: number, d: number) => {
    await page.mouse.move(x + a, y + b);
    await page.mouse.down();
    await page.mouse.move(x + c, y + d, { steps: 6 });
    await page.mouse.up();
  };
  const values = () =>
    page
      .locator('[data-pane-slot="viewport-bar"] input')
      .evaluateAll((inputs) =>
        inputs.map((input) => Number((input as HTMLInputElement).value)),
      );
  await drag(-180, -90, 180, 90);
  const drawn = await values();
  expect(drawn).toHaveLength(4);
  const scale = Math.min((box.width - 48) / 12032, (box.height - 48) / 8192);
  const check = (actual: number[], expected: number[]) =>
    expected.forEach((v, i) =>
      expect(Math.abs(actual[i]! - v)).toBeLessThanOrEqual(1),
    );
  check(drawn, [
    6016 - 180 / scale,
    4096 - 90 / scale,
    360 / scale,
    180 / scale,
  ]);
  await drag(0, 0, 30, 20);
  const moved = await values();
  check(moved, [
    drawn[0]! + 30 / scale,
    drawn[1]! + 20 / scale,
    drawn[2]!,
    drawn[3]!,
  ]);
  await drag(210, 110, 250, 140);
  const resized = await values();
  check(resized, [
    moved[0]!,
    moved[1]!,
    moved[2]! + 40 / scale,
    moved[3]! + 30 / scale,
  ]);
  const starts: unknown[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname.endsWith("/runs")
    )
      starts.push(request.postDataJSON());
  });
  const finished = page.getByText(/^Run finished/);
  const messages: string[] = [];
  await page.exposeFunction("recordAreaNotice", (text: string) =>
    messages.push(text),
  );
  await page.evaluate(() => {
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          const text = node.textContent ?? "";
          if (text.includes("Run finished"))
            (
              window as Window & { recordAreaNotice?: (text: string) => void }
            ).recordAreaNotice?.(text);
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page
    .getByRole("button", { name: "Use this area", exact: true })
    .click();
  await expect(slots).toHaveCount(0);
  await expect(step).toHaveAttribute("data-selected", "true");
  await expect(output.locator("[data-area-locator]")).toBeVisible();
  await expect(step).toHaveAttribute("data-selected", "true");
  await expect(page.locator("[data-tiff-viewport]")).toHaveCount(0);
  await expect(finished).toHaveCount(0);
  const after = await instances();
  expect(
    after.instances.find((i) => i.key.node_id === "downstream"),
  ).toMatchObject({ state: "stale", last_result_fingerprint: null });
  expect(starts).toEqual([
    expect.objectContaining({
      targets: [expect.objectContaining({ node_id: "area" })],
    }),
  ]);
  await expect(img).not.toHaveAttribute("src", original!);
  await img.evaluate((element) => (element as HTMLImageElement).decode());
  const ratio = await img.evaluate((el) => {
    const image = el as HTMLImageElement;
    return image.naturalWidth / image.naturalHeight;
  });
  expect(Math.abs(ratio / (resized[2]! / resized[3]!) - 1)).toBeLessThan(0.01);
  await output.click();
  await output.locator("[data-card-focus] button").click();
  await expect(
    page
      .locator('[data-pane-slot="header-tools"]')
      .getByRole("button", { name: "Edit area", exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-pane-id]")).toHaveCount(1);
  expect(new URL(page.url()).searchParams.has("review")).toBe(false);
  expect(new URL(page.url()).searchParams.get("pane")).toBe(
    "output:area:window",
  );
  expect(messages).toEqual([]);
});

test("a scan wires through Select area and dragging its picture moves the step", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.request.get("/api/v1/auth/oidc/login", { maxRedirects: 0 });
  const { url, head, projectPath } = await savedTiffCanvas(
    page,
    ["register-gray16.tif"],
    (name) => readFile(resolve(process.env.TIFF_FIXTURE_DIR!, name)),
  );
  const commands = ["area", "next"].map((id, index) => ({
    kind: "in_graph",
    graph_id: "main",
    command: {
      kind: "add_node",
      node: {
        id,
        kind: "builtin",
        operator_id: "image.select_tiff_window",
        operator_version: 1,
        config: {},
        position: { x: 650 + index * 475, y: 0 },
      },
    },
  }));
  await post(page, projectPath + "/commands", {
    command_id: randomUUID(),
    room_epoch: head.room_epoch,
    observed_sequence: head.collaboration_sequence,
    commands,
  });
  await page.goto(url);
  const step = page.locator('[data-card-id="area"]');
  await expect(step.getByText("No scan", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Fit to screen" }).click();
  const center = async (locator: Locator) => {
    await locator.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((anim) => anim.finished));
    });
    const box = (await locator.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const wire = async (source: Locator, target: Locator) => {
    const from = await center(source);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 24, from.y, { steps: 4 });
    const to = await center(target);
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
    await expect(target).toHaveAttribute("data-port-connected", "true");
  };
  await wire(
    page.locator('[data-port-id="artifact-card-output"]'),
    step.locator('[data-port-id="tiff"]'),
  );
  await expect(step.locator("[data-area-step] img")).toBeVisible();
  await wire(
    step.locator('[data-port-id="window"]'),
    page.locator('[data-card-id="next"] [data-port-id="tiff"]'),
  );
  const picture = step.locator("[data-area-step] img");
  const start = await center(picture);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, start.y + 90, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => (await center(picture)).y - start.y)
    .toBeGreaterThan(40);
  await expect(step).toHaveAttribute("data-selected", "true");
  await expect(page.locator("[data-tiff-viewport]")).toHaveCount(0);
});

test("creating an area from a scan hands selection back to the new step", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.request.get("/api/v1/auth/oidc/login", { maxRedirects: 0 });
  const { url } = await savedTiffCanvas(page, ["register-rgb.tif"], (name) =>
    readFile(resolve(process.env.TIFF_FIXTURE_DIR!, name)),
  );
  await page.goto(url);
  const scan = page.locator('[data-artifact-preview="tiff"]');
  await expect(scan).toBeVisible();
  await scan.click();
  await page.keyboard.press("f");
  const select = page.getByRole("button", { name: "Select area", exact: true });
  await expect(select).toBeVisible();
  await select.click();
  const target = page.getByRole("application", { name: /No area selected/ });
  await target.press("ArrowRight");

  await page
    .getByRole("button", { name: "Use this area", exact: true })
    .click();

  const step = page.locator('[data-card-kind="operator"]');
  await expect(step).toHaveAttribute("data-selected", "true");
  await expect(page.locator("[data-area-locator]")).toBeVisible();
  await expect(
    page.locator('[data-card-id][data-selected="true"]'),
  ).toHaveCount(1);
  await expect(step).toHaveAttribute("data-selected", "true");
  const stepBox = (await step.boundingBox())!;
  const outputBox = (await page
    .locator("[data-card-id]")
    .filter({ has: page.locator("[data-area-locator]") })
    .boundingBox())!;
  expect(outputBox.x).toBeGreaterThanOrEqual(stepBox.x + stepBox.width);
});
