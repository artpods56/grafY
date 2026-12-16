import { expect, type PersonApi } from "./stack";

/** Use a separate bearer connection so the browser's session cookie never reaches MCP. */
export async function researchClient(
  origin: string | undefined,
  owner: PersonApi,
  workspaceId: string,
  scopes: readonly string[],
) {
  if (!origin) throw new Error("Missing test stack origin");
  const tokens = `/v1/workspaces/${workspaceId}/personal-access-tokens`;
  const issued = await owner.send<{ id: string; token: string }>(
    "POST",
    tokens,
    {
      label: "Research assistant",
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      scopes,
    },
  );
  expect(issued.status).toBe(201);
  let requestId = 0;
  async function invoke(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    content: Array<{
      type: string;
      text?: string;
      data?: string;
      mimeType?: string;
    }>;
    structuredContent: Record<string, unknown>;
  }> {
    const response = await fetch(`${origin}/api/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${issued.body.token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++requestId,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    expect(response.status).toBe(200);
    const reply = await response.json();
    if (!reply.result || reply.result.isError) {
      throw new Error(
        reply.error?.message ?? reply.result?.content?.[0]?.text ?? name,
      );
    }
    return reply.result;
  }
  return {
    async call<T = unknown>(
      name: string,
      args: Record<string, unknown>,
    ): Promise<T> {
      const result = await invoke(name, args);
      const content = result.structuredContent;
      return (content.result ?? content) as T;
    },
    async callImage<T = unknown>(
      name: string,
      args: Record<string, unknown>,
    ): Promise<{ png: Buffer; meta: T }> {
      const result = await invoke(name, args);
      const image = result.content.find((item) => item.type === "image");
      expect(image?.mimeType).toBe("image/png");
      expect(typeof image?.data).toBe("string");
      return {
        png: Buffer.from(image!.data!, "base64"),
        meta: result.structuredContent as T,
      };
    },
    async revoke() {
      const removed = await owner.send("DELETE", `${tokens}/${issued.body.id}`);
      expect(removed.status).toBe(204);
    },
  };
}
