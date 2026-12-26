import { expect, test } from "./support/stack";
import { expectRoomCurrent } from "./support/workbench";

test("wire a new Python input, then rename it without losing the connection", async ({
  app,
  browser,
  screen,
  signIn,
  apiAs,
  person,
}) => {
  const slug = await signIn();
  const api = await apiAs(person);
  const workspaces =
    await api.get<readonly { id: string; slug: string }[]>("/v1/workspaces");
  const workspace = workspaces.body.find((item) => item.slug === slug)!;
  const base = `/v1/workspaces/${workspace.id}`;
  const subscription = await api.send("PUT", `${base}/packs/code`, {
    subscribed: true,
  });
  expect(subscription.status).toBe(200);
  const created = await api.send<{ id: string }>("POST", `${base}/projects`, {
    name: "Python wiring",
    document: {
      schema_version: 8,
      nodes: [
        {
          id: "source",
          kind: "builtin",
          operator_id: "text.input",
          operator_version: 1,
          position: { x: 100, y: 100 },
          config: { text: "Hello" },
          input_plugs: [],
          artifact_type_bindings: [],
        },
        {
          id: "python",
          kind: "builtin",
          operator_id: "python.execute",
          operator_version: 1,
          position: { x: 600, y: 100 },
          config: {},
          input_plugs: [],
          artifact_type_bindings: [],
        },
      ],
      edges: [],
      origins: [],
    },
  });
  expect(created.status).toBe(201);
  await app.open(`/workspaces/${slug}/projects/${created.body.id}`);
  await expectRoomCurrent({ screen, browser });
  const editor = screen.getByRole("textbox", { name: "Python code" });
  await expect(editor).toBeVisible();
  await editor.fill("def run() -> str:\n    return 'hello'\n");
  await screen.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(screen.getByText("Valid signature")).toBeVisible();
  await screen.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(screen.getByText("Unapplied changes")).toHaveCount(0);
  await expect(screen.getByText("Valid signature")).toBeVisible();

  const fromSelector =
    'button[data-port-card-id="source"][data-port-id="text"]';
  const toSelector =
    'button[data-port-card-id="python"][data-add-python-input="true"]';
  const center = (selector: string) =>
    browser.evaluate(async (selector: string) => {
      const port = document.querySelector(selector)!;
      await Promise.all(
        port.getAnimations().map((animation) => animation.finished),
      );
      const box = port.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }, selector);
  const from = await center(fromSelector);
  await browser.mouse.move(from.x, from.y);
  await browser.mouse.down();
  await browser.mouse.move(from.x + 50, from.y);
  const to = await center(toSelector);
  await browser.mouse.move(to.x - 20, to.y);
  await browser.mouse.move(to.x, to.y);
  await browser.mouse.up();

  await expect(
    browser.locator('button[data-port-card-id="python"][data-port-id="text"]'),
  ).toHaveAttribute("data-port-connected", "true");
  await screen.getByRole("button", { name: "Expand", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Edit Python code" });
  await expect(dialog).toBeVisible();
  const rename = dialog.getByRole("textbox", {
    name: "New name for input text",
  });
  await expect(rename).toBeVisible();
  await rename.fill("message");
  await dialog.getByRole("button", { name: "Rename input text" }).click();
  await expect(
    browser.locator(
      'button[data-port-card-id="python"][data-port-id="message"]',
    ),
  ).toHaveAttribute("data-port-connected", "true");
  const head = await api.get<{
    document: { edges: { from_port: string; to_port: string }[] };
  }>(`${base}/projects/${created.body.id}/head`);
  expect(
    head.body.document.edges.map(({ from_port, to_port }) => [
      from_port,
      to_port,
    ]),
  ).toEqual([["text", "message"]]);
});
