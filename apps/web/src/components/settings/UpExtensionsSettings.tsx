/**
 * Fork: Settings → UP Extensions, the home for features this fork adds on top of upstream T3 Code,
 * kept off upstream's pages so syncs stay clean. S2 of the MCP gateway move adds the usage limit
 * failover and webhook address sections here.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  DOCS_CLOUD_DISCONNECT_PATCH,
  DOCS_CLOUD_SERVER_NAME,
  docsCloudConfig,
  docsCloudSettingsPatch,
} from "@t3tools/client-runtime/docs-cloud";
import { AuthProvidersManageScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

export function UpExtensionsSettings() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="up-docs" title={gt`UP Docs`}>
          <SettingsRow title={gt`Connect an environment to set up UP Docs.`} />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer>
      <UpDocsSection key={environment.environmentId} environmentId={environment.environmentId} />
    </SettingsPageContainer>
  );
}

/**
 * UP Docs is the settings.json MCP server named `docs-cloud`: connecting saves its MCP endpoint
 * with the token as a sensitive bearer header, so every provider gets its tools and the Docs
 * panel embeds the same origin. Settings → Tools lists it like any other server.
 */
function UpDocsSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const { scope } = useSettingsScope();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const existing = settings?.mcpServers[DOCS_CLOUD_SERVER_NAME];
  const config = docsCloudConfig(settings?.mcpServers);
  // A server is a command T3 runs for every agent, so changing one needs providers authority.
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  const canEdit = canManage && settings !== null && !projectScoped;
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shownUrl = baseUrl ?? config?.baseUrl ?? "";

  const connect = async () => {
    const built = docsCloudSettingsPatch({ baseUrl: shownUrl, token, existing });
    if (!built.ok) {
      setError(
        built.error === "url"
          ? gt`Enter the UP Docs address, such as https://docs.example.com.`
          : gt`Paste an API token from UP Docs Settings.`,
      );
      return;
    }
    setError(null);
    setSaving(true);
    const result = await save({ environmentId, input: { patch: built.patch } });
    setSaving(false);
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    setToken("");
    setBaseUrl(null);
  };

  const disconnect = async () => {
    const confirmed = await requestConfirmDialog(
      gt`Disconnect UP Docs? New threads lose its tools, the Docs panel asks to connect again, and the stored token is deleted. Your docs stay in UP Docs.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setError(null);
    setSaving(true);
    const result = await save({ environmentId, input: { patch: DOCS_CLOUD_DISCONNECT_PATCH } });
    setSaving(false);
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    setToken("");
    setBaseUrl(null);
  };

  const status = config ? (
    <Badge variant={config.enabled ? "success" : "outline"}>
      {config.enabled ? gt`Connected` : gt({ context: "turned off" })`Off`}
    </Badge>
  ) : null;
  const description = !config
    ? gt`Not connected. Connect your UP Docs so agents write docs there and the Docs panel shows them.`
    : config.enabled
      ? gt`Agents in every provider can create and edit docs, and the Docs panel shows them beside the chat.`
      : gt`Turned off in Settings → Tools. Turn it on there to give agents its tools again.`;

  return (
    <SettingsSection id="up-docs" title={gt`UP Docs`}>
      <SettingsRow title={gt`UP Docs`} description={description} status={status} />
      <form
        className="space-y-3 px-4 pb-4 sm:px-5"
        onSubmit={(event) => {
          event.preventDefault();
          void connect();
        }}
      >
        <fieldset disabled={!canEdit || saving} className="space-y-3">
          <Field label={gt`Address`} htmlFor="up-docs-url">
            <Input
              id="up-docs-url"
              autoComplete="off"
              placeholder="https://docs.example.com"
              value={shownUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </Field>
          <Field
            label={gt`API token`}
            hint={
              config?.hasToken
                ? gt`Saved. Paste a new one to replace it.`
                : gt`From UP Docs Settings.`
            }
            htmlFor="up-docs-token"
          >
            <Input
              id="up-docs-token"
              type="password"
              autoComplete="off"
              placeholder={config?.hasToken ? "••••••" : "dct_…"}
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
          </Field>
          {error ? (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {!canManage ? (
            <p className="text-xs text-muted-foreground">
              <T>Connecting UP Docs needs permission to manage providers on this environment.</T>
            </p>
          ) : projectScoped ? (
            <p className="text-xs text-muted-foreground">
              <T>UP Docs applies to the whole environment. Select All projects to change it.</T>
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            {config ? (
              <Button
                type="button"
                size="sm"
                variant="ghost-destructive"
                onClick={() => void disconnect()}
              >
                <T>Disconnect</T>
              </Button>
            ) : null}
            <Button type="submit" size="sm">
              {config ? gt({ context: "verb, saves a form" })`Save` : gt`Connect`}
            </Button>
          </div>
        </fieldset>
      </form>
    </SettingsSection>
  );
}

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly htmlFor: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-baseline justify-between" htmlFor={htmlFor}>
        <span>{label}</span>
        {hint ? (
          <span className="font-normal text-2xs text-muted-foreground/80">{hint}</span>
        ) : null}
      </Label>
      {children}
    </div>
  );
}
