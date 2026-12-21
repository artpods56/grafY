"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, Clipboard, Plug } from "lucide-react";

import { StableLabel } from "@/components/ui/pending";
import { Button, IconButton } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { API_BASE } from "@/lib/api/client";
import { t } from "@/lib/i18n";
import { useSettingsRouteActions } from "./settings-overlay/use-settings-route";
import { workspaceSettingsStyles as settings } from "./workspace-settings.styles";

type ClientId = "claude-code" | "codex" | "json";

/** The id is the CLI's name; catalog key segments are lowerCamel. */
const HINT_KEY = {
  "claude-code": "claudeCode",
  codex: "codex",
  json: "json",
} as const;

/** The MCP endpoint behind the gateway: the API is served under `/api`. */
export function mcpEndpoint(origin: string): string {
  return `${origin}${API_BASE}/mcp`;
}

/** What to paste for each client; the token is always read from `GRAFY_PAT`. */
export function mcpClientSnippet(client: ClientId, endpoint: string): string {
  switch (client) {
    case "claude-code":
      return [
        `claude mcp add --transport http grafy ${endpoint} \\`,
        `  --header "Authorization: Bearer $GRAFY_PAT"`,
      ].join("\n");
    case "codex":
      return [
        "[mcp_servers.grafy]",
        `url = "${endpoint}"`,
        'bearer_token_env_var = "GRAFY_PAT"',
      ].join("\n");
    case "json":
      return JSON.stringify(
        {
          mcpServers: {
            grafy: {
              type: "http",
              url: endpoint,
              headers: { Authorization: "Bearer ${GRAFY_PAT}" },
            },
          },
        },
        null,
        2,
      );
  }
}

/**
 * A prompt to paste into an MCP-capable agent so it adds the server itself.
 * The token is never in it: the agent is told to read `GRAFY_PAT` from the
 * environment and to stop and ask when it is missing.
 */
export function mcpConnectPrompt(endpoint: string): string {
  return [
    "Connect yourself to my Grafy workspace as an MCP server.",
    "",
    `Endpoint: ${endpoint} (Streamable HTTP, not stdio)`,
    'Auth: the header "Authorization: Bearer <token>", where <token> is a Grafy personal access token.',
    "",
    "Do this:",
    '1. If you already have an MCP server named "grafy", skip to step 4.',
    "2. The token must come from the environment variable GRAFY_PAT. Never ask me to paste it into this chat, and never write it into a file that could be committed. If GRAFY_PAT is not set, tell me to create a token in Grafy under Settings → Access tokens and export it as GRAFY_PAT, then wait for me.",
    '3. Add an HTTP MCP server named "grafy" to the client you are running in, with the endpoint and header above and the token read from GRAFY_PAT. For example:',
    "",
    "Claude Code:",
    mcpClientSnippet("claude-code", endpoint),
    "",
    "Codex (~/.codex/config.toml):",
    mcpClientSnippet("codex", endpoint),
    "",
    "Any other client (its MCP servers file):",
    mcpClientSnippet("json", endpoint),
    "",
    "4. Reload the MCP connection if your client needs it, then call the get_workspace tool and tell me the workspace name it returns.",
    "",
    "If the endpoint answers 401, the token is missing, expired or revoked. A tool error mentioning 403 means the token lacks that scope.",
  ].join("\n");
}

function useCopy(text: string) {
  const [status, setStatus] = React.useState<"copied" | "failed" | null>(null);
  const attempt = React.useRef(0);
  const copy = async () => {
    const id = ++attempt.current;
    try {
      await navigator.clipboard.writeText(text);
      if (id === attempt.current) setStatus("copied");
    } catch {
      if (id === attempt.current) setStatus("failed");
    }
  };
  return { status, copy };
}

function CopyBlock({ label, text }: { label: string; text: string }) {
  const { status, copy } = useCopy(text);
  return (
    <div {...stylex.props(settings.codeBlock)}>
      <pre {...stylex.props(settings.codeBlockText)} tabIndex={0}>
        <code>{text}</code>
      </pre>
      <IconButton
        label={label}
        variant="soft"
        size="sm"
        xstyle={settings.codeBlockCopy}
        onClick={() => void copy()}
      >
        {status === "copied" ? (
          <Check size={15} aria-hidden="true" />
        ) : (
          <Clipboard size={15} aria-hidden="true" />
        )}
      </IconButton>
      <span role="status" {...stylex.props(settings.muted)}>
        {status === "copied"
          ? t("app.dialog.copied")
          : status === "failed"
            ? t("app.dialog.copyFailed")
            : null}
      </span>
    </div>
  );
}

