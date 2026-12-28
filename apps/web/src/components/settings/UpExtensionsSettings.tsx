import { useAtomValue } from "@effect/atom-react";
import {
  DOCS_CLOUD_DISCONNECT_PATCH,
  DOCS_CLOUD_SERVER_NAME,
  docsCloudConfig,
  docsCloudSettingsPatch,
} from "@t3tools/client-runtime/docs-cloud";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  normalizeUpCommsUrl,
  normalizeWebhookPublicBaseUrl,
  WEBHOOK_PUBLIC_BASE_URL_INVALID,
} from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { formatEnvironmentQueryError } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { providerClients } from "./providerDriverMeta";
import { useSearchableSetting } from "./settingsSearch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { UsageLimitFailoverSettings } from "./UsageLimitFailoverSettings";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function UpExtensionsSettings() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment === null ? (
        <SettingsSection id="up-docs" title={gt`UP Docs`}>
          <SettingsRow title={gt`Connect an environment to set up UP Docs.`} />
        </SettingsSection>
      ) : (
        <>
          <UpDocsSection
            key={environment.environmentId}
            environmentId={environment.environmentId}
          />
          <UpCommsSection />
          <UsageLimitFailoverSection
            key={`failover:${environment.environmentId}`}
            environmentId={environment.environmentId}
          />
        </>
      )}
      <WebhookPublicBaseUrlSection />
    </SettingsPageContainer>
  );
}

function UsageLimitFailoverSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const { scope } = useSettingsScope();
  // Failover is environment-wide; like the webhook address, it is not shown for a project.
  if (settings === null || scope.kind === "project" || scope.kind === "checkout") return null;
  // Disabled instances the user never configured are left out: failover skips them anyway.
  const instances = serverProviders
    .filter(
      (provider) =>
        provider.enabled || settings.providerInstances[provider.instanceId] !== undefined,
    )
    .map((provider) => ({
      instanceId: provider.instanceId,
      label:
        provider.displayName ??
        providerClients.get(provider.driver)?.label ??
        String(provider.instanceId),
    }));
  return (
    <UsageLimitFailoverSettings
      environmentId={environmentId}
      enabled={settings.usageLimitFailoverEnabled}
      order={settings.usageLimitFailoverOrder}
      instances={instances}
      readOnly={!canWriteSettings}
    />
  );
}

function WebhookPublicBaseUrlSection() {
  const gt = useGT();
  return (
    <OriginSettingSection
      title={gt`Webhooks`}
      searchId="webhook-public-url"
      settingKey="webhookPublicBaseUrl"
      normalize={normalizeWebhookPublicBaseUrl}
      description={gt`HTTPS address that forwards /api/hooks to this environment, such as a Tailscale Funnel or reverse proxy. Webhook URLs are shown on it unless T3 Connect gives one. Leave empty for the local address.`}
      inputLabel={gt`Public webhook address`}
      resetLabel={gt`Reset public webhook address`}
      placeholder="https://example.com:8443"
      invalidTitle={gt`Public webhook address not saved`}
      invalidDescription={WEBHOOK_PUBLIC_BASE_URL_INVALID}
    />
  );
}

/** Where the Comms tab finds UP Comms. No token: the app signs in by itself inside its frame. */
function UpCommsSection() {
  const gt = useGT();
  return (
    <OriginSettingSection
      title={gt`UP Comms`}
      searchId="up-comms"
      settingKey="upCommsUrl"
      normalize={normalizeUpCommsUrl}
      description={gt`Address of your UP Comms. The Comms tab then shows it beside the chat, with its own sign-in. Leave empty for the built-in Comms panel.`}
      inputLabel={gt`UP Comms address`}
      resetLabel={gt`Clear UP Comms address`}
      placeholder="https://comms.example.com"
      invalidTitle={gt`UP Comms address not saved`}
      invalidDescription={gt`Enter an HTTPS address without a path, such as https://comms.example.com. HTTP works only for localhost.`}
    />
  );
}

/** An environment setting that holds one web origin, or nothing. Saved when the field loses focus. */
function OriginSettingSection(props: {
  readonly title: string;
  readonly searchId: "webhook-public-url" | "up-comms";
  /** Also the capability of a server that stores it; hidden while a selected one does not. */
  readonly settingKey: "webhookPublicBaseUrl" | "upCommsUrl";
  readonly normalize: (value: string) => string | null;
  readonly description: string;
  readonly inputLabel: string;
  readonly resetLabel: string;
  readonly placeholder: string;
  readonly invalidTitle: string;
  readonly invalidDescription: string;
}) {
  const { settingKey } = props;
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const saved = useScopedSettings()[settingKey];
  const updateSettings = useUpdateScopedSettings();
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      (environment) => environment.serverConfig?.environment.capabilities[settingKey] !== true,
    )
  )
    return null;
  const scopeKey = targets.map((target) => target.environmentId).join(",");

  return (
    <SettingsSection title={props.title}>
      <SettingsRow
        {...searchableSetting(props.searchId)}
        description={props.description}
        serverScoped
        settingKeys={[settingKey]}
        resetAction={
          saved !== "" ? (
            <SettingResetButton
              ariaLabel={props.resetLabel}
              onClick={() => updateSettings({ [settingKey]: "" })}
            />
          ) : null
        }
        control={
          <Input
            key={`${scopeKey}:${saved}`}
            aria-label={props.inputLabel}
            type="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={props.placeholder}
            defaultValue={saved}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            onBlur={(event) => {
              const value = event.target.value.trim();
              if (value === saved) return;
              const origin = value === "" ? "" : props.normalize(value);
              if (origin === null) {
                event.target.value = saved;
                toastManager.add(
                  stackedThreadToast({
                    type: "error",
                    title: props.invalidTitle,
                    description: props.invalidDescription,
                  }),
                );
                return;
              }
              event.target.value = origin;
              updateSettings({ [settingKey]: origin });
            }}
          />
        }
      />
    </SettingsSection>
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
