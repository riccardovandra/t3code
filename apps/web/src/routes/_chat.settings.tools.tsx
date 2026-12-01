import { Navigate, createFileRoute, useLocation } from "@tanstack/react-router";

import { ToolsSettings } from "../components/settings/ToolsSettings";
import { validateToolsSearch } from "../components/settings/toolsSettings.logic";

function SettingsToolsRoute() {
  const { tab, skill } = Route.useSearch();
  const navigate = Route.useNavigate();
  // A settings search result links by hash, so it opens the tab it points at.
  const hash = useLocation({ select: (location) => location.hash });
  // Fork: MCP servers live in Settings → MCP Servers; old Tools links lead there.
  if (tab === "mcp" || hash === "tools-mcp-servers") {
    return <Navigate to="/settings/mcp-servers" replace />;
  }
  return (
    <ToolsSettings
      {...(skill === undefined ? {} : { skill })}
      // Like a tab, a skill's page replaces the entry: Escape from the list
      // then still leaves Settings rather than reopening the page.
      onOpenSkill={(name) =>
        void navigate({
          search: name === null ? {} : { skill: name },
          replace: true,
          resetScroll: false,
        })
      }
    />
  );
}

export const Route = createFileRoute("/_chat/settings/tools")({
  validateSearch: validateToolsSearch,
  component: SettingsToolsRoute,
});
