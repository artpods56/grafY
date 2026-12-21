import { expect, test, uniquePerson } from "./support/stack";

interface WorkspaceSummary {
  readonly id: string;
  readonly slug: string;
  readonly role: string;
  readonly capabilities: readonly string[];
}

interface InvitationForRecipient {
  readonly id: string;
  readonly role: string;
}

/**
 * A Team is a shared Workspace, and membership is the only way into it
 * (CONTEXT.md: no per-Project ACL, no public link). This follows one person
 * through every state: invited, invitation cancelled, invited again, accepted
 * as a viewer, promoted to editor, removed. After each state it checks what the
 * server now lets that person do, because the Members list alone does not prove
 * the grant, the revoke, or the capability behind them.
 *
 * The second person never opens a browser until the end. Their invitation is
 * accepted through their own API session (`apiAs`), which is what the
 * Invitations settings page does for them.
 */
test("invite, accept, promote and remove a member of a Team", async ({
  app,
  browser,
  screen,
  signIn,
  apiAs,
  person,
}) => {
  const guestName = uniquePerson("guest");
  const guestEmail = `${guestName}@grafy.local`;
  // The API session also provisions the account, so "Verified email" finds it.
  const guest = await apiAs(guestName);

  const owner = await signIn();
  const teamName = `Crew ${person.slice(-8)}`;
  await app.open(`/workspaces/${owner}/projects?settings=teams`);
  await screen.getByRole("button", { name: "Create team" }).first().click();
  await screen.getByRole("textbox", { name: "Team name" }).fill(teamName);
  // The toggle and the form's submit button share a name; the form's is last.
  await screen.getByRole("button", { name: "Create team" }).last().click();
  // Creation navigates directly to the new team’s Projects page.
  await expect(
    screen.getByRole("button", { name: `Workspace: ${teamName}` }),
  ).toBeVisible();
  const teamSlug = /\/workspaces\/([^/]+)\/projects/.exec(
    await browser.evaluate(() => window.location.pathname),
  )?.[1];
  if (!teamSlug) throw new Error("The team's Projects page has no slug");

  // The guest's own view of the Team, read from the API at each state.
  const guestTeam = async (): Promise<WorkspaceSummary | undefined> => {
    const listed =
      await guest.get<readonly WorkspaceSummary[]>("/v1/workspaces");
    expect(listed.status).toBe(200);
    return listed.body.find((workspace) => workspace.slug === teamSlug);
  };

  const members = screen.getByRole("region", { name: "Members" });
  const openMembers = async (): Promise<void> => {
    await app.open(`/workspaces/${teamSlug}/projects?settings=members`);
    await expect(members).toBeVisible();
  };
  await openMembers();
  // The creator is the Team's only member and its owner.
  await expect(
    members.getByRole("combobox", { name: `Role for ${person}` }),
  ).toBeVisible();

  const invite = async (): Promise<void> => {
    await members
      .getByRole("textbox", { name: "Verified email" })
      .fill(guestEmail);
    await members.getByRole("button", { name: "Find person" }).click();
    const confirmation = members.getByRole("region", {
      name: "Confirm invitation",
    });
    await expect(confirmation).toContainText(guestEmail);
    await confirmation.getByRole("button", { name: "Send invitation" }).click();
    await expect(
      members.getByText(
        "Invitation sent. Access will begin only after it is accepted.",
      ),
    ).toBeVisible();
  };

  // Invited, not yet a member: the invitation grants nothing.
  await invite();
  await expect(members.getByText("Pending invitations")).toBeVisible();
  const whileInvited = await guestTeam();
  expect(whileInvited).toBeUndefined();
  const pending =
    await guest.get<readonly InvitationForRecipient[]>("/v1/me/invitations");
  expect(pending.body).toHaveLength(1);

  // The way back out: cancelling takes the invitation away.
  await members
    .getByRole("button", {
      name: `Cancel invitation for ${guestName} (${guestEmail})`,
    })
    .click();
  await expect(members.getByText("Invitation cancelled.")).toBeVisible();
  await expect(members.getByText("Pending invitations")).toBeHidden();
  const afterCancel =
    await guest.get<readonly InvitationForRecipient[]>("/v1/me/invitations");
  expect(afterCancel.body).toHaveLength(0);

  // Invite again as a viewer, and the guest accepts.
  await invite();
  const invitations =
    await guest.get<readonly InvitationForRecipient[]>("/v1/me/invitations");
  expect(invitations.body).toHaveLength(1);
  expect(invitations.body[0]?.role).toBe("viewer");
  const accepted = await guest.send(
    "POST",
    `/v1/me/invitations/${invitations.body[0]?.id}/accept`,
  );
  expect(accepted.status).toBeLessThan(300);

  // A viewer reads but writes nothing: no create capability, and the server
  // refuses a write that the UI would hide.
  const asViewer = await guestTeam();
  expect(asViewer?.role).toBe("viewer");
  expect(asViewer?.capabilities).not.toContain("create_project");
  const refused = await guest.send(
    "POST",
    `/v1/workspaces/${asViewer?.id}/project-folders`,
    { name: "Not allowed" },
  );
  expect(refused.status).toBe(403);

  // The Members list is fetched when the dialog opens, so reopen it to see the
  // person who just joined.
  await openMembers();
  await expect(
    members.getByRole("combobox", { name: `Role for ${guestName}` }),
  ).toBeVisible();

  const changeRole = async (role: string): Promise<void> => {
    await members
      .getByRole("combobox", { name: `Role for ${guestName}` })
      .click();
    await screen.getByRole("option", { name: role, exact: true }).click();
    const confirm = screen.getByRole("alertdialog", {
      name: `Change the role for ${guestName}?`,
    });
    await expect(confirm).toContainText(`from viewer to ${role}`);
    await confirm.getByRole("button", { name: "Confirm change" }).click();
    await expect(confirm).toBeHidden();
  };

  // Promote: the same person now holds the capability they lacked.
  await changeRole("editor");
  await expect(
    members.getByRole("combobox", { name: `Role for ${guestName}` }),
  ).toHaveText("editor");
  const asEditor = await guestTeam();
  expect(asEditor?.role).toBe("editor");
  expect(asEditor?.capabilities).toContain("create_project");
  const allowed = await guest.send(
    "POST",
    `/v1/workspaces/${asEditor?.id}/project-folders`,
    { name: "Allowed" },
  );
  expect(allowed.status).toBeLessThan(300);

  // Remove: the grant has a revoke, and the removed person is an outsider.
  const remove = members.getByRole("button", {
    name: `Remove ${guestName} (${guestEmail})`,
  });
  const guestRole = members.getByRole("combobox", {
    name: `Role for ${guestName}`,
  });
  const ownerRole = members.getByRole("combobox", {
    name: `Role for ${person}`,
  });
  const removal = screen.getByRole("alertdialog", {
    name: `Remove ${guestName} from this workspace?`,
  });
  await remove.click();
  await expect(removal).toContainText(guestEmail);
  await expect(
    removal.getByRole("button", { name: "Keep current access" }),
  ).toBeFocused();

  await browser.keyboard.press("Escape");

  await expect(removal).toBeHidden();
  await expect(remove).toBeFocused();

  await remove.click();
  await removal.getByRole("button", { name: "Confirm change" }).click();

  await expect(removal).toBeHidden();
  await expect(ownerRole).toBeFocused();
  await expect(guestRole).toBeHidden();
  await expect(remove).toBeHidden();
  await expect(members.getByText(guestEmail)).toBeHidden();
  // The server is the authority: the removed person is an outsider now.
  const afterRemoval = await guestTeam();
  expect(afterRemoval).toBeUndefined();
  const outsider = await guest.send(
    "POST",
    `/v1/workspaces/${asEditor?.id}/project-folders`,
    { name: "Gone" },
  );
  // A non-member is told nothing exists, not that access is denied.
  expect(outsider.status).toBe(404);

  // Wait for a surviving row so a loading list can't pass the absence check.
  await openMembers();

  await expect(ownerRole).toBeVisible();
  await expect(guestRole).toBeHidden();
  await expect(remove).toBeHidden();
  await expect(members.getByText(guestEmail)).toBeHidden();

  // And in a browser: the removed person's URL for the Team shows nothing.
  await signIn(guestName);
  await app.open(`/workspaces/${teamSlug}/projects`);
  await expect(screen.getByText("Workspace not found.")).toBeVisible();
});
