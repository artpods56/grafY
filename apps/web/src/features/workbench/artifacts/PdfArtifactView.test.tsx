// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pdfPageUrl, pdfPath } from "@/lib/api/pdf";
import { ApiError } from "@/lib/api/client";
import { PdfArtifactView } from "./PdfArtifactView";

vi.mock("@/components/ui/button", () => ({
  IconButton: ({
    label,
    children,
    ...props
  }: React.ComponentProps<"button"> & {
    label: string;
    size?: string;
    variant?: string;
    xstyle?: unknown;
  }) => {
    const rest = { ...props };
    delete rest.size;
    delete rest.variant;
    delete rest.xstyle;
    return (
      <button type="button" aria-label={label} {...rest}>
        {children}
      </button>
    );
  },
}));

const request = vi.fn();
vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  request: (...args: unknown[]) => request(...args),
}));

const mountedRoots: Array<{ root: Root; host: HTMLElement }> = [];

function mount(element: React.ReactElement): HTMLElement {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(element);
  });
  mountedRoots.push({ root, host });
  return host;
}

async function flush() {
  await act(async () => {});
}

afterEach(() => {
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop();
    if (!entry) break;
    act(() => {
      entry.root.unmount();
    });
    entry.host.remove();
  }
  request.mockReset();
});

const PATH = pdfPath("ws-1", "art-1");

describe("PdfArtifactView", () => {
  it("shows a loading status until the page count arrives", () => {
    request.mockReturnValue(new Promise(() => {}));
    const host = mount(
      <PdfArtifactView workspaceId="ws-1" artifactId="art-1" />,
    );
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      "Loading document…",
    );
    expect(request).toHaveBeenCalledWith("GET", `${PATH}/info`, {
      signal: expect.anything(),
    });
  });

  it("renders the first page and walks the sequence with the pager", async () => {
    request.mockResolvedValue({ page_count: 3 });
    const host = mount(
      <PdfArtifactView workspaceId="ws-1" artifactId="art-1" />,
    );
    await flush();

    const img = host.querySelector("img");
    expect(img?.getAttribute("src")).toBe(pdfPageUrl(PATH, 0));
    expect(img?.getAttribute("alt")).toBe("Page 1 of 3");
    expect(host.textContent).toContain("Page 1 of 3");

    const previous = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Previous page"]',
    );
    const next = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Next page"]',
    );
    expect(previous?.disabled).toBe(true);
    expect(next?.disabled).toBe(false);

    act(() => {
      next?.click();
    });
    expect(host.querySelector("img")?.getAttribute("src")).toBe(
      pdfPageUrl(PATH, 1),
    );

    act(() => {
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Next page"]')
        ?.click();
    });
    expect(
      host.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')
        ?.disabled,
    ).toBe(true);
    expect(previous?.disabled).toBe(false);
  });

  it("hides the pager for a single-page document", async () => {
    request.mockResolvedValue({ page_count: 1 });
    const host = mount(
      <PdfArtifactView workspaceId="ws-1" artifactId="art-1" />,
    );
    await flush();
    expect(host.querySelector("img")?.getAttribute("src")).toBe(
      pdfPageUrl(PATH, 0),
    );
    expect(host.querySelector('button[aria-label="Next page"]')).toBeNull();
  });

  it("shows a readable failure and retries", async () => {
    request
      .mockRejectedValueOnce(new ApiError(422, "unreadable"))
      .mockResolvedValueOnce({ page_count: 2 });
    const host = mount(
      <PdfArtifactView workspaceId="ws-1" artifactId="art-1" />,
    );
    await flush();
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      "This file cannot be displayed.",
    );

    act(() => {
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Retry document"]')
        ?.click();
    });
    await flush();
    expect(host.querySelector("img")?.getAttribute("src")).toBe(
      pdfPageUrl(PATH, 0),
    );
    expect(host.textContent).toContain("Page 1 of 2");
  });
});
