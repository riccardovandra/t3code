import {
  suggestMcpServerName,
  type AgentMcpServer,
  type AgentMcpServerSource,
  type EnvironmentId,
  type McpGatewayServer,
  type McpServerConfig,
  type McpServerTransport,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderSkill,
  type SkillFolderInfo,
} from "@t3tools/contracts";
import { resolveProviderSkillSourceKind } from "@t3tools/client-runtime/providerSkills";
import { fileDisplayName } from "@t3tools/shared/path";

/** `skill` opens that skill's page. `tab=mcp` is an old link to the MCP servers tab. */
export function validateToolsSearch(raw: Record<string, unknown>): {
  tab?: "mcp";
  skill?: string;
} {
  if (raw.tab === "mcp") return { tab: "mcp" };
  return typeof raw.skill === "string" && raw.skill.length > 0 ? { skill: raw.skill } : {};
}

/** Where a skill lives, the groups the Skills tab shows in order. */
export type SkillGroupKind = "project" | "personal" | "plugin" | "system";

export const SKILL_GROUP_LABELS: Readonly<Record<SkillGroupKind, string>> = {
  project: "This project",
  personal: "Global",
  plugin: "Plugins",
  system: "Built in",
};

/** What each section means, beside its name. */
export const SKILL_GROUP_HINTS: Readonly<Record<SkillGroupKind, string>> = {
  project: "Lives in this repo",
  personal: "In all your projects",
  plugin: "From the agents' plugins",
  system: "Ships with the agent",
};

export interface SkillProviderRef {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
}

/**
 * One row of the Skills tab: every provider instance that loads a skill of
 * this name, merged. Skills are switched by name, so two folders holding a
 * skill of the same name are one row; their paths are listed as copies.
 */
export interface SkillRow {
  readonly name: string;
  readonly description: string | undefined;
  readonly group: SkillGroupKind;
  readonly paths: ReadonlyArray<string>;
  readonly providers: ReadonlyArray<SkillProviderRef>;
  /** Off in the provider's own settings (e.g. Claude's `skillOverrides`). */
  readonly disabledByProvider: boolean;
}

function skillGroup(skill: ServerProviderSkill): SkillGroupKind {
  switch (resolveProviderSkillSourceKind(skill)) {
    case "project":
    case "repo":
      return "project";
    case "personal":
      return "personal";
    case "app":
      return "plugin";
    case "system":
    case "other":
      // Some providers report plugin skills with no scope; their folder is the
      // only sign. A repository folder named `plugins` already has a scope.
      return skill.scope?.trim().toLowerCase() === "plugin" ||
        skill.path.replaceAll("\\", "/").includes("/plugins/")
        ? "plugin"
        : "system";
  }
}

const GROUP_ORDER: ReadonlyArray<SkillGroupKind> = ["project", "personal", "plugin", "system"];

const isFilePath = (path: string) => path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);

/**
 * The skills every enabled provider instance on one environment discovers,
 * for the checkout at `cwd` when one is given. A provider's own list is read
 * in the folder it was launched from, so its project skills belong to no
 * project picked here: they show only from a scan of `cwd`.
 * A skill reached from a project folder by any provider counts as a project
 * skill, so the group follows the most specific location.
 */
