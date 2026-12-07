# Skills and MCP servers

**Settings → Tools** controls the skills agents load on an environment. Pick a project in the
settings crumb to change them for that project only. Changes apply when an agent session next
starts; use **Restart agent session** in the command palette to pick them up in an open thread.

## Skills

The **Skills** tab lists every skill the environment's agents find, grouped by where it lives: the
selected project, your personal folders (such as `~/.agents/skills` and `~/.claude/skills`), and
plugins. A skill is listed once even when several folders or agents have it.

Turning a skill off removes it from the composer's skill menu and hides it from Claude, Codex and
OpenCode 1.x sessions. Cursor, Grok, Antigravity, Pi and OpenCode 2 have no way to hide one skill,
so they may still use it on their own. A skill switched off in the agent's own settings shows as
off and can't be turned on here.

With a project selected, a switch overrides the environment for that project only: you can turn a
skill off for one project, or back on where the environment has it off.

A **Conflict** mark means two different skills share a name. The switch turns both of them on or
off, so remove or rename the copy you don't want; the warning button beside the search lists every
conflict. Opening a skill shows the files in its folder; a skill marked **Includes
scripts** has files an agent could run.

### Adding skills

**Add skills** installs skills from a GitHub `owner/repo`, a git URL, or a folder on the
environment, the same way `npx skills add` does. T3 Code lists the skills in the source first, so
you can pick some and check which include scripts. Install only sources you trust.

With a project selected, skills go into the project's `.agents/skills` folder and its
`skills-lock.json`, which you can commit for your team. Otherwise they go into `~/.agents/skills`
for every project. Agents that only read their own folder, such as Claude, get a link to the skill.

Skills installed for every project also reach Claude provider instances that use their own Claude
folder (a custom home path or `CLAUDE_CONFIG_DIR`, such as `~/.claude-bark`): T3 Code links them
into that folder's `skills`, and lists the skills there with your personal ones.

With **All environments** selected, the list shows the skills on every connected environment. Each
row shows the machines that have the skill, or one mark when they all do, and a skill's page can
**Copy to** the environments missing it. A copy reinstalls from the skill's source when it has one
the other machine can reach, so it can be updated there too, and otherwise copies the files.

Skills installed this way, here or with `npx skills` in a terminal, are grouped by where they came
from, with one switch for the group. Their page has **Update**, which installs the latest version
from the same source, and **Remove**. Other skills in your own skill folders, such as
`~/.claude/skills` or a project's `.agents/skills`, can be removed from a skill's page too; skills
from plugins and the ones agents ship with can only be switched off. Installing runs the open-source
[`skills`](https://github.com/vercel-labs/skills) installer built into T3 Code, with its telemetry
off. Installing, updating and removing skills needs permission to manage providers.

### Library

The **Library** section below the skill list shows the skills in your saved sources, which ones are
already installed on the environment and where, and an **Install** menu for the environment or any
of its projects. **Sources** adds, edits or removes saved sources; each is a name and anything Add
skills accepts, including a GitHub tree URL for one folder of a repository (for example
`https://github.com/owner/repo/tree/main/skills`). Saved sources also appear as quick picks in Add
skills. A source is read when you open it and kept for a few minutes; the refresh button fetches it
again. Private repositories work when the environment's git can already reach them.

### Trash

**Remove** moves a skill to its environment's trash instead of deleting it: its folder, every
agent's link to it, and the installer's record of where it came from. Right after removing, use
**Restore** beside the message, or find the skill later under **Trash** at the bottom of the Skills
tab. Restore puts everything back where it was; if something else now sits in one of those places,
move it away first, since T3 Code never overwrites it. **Delete permanently** removes a skill from
the trash for good.

## MCP servers

MCP servers are managed in **Settings → MCP Servers**. See [MCP servers](./mcp-servers.md).

## Editing settings.json

Agents can also add a server or switch a skill for you: ask one, and it asks for any key in a
private card, so T3 Code keeps the key in its secret store, never in settings.json. You can edit
the environment's `<t3-home>/userdata/settings.json` (`~/.t3/userdata/settings.json` by default)
yourself too. T3 Code reads the file as soon as it's saved. Agent sessions get the change when they
next start.

If the file isn't valid JSON or holds a value T3 Code can't read, T3 Code runs on default settings
until the file is fixed. The server log says what it couldn't read.

### MCP servers in the file

Servers go under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only
lowercase letters, digits, `-` and `_`, up to 48 characters. Otherwise the JSON from a server's docs
works as written. Never put a key or token in this file. Name an environment variable instead, as
`${NAME}`, `${NAME:-default}` or `${env:NAME}`:

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

T3 Code fills in variables when an agent session starts, from the environment T3 Code runs in. On
macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works
for the desktop app too. A server that names a variable that isn't set is left out of the session,
and the server log says which variable.

A key an agent saved shows in the file as an empty value with `"valueRedacted": true`. Leave that
line as it is to keep the key. Keys are stored under the server's name, so after renaming a server,
ask an agent to set its keys again. T3 Code reads a value you write as written: a key typed into the
file reaches the server as written. Header values and OAuth client secrets show hidden in the app,
and the next settings save moves them to the secret store.

Most servers that sign in with OAuth need nothing more: the first agent session that uses one shows
a notice with a **Sign in** button. Some, such as Google's, only accept a client you registered with
them yourself. In Settings → Tools, edit the server and fill in **OAuth client**, or give that
client's ID and secret under `oauth` in the file, the secret as a `${NAME}` variable or saved by an
agent like any other key:

```json
{
  "mcpServers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}"
      }
    }
  }
}
```

With **Settings → Labs → MCP gateway** on, T3 Code signs in to such servers itself, and every agent
that gets your servers reaches them through T3 Code, which keeps the sign-in out of the agent's
config. With it off, only Claude and Codex use `oauth`; other agents connect without it.

Set `"enabled": false` on a server to switch it off without removing it. The names `t3-code` and
`t3-code-direct` are taken by T3 Code's own servers.

These servers come on top of the ones each agent loads from its own config, which T3 Code never
edits. Claude, Codex, Grok Build, OpenCode and the ACP agents (such as Kiro and Antigravity) get
them. An ACP agent that doesn't support URL servers gets only the command ones, plus the servers
T3 Code signed in to through the MCP gateway. OpenCode 1.x gets
them only when T3 Code starts the OpenCode server, not on one set by URL. Muse Code and Pi aren't
supported yet.

### Skills in the file

`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment. Use each skill's
exact name. Only Claude, Codex and OpenCode apply it; other agents have no way to hide one skill, so they
can still use it.

### Per project in the file

Ask an agent to add a server for one project only, or to switch one off there. In the file,
`projectSettingsOverrides`, keyed by project id, changes these for one project:

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing an environment server of the same
name. One with only `"enabled"` switches an environment server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment
hides.