/** Settings → MCP: how to point an MCP client at this Grafy. */
export function WorkspaceMcp() {
  const settingsRoute = useSettingsRouteActions();
  const [client, setClient] = React.useState<ClientId>("claude-code");
  // The page's own origin is where the API answers; it is not known on the server.
  const [origin, setOrigin] = React.useState("");
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOrigin(window.location.origin);
  }, []);
  const endpoint = mcpEndpoint(origin);
  return (
    <section
      id="mcp"
      {...stylex.props(settings.section)}
      aria-labelledby="workspace-mcp-heading"
    >
      <div {...stylex.props(settings.sectionHeading)}>
        <div>
          <h2
            id="workspace-mcp-heading"
            {...stylex.props(settings.headingTitle)}
          >
            {t("settings.mcp.title")}
          </h2>
          <p {...stylex.props(settings.headingText)}>
            {t("settings.mcp.intro")}
          </p>
        </div>
        <Plug
          size={18}
          aria-hidden="true"
          {...stylex.props(settings.headingIcon)}
        />
      </div>

      <div {...stylex.props(settings.promptCard)}>
        <div>
          <h3 {...stylex.props(settings.stepTitle)}>
            {t("settings.mcp.prompt.title")}
          </h3>
          <p {...stylex.props(settings.muted)}>
            {t("settings.mcp.prompt.text")}
          </p>
        </div>
        <CopyPrompt key={endpoint} endpoint={endpoint} />
      </div>

      <h3 {...stylex.props(settings.stepTitle, settings.stepsLead)}>
        {t("settings.mcp.manual")}
      </h3>
      <ol {...stylex.props(settings.steps)}>
        <li {...stylex.props(settings.step)}>
          <h3 {...stylex.props(settings.stepTitle)}>
            {t("settings.mcp.step.token")}
          </h3>
          <p {...stylex.props(settings.muted)}>
            {t("settings.mcp.token.text")}
          </p>
          <div {...stylex.props(settings.stepAction)}>
            <Button
              variant="secondary"
              size="md"
              onClick={() => settingsRoute.select("tokens")}
            >
              {t("settings.mcp.token.open")}
            </Button>
          </div>
        </li>
        <li {...stylex.props(settings.step)}>
          <h3 {...stylex.props(settings.stepTitle)}>
            {t("settings.mcp.step.endpoint")}
          </h3>
          <CopyBlock
            key={endpoint}
            label={t("settings.mcp.copyEndpoint")}
            text={endpoint}
          />
        </li>
        <li {...stylex.props(settings.step)}>
          <h3 {...stylex.props(settings.stepTitle)}>
            {t("settings.mcp.step.client")}
          </h3>
          <SegmentedControl
            aria-label={t("settings.mcp.clients")}
            value={client}
            onValueChange={setClient}
            size="md"
            options={[
              { value: "claude-code", label: t("settings.mcp.client.claude") },
              { value: "codex", label: t("settings.mcp.client.codex") },
              { value: "json", label: t("settings.mcp.client.json") },
            ]}
          />
          <p {...stylex.props(settings.muted)}>
            {t(`settings.mcp.hint.${HINT_KEY[client]}`)}
          </p>
          <CopyBlock
            key={client + endpoint}
            label={t("settings.mcp.copySnippet")}
            text={mcpClientSnippet(client, endpoint)}
          />
        </li>
      </ol>
      <p {...stylex.props(settings.muted)}>{t("settings.mcp.footer")}</p>
    </section>
  );
}

function CopyPrompt({ endpoint }: { endpoint: string }) {
  const text = mcpConnectPrompt(endpoint);
  const { status, copy } = useCopy(text);
  const promptCopied = status === "copied";
  const label = t("settings.mcp.prompt.copy");
  const success = t("settings.mcp.prompt.copied");
  return (
    <div {...stylex.props(settings.codeBlock)}>
      {" "}
      <Button
        variant="primary"
        size="md"
        xstyle={phoneTouch.on}
        onClick={() => void copy()}
      >
        {promptCopied ? (
          <Check size={15} aria-hidden="true" />
        ) : (
          <Clipboard size={15} aria-hidden="true" />
        )}
        <StableLabel
          label={promptCopied ? success : label}
          alternate={promptCopied ? label : success}
        />
      </Button>
      <span role="status" {...stylex.props(settings.muted)}>
        {promptCopied
          ? t("app.dialog.copied")
          : status === "failed"
            ? t("app.dialog.copyFailed")
            : null}
      </span>
      {status === "failed" ? (
        <pre {...stylex.props(settings.codeBlockText)} tabIndex={0}>
          {text}
        </pre>
      ) : null}
    </div>
  );
}