export function collectSkillRows(
  providers: ReadonlyArray<ServerProvider>,
  cwd: string | null,
): ReadonlyArray<SkillRow> {
  const rows = new Map<
    string,
    {
      name: string;
      description: string | undefined;
      group: SkillGroupKind;
      paths: Set<string>;
      providers: Map<ProviderInstanceId, SkillProviderRef>;
      disabledByProvider: boolean;
    }
  >();
  for (const provider of providers) {
    if (!provider.enabled) continue;
    const snapshot =
      cwd === null
        ? undefined
        : provider.workspaceSnapshots?.find((candidate) => candidate.cwd === cwd);
    for (const skill of snapshot?.skills ?? provider.skills) {
      const key = skill.name.trim().toLowerCase();
      if (key.length === 0) continue;
      const group = skillGroup(skill);
      if (group === "project" && snapshot === undefined) continue;
      const ref: SkillProviderRef = {
        instanceId: provider.instanceId,
        driver: provider.driver,
        displayName: provider.displayName ?? provider.instanceId,
      };
      // Pi reports a synthetic `pi:skill:<name>` id instead of a file.
      const path = isFilePath(skill.path) ? skill.path : null;
      const existing = rows.get(key);
      if (existing === undefined) {
        rows.set(key, {
          name: skill.name.trim(),
          description: skill.description ?? skill.shortDescription,
          group,
          paths: new Set(path === null ? [] : [path]),
          providers: new Map([[provider.instanceId, ref]]),
          disabledByProvider: !skill.enabled,
        });
        continue;
      }
      if (GROUP_ORDER.indexOf(group) < GROUP_ORDER.indexOf(existing.group)) existing.group = group;
      existing.description ??= skill.description ?? skill.shortDescription;
      if (path !== null) existing.paths.add(path);
      existing.providers.set(provider.instanceId, ref);
      // Off only when every provider that has it turned it off itself.
      existing.disabledByProvider &&= !skill.enabled;
    }
  }
  return [...rows.values()]
    .map((row) => ({
      name: row.name,
      description: row.description,
      group: row.group,
      paths: [...row.paths].toSorted(),
      providers: [...row.providers.values()].toSorted((left, right) =>
        left.displayName.localeCompare(right.displayName),
      ),
      disabledByProvider: row.disabledByProvider,
    }))
    .toSorted(
      (left, right) =>
        GROUP_ORDER.indexOf(left.group) - GROUP_ORDER.indexOf(right.group) ||
        left.name.localeCompare(right.name),
    );
}

/** One environment's skill rows, from that environment's providers and checkout. */
export interface EnvironmentSkillRows {
  readonly environmentId: EnvironmentId;
  readonly rows: ReadonlyArray<SkillRow>;
}

/** A skill row across environments: shown from one of them, present on some. */
export interface FleetSkillRow {
  readonly row: SkillRow;
  /** The environment whose copy the row, its details and its page show. */
  readonly environmentId: EnvironmentId;
  /** Every listed environment that has a skill by this name, in list order. */
  readonly on: ReadonlyArray<EnvironmentId>;
}

/**
 * Merge each environment's rows by skill name. A row shows the copy on the
 * first environment listed that has it, so the primary environment goes
 * first; `on` says where else the name is. Plugin and built-in skills belong
 * to their agents, so only the first environment's are kept.
 */
export function mergeEnvironmentSkillRows(
  environments: ReadonlyArray<EnvironmentSkillRows>,
): ReadonlyArray<FleetSkillRow> {
  const byName = new Map<
    string,
    { row: SkillRow; environmentId: EnvironmentId; on: EnvironmentId[] }
  >();
  for (const [index, { environmentId, rows }] of environments.entries()) {
    for (const row of rows) {
      const own = row.group === "project" || row.group === "personal";
      if (!own && index > 0) continue;
      const key = row.name.toLowerCase();
      const existing = byName.get(key);
      if (existing === undefined) {
        byName.set(key, { row, environmentId, on: [environmentId] });
      } else if (!existing.on.includes(environmentId)) {
        existing.on.push(environmentId);
      }
    }
  }
  const order = environments.map((environment) => environment.environmentId);
  return [...byName.values()]
    .map(({ row, environmentId, on }) => ({
      row,
      environmentId,
      on: on.toSorted((left, right) => order.indexOf(left) - order.indexOf(right)),
    }))
    .toSorted(
      (left, right) =>
        GROUP_ORDER.indexOf(left.row.group) - GROUP_ORDER.indexOf(right.row.group) ||
        left.row.name.localeCompare(right.row.name),
    );
}

export function groupSkillRows(
  rows: ReadonlyArray<SkillRow>,
): ReadonlyArray<{ readonly group: SkillGroupKind; readonly rows: ReadonlyArray<SkillRow> }> {
  return GROUP_ORDER.flatMap((group) => {
    const groupRows = rows.filter((row) => row.group === group);
    return groupRows.length === 0 ? [] : [{ group, rows: groupRows }];
  });
}

export function filterSkillRows(rows: ReadonlyArray<SkillRow>, query: string) {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return rows;
  return rows.filter(
    (row) =>
      row.name.toLowerCase().includes(needle) ||
      (row.description?.toLowerCase().includes(needle) ?? false),
  );
}

/** What the server knows about a row's folders: see `skills.inspect`. */
export interface SkillRowDetails {
  /** The copy shown first: the installed one, else the first found; null when none was inspected. */
  readonly folder: SkillFolderInfo | null;
  /** Each distinct folder holding a skill of this name, the shown one first. */
  readonly copies: ReadonlyArray<SkillFolderInfo>;
  /** Some copy holds a script an agent could run. */
  readonly scripts: boolean;
  /** Two copies of the name have different SKILL.md text. */
  readonly conflict: boolean;
  /** Set when the `skills` CLI installed the row's skill, so it can be updated. */
  readonly installed: NonNullable<SkillFolderInfo["installed"]> | null;
  /**
   * The level to remove the skill from: where the CLI installed it, else
   * where a copy sits in the agents' own skill folders. Null for a plugin's
   * or an agent's built-in skill.
   */
  readonly removable: NonNullable<SkillFolderInfo["location"]> | null;
}

const NO_DETAILS: SkillRowDetails = {
  folder: null,
  copies: [],
  scripts: false,
  conflict: false,
  installed: null,
  removable: null,
};

export function skillRowDetails(
  row: SkillRow,
  folders: ReadonlyMap<string, SkillFolderInfo>,
): SkillRowDetails {
  const infos = row.paths.flatMap((path) => {
    const info = folders.get(path);
    return info === undefined ? [] : [info];
  });
  if (infos.length === 0) return NO_DETAILS;
  // Two agents reaching one folder through a link report two paths for one copy.
  const byFolder = new Map(infos.map((info) => [info.folder, info]));
  const copies = [...byFolder.values()].toSorted(
    (left, right) => Number(right.installed !== undefined) - Number(left.installed !== undefined),
  );
  const installed = copies.find((info) => info.installed !== undefined)?.installed ?? null;
  return {
    folder: copies[0] ?? null,
    copies,
    scripts: copies.some((info) => info.scripts),
    conflict: new Set(copies.map((info) => info.hash)).size > 1,
    installed,
    removable: installed?.target ?? copies.find((info) => info.location)?.location ?? null,
  };
}

/**
 * A group's rows split by the source the `skills` CLI installed them from,
 * so a pack of skills reads as one block with one switch. Rows with no
 * recorded source come first, under no heading.
 */
export function splitRowsBySource<Row>(
  rows: ReadonlyArray<Row>,
  sourceOf: (row: Row) => string | null,
): ReadonlyArray<{ readonly source: string | null; readonly rows: ReadonlyArray<Row> }> {
  const bySource = new Map<string | null, Row[]>();
  for (const row of rows) {
    const source = sourceOf(row);
    const list = bySource.get(source) ?? [];
    list.push(row);
    bySource.set(source, list);
  }
  return [...bySource.entries()]
    .toSorted(([left], [right]) =>
      left === null ? -1 : right === null ? 1 : left.localeCompare(right),
    )
    .map(([source, sourceRows]) => ({ source, rows: sourceRows }));
}

/** An enabled agent on the page, as its icon and name show it. */
export interface SkillAgent {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
}

export function skillAgents(providers: ReadonlyArray<ServerProvider>): ReadonlyArray<SkillAgent> {
  return providers
    .filter((provider) => provider.enabled)
    .map((provider) => ({
      instanceId: provider.instanceId,
      driverKind: provider.driver,
      displayName: provider.displayName ?? provider.instanceId,
      ...(provider.accentColor === undefined ? {} : { accentColor: provider.accentColor }),
    }));
}

/** Which enabled agents load a skill, and which don't. */
export interface SkillAvailability {
  /** Every enabled agent loads it, so the row shows one mark instead of every icon. */
  readonly everyone: boolean;
  readonly agents: ReadonlyArray<SkillAgent>;
  readonly missing: ReadonlyArray<SkillAgent>;
}

export function skillAvailability(
  row: SkillRow,
  agents: ReadonlyArray<SkillAgent>,
): SkillAvailability {
  const loads = new Set(row.providers.map((provider) => provider.instanceId));
  const present = agents.filter((agent) => loads.has(agent.instanceId));
  const missing = agents.filter((agent) => !loads.has(agent.instanceId));
  return { everyone: agents.length > 0 && missing.length === 0, agents: present, missing };
}

const joinNames = (names: ReadonlyArray<string>) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export function availabilityNote(value: SkillAvailability): string {
  return value.everyone
    ? "Available to all your agents"
    : value.agents.length === 0
      ? "No enabled agent loads this skill"
      : `Not available to ${joinNames(value.missing.map((agent) => agent.displayName))}`;
}

/**
 * What to do about a skill that needs a look, or null. Only a name used by
 * different skills does: its one switch can't tell them apart, and removing
 * or renaming a copy fixes it. Which agents load a skill is shown, not flagged.
 */
export function skillConflict(row: SkillRow, details: SkillRowDetails): string | null {
  return details.conflict
    ? `Different skills are named “${row.name}”, and its switch turns them all on or off. Remove or rename the copy you don't want.`
    : null;
}

/** Rows with no recorded source show first; a pack collapses past this many rows. */
export const SOURCE_GROUP_PREVIEW = 3;

/** The tree's usual order (folders first, then names), with the root SKILL.md on top. */
export function compareSkillFiles(
  left: {
    readonly path: string;
    readonly isDirectory: boolean;
    readonly segments: readonly string[];
  },
  right: {
    readonly path: string;
    readonly isDirectory: boolean;
    readonly segments: readonly string[];
  },
): number {
  const pinned = Number(right.path === "SKILL.md") - Number(left.path === "SKILL.md");
  if (pinned !== 0) return pinned;
  const shared = Math.min(left.segments.length, right.segments.length);
  for (let depth = 0; depth < shared; depth += 1) {
    const a = left.segments[depth] ?? "";
    const b = right.segments[depth] ?? "";
    if (a === b) continue;
    const aFolder = depth < left.segments.length - 1 || left.isDirectory;
    const bFolder = depth < right.segments.length - 1 || right.isDirectory;
    if (aFolder !== bFolder) return aFolder ? -1 : 1;
    return (
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }) || (a < b ? -1 : 1)
    );
  }
  return left.segments.length - right.segments.length;
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

/** SKILL.md without its header, for the rendered view. */
export function skillBody(contents: string): string {
  const match = FRONTMATTER.exec(contents);
  return (match === null ? contents : contents.slice(match[0].length)).replace(
    /^(?:[ \t]*\r?\n)*/,
    "",
  );
}

const MCP_SERVER_GROUPS = ["signed-in", "needs-sign-in", "other"] as const;
export type McpServerGroup = (typeof MCP_SERVER_GROUPS)[number];

export type McpServerNoteKind =
  | "signed-in-turned-off"
  | "signed-in-local"
  | "signed-in-insecure"
  | "unreachable"
  | "headers"
  | "no-sign-in"
  | "local"
  | "insecure"
  | "turned-off";

export type McpServerNoteTone = "ready" | "muted" | "warning" | "error";

export interface McpServerNote {
  readonly kind: McpServerNoteKind;
  readonly tone: McpServerNoteTone;
}

export interface GroupedMcpServers {
  readonly group: McpServerGroup;
  readonly servers: ReadonlyArray<McpGatewayServer>;
}

/** Own entries only: a name such as `constructor` would otherwise read `Object.prototype`. */
export function configOf(
  configs: Readonly<Record<string, McpServerConfig>>,
  name: string,
): McpServerConfig | undefined {
  return Object.hasOwn(configs, name) ? configs[name] : undefined;
}

/**
 * The Labs gateway being off is stated once for the section, so rows still group by whether T3
 * holds a sign-in or can sign in once the gateway is on.
 */
export function classifyMcpServerGroup(server: McpGatewayServer): McpServerGroup {
  if (server.signIn === "signed-in") return "signed-in";
  const unavailable = server.unavailable === "labs-off" ? undefined : server.unavailable;
  return server.signIn === "signed-out" && unavailable === undefined ? "needs-sign-in" : "other";
}

/**
 * Short row status when the group heading alone doesn't explain the server's state.
 * Active signed-in and needs-sign-in rows return null so the address can use the full width.
 */
export function mcpServerNote(
  server: McpGatewayServer,
  config: McpServerConfig | undefined,
): McpServerNote | null {
  if (server.signIn === "signed-in") {
    switch (server.unavailable) {
      case "turned-off":
        return { kind: "signed-in-turned-off", tone: "warning" };
      case "runs-locally":
        return { kind: "signed-in-local", tone: "warning" };
      case "insecure-address":
        return { kind: "signed-in-insecure", tone: "warning" };
      case "labs-off":
      default:
        return null;
    }
  }

  if (classifyMcpServerGroup(server) === "needs-sign-in") return null;

  switch (server.unavailable) {
    case "turned-off":
      return { kind: "turned-off", tone: "muted" };
    case "runs-locally":
      return { kind: "local", tone: "ready" };
    case "insecure-address":
      return { kind: "insecure", tone: "warning" };
    case "labs-off":
    default:
      if (server.signIn === "unreachable") {
        return { kind: "unreachable", tone: "error" };
      }
      if (server.signIn === "no-sign-in") {
        return config?.transport.type === "http" && config.transport.headers.length > 0
          ? { kind: "headers", tone: "ready" }
          : { kind: "no-sign-in", tone: "ready" };
      }
      return null;
  }
}

function serverSortRank(server: McpGatewayServer): number {
  if (server.signIn === "signed-in") {
    return server.unavailable === undefined || server.unavailable === "labs-off" ? 0 : 1;
  }
  switch (server.unavailable) {
    case "turned-off":
      return 3;
    case "insecure-address":
      return 2;
    case "runs-locally":
      return 1;
    case "labs-off":
    default:
      return server.signIn === "unreachable" ? 0 : 1;
  }
}

export function groupMcpServers(servers: ReadonlyArray<McpGatewayServer>): {
  readonly groups: ReadonlyArray<GroupedMcpServers>;
  readonly showGroupHeaders: boolean;
} {
  const buckets = new Map<McpServerGroup, Array<McpGatewayServer>>();
  for (const server of servers) {
    const group = classifyMcpServerGroup(server);
    const list = buckets.get(group);
    if (list) list.push(server);
    else buckets.set(group, [server]);
  }

  const groups: Array<GroupedMcpServers> = [];
  for (const group of MCP_SERVER_GROUPS) {
    const list = buckets.get(group);
    if (!list || list.length === 0) continue;
    groups.push({
      group,
      servers: list.toSorted(
        (left, right) =>
          serverSortRank(left) - serverSortRank(right) || left.name.localeCompare(right.name),
      ),
    });
  }

  const showGroupHeaders =
    groups.length > 1 || (groups.length === 1 && groups[0]!.group !== "other");
  return { groups, showGroupHeaders };
}

/** Which OAuth-backed servers are affected while the Labs MCP gateway switch is off. */
export function gatewayOffImpact(
  enabled: boolean,
  servers: ReadonlyArray<McpGatewayServer>,
): "sign-in-and-use" | "sign-in" | "use" | null {
  if (enabled) return null;
  let hasSignedIn = false;
  let hasSignedOut = false;
  for (const server of servers) {
    if (server.unavailable !== "labs-off") continue;
    if (server.signIn === "signed-in") hasSignedIn = true;
    else if (server.signIn === "signed-out") hasSignedOut = true;
  }
  if (hasSignedIn && hasSignedOut) return "sign-in-and-use";
  if (hasSignedOut) return "sign-in";
  if (hasSignedIn) return "use";
  return null;
}

const variablesOf = (transport: McpServerTransport) =>
  transport.type === "stdio" ? transport.env : transport.headers;

// Arguments compare one by one: `["a b"]` and `["a", "b"]` show the same command line.
function sameAddress(found: McpServerTransport, saved: McpServerTransport): boolean {
  if (found.type === "http" || saved.type === "http") {
    return found.type === "http" && saved.type === "http" && found.url === saved.url;
  }
  return (
    found.command === saved.command &&
    found.args.length === saved.args.length &&
    found.args.every((arg, index) => arg === saved.args[index])
  );
}

// Variables or headers match by name, and `${NAME}` references by value too; a written value
// is re-entered on import, so it can't be compared.
function sameVariables(found: McpServerTransport, saved: McpServerTransport): boolean {
  const ours = variablesOf(saved);
  const theirs = variablesOf(found);
  return (
    ours.length === theirs.length &&
    theirs.every((variable) =>
      ours.some(
        (own) => own.name === variable.name && (variable.sensitive || own.value === variable.value),
      ),
    )
  );
}

/**
 * Added when T3 has the server at the same address and variables under the agent's name, or the
 * `-<n>` name an import picks when that one is taken; a different server sharing the name is still
 * offered.
 */
export function isAgentMcpServerInT3(
  server: AgentMcpServer,
  configs: Readonly<Record<string, McpServerConfig>>,
): boolean {
  const transport = server.transport;
  if (transport === undefined) return false;
  const base = suggestMcpServerName(server.name, new Set());
  return Object.entries(configs).some(
    ([name, config]) =>
      (name === base ||
        (name.startsWith(`${base}-`) && /^\d+$/.test(name.slice(base.length + 1)))) &&
      sameAddress(transport, config.transport) &&
      sameVariables(transport, config.transport),
  );
}

export function sortAgentMcpServers(
  servers: ReadonlyArray<AgentMcpServer>,
  configs: Readonly<Record<string, McpServerConfig>>,
): ReadonlyArray<AgentMcpServer> {
  const rank = (server: AgentMcpServer) => {
    if (server.transport === undefined) return 2;
    return isAgentMcpServerInT3(server, configs) ? 1 : 0;
  };
  return servers.toSorted(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name),
  );
}

/** Short label for the From column, using project folder names instead of full paths. */
export function formatAgentSourcesCompact(sources: ReadonlyArray<AgentMcpServerSource>): string {
  const labels: Array<string> = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const label =
      source.project === undefined
        ? source.agent
        : `${source.agent} · ${fileDisplayName(source.project)}`;
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels.join(", ");
}

/** Full origin details for hover/focus tooltips, including full project folders and config files. */
export function formatAgentSourcesDetail(sources: ReadonlyArray<AgentMcpServerSource>): string {
  const lines: Array<string> = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const line =
      source.project === undefined
        ? `${source.agent} (${source.file})`
        : `${source.agent} · ${source.project} (${source.file})`;
    if (!seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  }
  return lines.join("\n");
}
