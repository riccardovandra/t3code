import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { Project as ProjectRecord } from "@t3tools/contracts/project";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ConfiguredMcpClients from "../mcp/ConfiguredMcpClients.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as WorkspaceDocs from "../workspace/WorkspaceDocs.ts";
import * as DocCommentsService from "./DocCommentsService.ts";
import * as DocsCloudImport from "./DocsCloudImport.ts";

const projectId = ProjectId.make("project-import");
const user = { kind: "user", threadId: null } as const;

interface FakeTab {
  id: string;
  version: number;
  markdown: string;
}

/** An in-memory Docs Cloud that answers the REST routes the importer uses. */
const makeDocsCloud = (
  options: { projects?: Array<{ id: string; key: string; name: string }> } = {},
) => {
  const state = {
    mode: "ok" as "ok" | "unreachable" | "unauthorized",
    projects: options.projects ?? [],
    docs: new Map<string, { projectId: string; title: string; tabs: Array<FakeTab> }>(),
    comments: [] as Array<{ id: string; tabId: string; parentId: string | null; body: string }>,
    requests: [] as Array<string>,
  };
  let nextId = 0;
  const id = (prefix: string) => `${prefix}-${++nextId}`;
  const tabById = (tabId: string) =>
    [...state.docs.values()].flatMap((doc) => doc.tabs).find((tab) => tab.id === tabId);

  const respond = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
    HttpClientResponse.fromWeb(
      request,
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );

  const route = (request: HttpClientRequest.HttpClientRequest) => {
    const { pathname } = new URL(request.url);
    const body =
      request.body._tag === "Uint8Array"
        ? (JSON.parse(new TextDecoder().decode(request.body.body)) as Record<string, unknown>)
        : {};
    state.requests.push(`${request.method} ${pathname}`);
    if (request.headers["authorization"] !== "Bearer dct_good" || state.mode === "unauthorized") {
      return respond(request, 401, { error: "unauthorized" });
    }
    if (pathname === "/api/library" && request.method === "GET") {
      return respond(request, 200, {
        projects: state.projects.map((project) => ({ ...project, createdAt: 0, docs: [] })),
        noProjectDocs: [],
      });
    }
    if (pathname === "/api/projects/sync") {
      const synced = (body.projects as Array<{ key: string; name: string }>).map((entry) => {
        const existing = state.projects.find((project) => project.key === entry.key);
        if (existing) {
          existing.name = entry.name;
          return existing;
        }
        const project = { id: id("project"), ...entry };
        state.projects.push(project);
        return project;
      });
      return respond(request, 200, { projects: synced });
    }
    if (pathname === "/api/docs" && request.method === "POST") {
      const docId = id("doc");
      const tab = { id: id("tab"), version: 1, markdown: "" };
      state.docs.set(docId, {
        projectId: String(body.projectId),
        title: String(body.title),
        tabs: [tab],
      });
      return respond(request, 201, { doc: { id: docId }, tabs: [tab] });
    }
    const docMatch = /^\/api\/docs\/([^/]+)$/.exec(pathname);
    if (docMatch && request.method === "GET") {
      const doc = state.docs.get(docMatch[1]!);
      return doc
        ? respond(request, 200, { doc: { id: docMatch[1] }, tabs: doc.tabs })
        : respond(request, 404, { error: "not_found" });
    }
    const tabMatch = /^\/api\/tabs\/([^/]+)(\/comments)?$/.exec(pathname);
    if (tabMatch) {
      const tab = tabById(tabMatch[1]!);
      if (!tab) return respond(request, 404, { error: "not_found" });
      if (!tabMatch[2]) {
        if (body.baseVersion !== tab.version) return respond(request, 409, { error: "conflict" });
        tab.markdown = String(body.markdown);
        tab.version += 1;
        return respond(request, 200, { tab });
      }
      if (body.requireAnchor === true && !tab.markdown.includes(String(body.quote))) {
        return respond(request, 409, { error: "anchor_not_found" });
      }
      const comment = { id: id("comment"), tabId: tab.id, parentId: null, body: String(body.body) };
      state.comments.push(comment);
      return respond(request, 201, { kind: "created", comment });
    }
    const replyMatch = /^\/api\/comments\/([^/]+)\/replies$/.exec(pathname);
    if (replyMatch) {
      const comment = {
        id: id("comment"),
        tabId: "",
        parentId: replyMatch[1]!,
        body: String(body.body),
      };
      state.comments.push(comment);
      return respond(request, 201, { kind: "created", comment });
    }
    return respond(request, 404, { error: "not_found" });
  };

  const client = HttpClient.make((request) =>
    state.mode === "unreachable"
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        )
      : Effect.sync(() => route(request)),
  );
  return { state, client };
};

const files = new Map<string, string>([
  ["docs/plan.md", "# Launch plan\n\nThe beta ships **Friday**.\n"],
  ["docs/notes.md", "Loose notes without a heading.\n"],
]);

const identity = (
  canonicalKey: string,
  origin?: string,
  rootPath?: string,
): RepositoryIdentity => ({
  canonicalKey,
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${canonicalKey}.git` },
  ...(rootPath ? { rootPath } : {}),
  ...(origin ? { origin: { canonicalKey: origin, remoteUrl: `https://${origin}.git` } } : {}),
});

const makeLayer = (
  docsCloud: ReturnType<typeof makeDocsCloud>,
  options: {
    title?: string;
    token?: string;
    configured?: boolean;
    /** Remote per workspace root; a checkout without one has no remote. */
    remotes?: Record<string, RepositoryIdentity>;
    shells?: Array<Pick<OrchestrationProjectShell, "title" | "workspaceRoot"> & { id?: string }>;
    /** The project, by id, that is T3's scratch project. */
    scratchProjectId?: string;
  } = {},
) => {
  const server: ConfiguredMcpClients.ConfiguredMcpServer = {
    name: "docs-cloud" as ConfiguredMcpClients.ConfiguredMcpServer["name"],
    enabled: true,
    transport: {
      type: "http",
      url: "https://docs.example.test/mcp",
      headers: [
        {
          name: "Authorization",
          value: `Bearer ${options.token ?? "dct_good"}`,
          sensitive: true,
          valueRedacted: true,
        },
      ],
    },
  };
  return DocsCloudImport.layer.pipe(
    Layer.provideMerge(DocCommentsService.layer),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, docsCloud.client)),
    Layer.provide(
      Layer.mock(ConfiguredMcpClients.ConfiguredMcpClients)({
        servers: Effect.succeed(options.configured === false ? [] : [server]),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        getById: () =>
          Effect.succeedSome({
            title: options.title ?? "Uplifted Site",
            workspaceRoot: "/checkout",
            repositoryIdentity: null,
          } as ProjectRecord),
        listShells: () =>
          Effect.succeed((options.shells ?? []) as Array<OrchestrationProjectShell>),
      }),
    ),
    Layer.provide(
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/named",
        isScratchProject: (id) =>
          Effect.succeed(options.scratchProjectId !== undefined && id === options.scratchProjectId),
      }),
    ),
    Layer.provide(
      Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
        resolve: (cwd) => Effect.succeed(options.remotes?.[cwd] ?? null),
      }),
    ),
    Layer.provide(
      Layer.mock(WorkspaceDocs.WorkspaceDocs)({
        list: () =>
          Effect.succeed({
            docs: [...files.keys()].map((docPath) => ({ docPath, title: docPath })),
            truncated: false,
          }),
        read: ({ docPath }) => {
          const markdown = files.get(docPath);
          return markdown === undefined
            ? Effect.fail(
                new WorkspaceDocs.WorkspaceDocsError({ reason: "not_found", path: docPath }),
              )
            : Effect.succeed({ docPath, title: docPath, markdown, truncated: false });
        },
      }),
    ),
    Layer.provideMerge(
      Layer.effectDiscard(runMigrations()).pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
      ),
    ),
    Layer.provide(NodeCrypto.layer),
  );
};

const importDocs = (input: { docPaths?: Array<string>; update?: boolean } = {}) =>
  Effect.flatMap(DocsCloudImport.DocsCloudImport, (cloud) =>
    cloud.importDocs({ projectId, cwd: "/checkout", ...input }),
  );

describe("DocsCloudImport", () => {
  it("titles a doc from its first heading, else its file name", () => {
    assert.strictEqual(
      DocsCloudImport.importTitle("docs/a.md", "intro\n# Real title #\n"),
      "Real title",
    );
    assert.strictEqual(
      DocsCloudImport.importTitle("docs/launch-plan.md", "no heading"),
      "launch plan",
    );
  });

  it.effect("resolves this project by repository key, creating it only once", () => {
    const docsCloud = makeDocsCloud({
      projects: [{ id: "existing", key: "github.com/up/site", name: "Old title" }],
    });
    return Effect.gen(function* () {
      const cloud = yield* DocsCloudImport.DocsCloudImport;
      const project = yield* cloud.project({ projectId });
      assert.deepStrictEqual(project, {
        id: "existing",
        key: "github.com/up/site",
        name: "Uplifted Site",
        url: "https://docs.example.test/",
      });
      assert.strictEqual(docsCloud.state.projects.length, 1);
    }).pipe(
      Effect.provide(
        makeLayer(docsCloud, { remotes: { "/checkout": identity("github.com/up/site") } }),
      ),
    );
  });

  it.effect("falls back to the title key for a project without a remote", () => {
    const docsCloud = makeDocsCloud();
    return Effect.gen(function* () {
      const cloud = yield* DocsCloudImport.DocsCloudImport;
      const first = yield* cloud.project({ projectId });
      const second = yield* cloud.project({ projectId });
      assert(first && second);
      assert.strictEqual(first.key, "title:client work");
      assert.strictEqual(first.name, "Client Work");
      assert.strictEqual(second.id, first.id);
      assert.strictEqual(docsCloud.state.projects.length, 1);
    }).pipe(Effect.provide(makeLayer(docsCloud, { title: " Client Work " })));
  });

  it.effect("syncs every project, folding checkouts of one repository together", () => {
    const docsCloud = makeDocsCloud();
    const shells = [
      { title: "T3 Code", workspaceRoot: "/laptop/t3code" },
      { title: "T3 Code + AI PM", workspaceRoot: "/vps/t3code" },
      { title: "Herbox Netherlands", workspaceRoot: "/herbox" },
    ];
    const remotes = {
      "/laptop/t3code": identity("github.com/riccardovandra/t3code"),
      "/vps/t3code": identity("github.com/riccardovandra/t3code"),
    };
    return Effect.gen(function* () {
      const cloud = yield* DocsCloudImport.DocsCloudImport;
      yield* cloud.syncProjects;
      const again = yield* cloud.syncProjects;
      assert.deepStrictEqual(
        docsCloud.state.projects.map(({ key, name }) => [key, name]),
        [
          ["github.com/riccardovandra/t3code", "T3 Code + AI PM"],
          ["title:herbox netherlands", "Herbox Netherlands"],
        ],
      );
      assert.deepStrictEqual(
        again.map((project) => project.key),
        ["github.com/riccardovandra/t3code", "title:herbox netherlands"],
      );
    }).pipe(Effect.provide(makeLayer(docsCloud, { shells, remotes })));
  });

  it.effect("catch-up sync creates only missing projects and never renames", () => {
    const docsCloud = makeDocsCloud({
      projects: [{ id: "eden", key: "github.com/up/eden-clone", name: "Uplifted Content" }],
    });
    const shells = [
      { title: "Eden Clone", workspaceRoot: "/eden" },
      { title: "Bugfixo", workspaceRoot: "/bugfixo" },
    ];
    const remotes = { "/eden": identity("github.com/up/eden-clone") };
    return Effect.gen(function* () {
      const cloud = yield* DocsCloudImport.DocsCloudImport;
      const created = yield* cloud.syncMissingProjects;
      const again = yield* cloud.syncMissingProjects;
      assert.deepStrictEqual(
        created.map((project) => project.key),
        ["title:bugfixo"],
      );
      assert.deepStrictEqual(again, []);
      assert.deepStrictEqual(
        docsCloud.state.projects.map(({ key, name }) => [key, name]),
        [
          ["github.com/up/eden-clone", "Uplifted Content"],
          ["title:bugfixo", "Bugfixo"],
        ],
      );
      assert.strictEqual(
        docsCloud.state.requests.filter((request) => request === "POST /api/projects/sync").length,
        1,
      );
    }).pipe(Effect.provide(makeLayer(docsCloud, { shells, remotes })));
  });

  it.effect("keys a fork by its origin and names it after the checkout, skipping scratch", () => {
    const docsCloud = makeDocsCloud();
    // `upstream` is the parent repository, so it wins T3's canonical key.
    const fork = (rootPath: string) =>
      identity("github.com/pingdotgg/t3code", "github.com/riccardovandra/t3code", rootPath);
    const shells = [
      { title: "server", workspaceRoot: "/code/t3code/apps/server" },
      { title: "T3 Code + AI PM", workspaceRoot: "/code/t3code" },
      { title: "server", workspaceRoot: "/worktrees/feature/apps/server" },
      { id: "scratch", title: "No project", workspaceRoot: "/home/.t3/scratch" },
    ];
    const remotes = {
      "/code/t3code/apps/server": fork("/code/t3code"),
      "/code/t3code": fork("/code/t3code"),
      "/worktrees/feature/apps/server": fork("/worktrees/feature"),
    };
    return Effect.gen(function* () {
      const cloud = yield* DocsCloudImport.DocsCloudImport;
      yield* cloud.syncProjects;
      assert.deepStrictEqual(
        docsCloud.state.projects.map(({ key, name }) => [key, name]),
        [["github.com/riccardovandra/t3code", "T3 Code + AI PM"]],
      );
    }).pipe(Effect.provide(makeLayer(docsCloud, { shells, remotes, scratchProjectId: "scratch" })));
  });

  it.effect("gives the scratch project no Docs Cloud project, importing into No project", () => {
    const docsCloud = makeDocsCloud();
    return Effect.gen(function* () {
      const cloud = yield* DocsCloudImport.DocsCloudImport;
      assert.strictEqual(yield* cloud.project({ projectId }), null);
      const result = yield* importDocs({ docPaths: ["docs/plan.md"] });
      assert.strictEqual(result.project, null);
      assert.strictEqual(result.results[0]?.status, "imported");
      assert.deepStrictEqual(
        [...docsCloud.state.docs.values()].map((doc) => doc.projectId),
        ["null"],
      );
      assert.deepStrictEqual(docsCloud.state.projects, []);
    }).pipe(Effect.provide(makeLayer(docsCloud, { scratchProjectId: projectId })));
  });

  it.effect("does not sync when Docs Cloud is not set up", () => {
    const docsCloud = makeDocsCloud();
    return Effect.gen(function* () {
      const cloud = yield* DocsCloudImport.DocsCloudImport;
      const error = yield* Effect.flip(cloud.syncProjects);
      assert.strictEqual(error.reason, "not_configured");
      assert.deepStrictEqual(docsCloud.state.requests, []);
    }).pipe(
      Effect.provide(
        makeLayer(docsCloud, {
          configured: false,
          shells: [{ title: "Site", workspaceRoot: "/site" }],
        }),
      ),
    );
  });

  it.effect("imports each doc once, recording it, and updates only when asked", () => {
    const docsCloud = makeDocsCloud();
    return Effect.gen(function* () {
      const first = yield* importDocs();
      assert.deepStrictEqual(
        first.results.map((result) => [result.docPath, result.status]),
        [
          ["docs/plan.md", "imported"],
          ["docs/notes.md", "imported"],
        ],
      );
      const titles = [...docsCloud.state.docs.values()].map((doc) => doc.title).toSorted();
      assert.deepStrictEqual(titles, ["Launch plan", "notes"]);
      const plan = first.results[0]!.doc!;
      assert.strictEqual(plan.url, `https://docs.example.test/d/${plan.docId}`);
      assert.strictEqual(
        docsCloud.state.docs.get(plan.docId)!.tabs[0]!.markdown,
        files.get("docs/plan.md"),
      );

      const again = yield* importDocs();
      assert.deepStrictEqual(
        again.results.map((result) => [result.status, result.doc?.docId]),
        first.results.map((result) => ["skipped", result.doc?.docId]),
      );
      assert.strictEqual(docsCloud.state.docs.size, 2);

      const cloud = yield* DocsCloudImport.DocsCloudImport;
      const { imports } = yield* cloud.listImports({ projectId, cwd: "/checkout" });
      assert.deepStrictEqual(imports.map((record) => record.docPath).toSorted(), [
        "docs/notes.md",
        "docs/plan.md",
      ]);

      docsCloud.state.docs.get(plan.docId)!.tabs[0]!.markdown = "edited in Docs Cloud";
      const updated = yield* importDocs({ docPaths: ["docs/plan.md"], update: true });
      assert.strictEqual(updated.results[0]!.status, "updated");
      assert.strictEqual(updated.results[0]!.doc!.docId, plan.docId);
      assert.strictEqual(
        docsCloud.state.docs.get(plan.docId)!.tabs[0]!.markdown,
        files.get("docs/plan.md"),
      );

      // A doc deleted in Docs Cloud is imported afresh rather than failing.
      docsCloud.state.docs.delete(plan.docId);
      const reimported = yield* importDocs({ docPaths: ["docs/plan.md"], update: true });
      assert.strictEqual(reimported.results[0]!.status, "imported");
      assert.notStrictEqual(reimported.results[0]!.doc!.docId, plan.docId);
    }).pipe(Effect.provide(makeLayer(docsCloud)));
  });

  it.effect("re-creates open comments with replies and skips ones whose text is gone", () => {
    const docsCloud = makeDocsCloud();
    return Effect.gen(function* () {
      const comments = yield* DocCommentsService.DocCommentsService;
      const base = {
        projectId,
        docPath: "docs/plan.md",
        prefix: "ships ",
        suffix: ".",
        author: user,
      };
      const anchored = (yield* comments.create({ ...base, quote: "Friday", body: "Why Friday?" }))
        .comment!;
      yield* comments.reply({ projectId, commentId: anchored.id, body: "Launch", author: user });
      const gone = (yield* comments.create({ ...base, quote: "Monday", body: "Moved?" })).comment!;
      const resolved = (yield* comments.create({ ...base, quote: "beta", body: "Done" })).comment!;
      yield* comments.setResolved({ projectId, commentId: resolved.id, resolved: true });

      const result = yield* importDocs({ docPaths: ["docs/plan.md"] });
      const plan = result.results[0]!;
      assert.strictEqual(plan.commentsImported, 1);
      assert.deepStrictEqual(plan.commentsSkipped, [
        { commentId: gone.id, quote: "Monday", reason: "text_not_found" },
      ]);
      assert.deepStrictEqual(
        docsCloud.state.comments.map((comment) => [comment.body, comment.parentId !== null]),
        [
          ["Why Friday?", false],
          ["Launch", true],
        ],
      );
      // The old comments stay where they were.
      assert.strictEqual(
        (yield* comments.list({ projectId, docPath: "docs/plan.md" })).comments.length,
        3,
      );
    }).pipe(Effect.provide(makeLayer(docsCloud)));
  });

  it.effect("reports a missing file per doc and keeps importing the rest", () => {
    const docsCloud = makeDocsCloud();
    return Effect.gen(function* () {
      const result = yield* importDocs({ docPaths: ["docs/missing.md", "docs/notes.md"] });
      assert.deepStrictEqual(
        result.results.map((entry) => entry.status),
        ["failed", "imported"],
      );
      assert.include(result.results[0]!.error, "No doc exists");
    }).pipe(Effect.provide(makeLayer(docsCloud)));
  });

  it.effect(
    "fails the whole import when Docs Cloud is unreachable, refuses the token, or is not set up",
    () =>
      Effect.gen(function* () {
        const unreachable = makeDocsCloud();
        unreachable.state.mode = "unreachable";
        const offline = yield* importDocs().pipe(
          Effect.flip,
          Effect.provide(makeLayer(unreachable)),
        );
        assert.strictEqual(offline.reason, "unreachable");

        const rejected = yield* importDocs().pipe(
          Effect.flip,
          Effect.provide(makeLayer(makeDocsCloud(), { token: "dct_revoked" })),
        );
        assert.strictEqual(rejected.reason, "unauthorized");

        const missing = yield* importDocs().pipe(
          Effect.flip,
          Effect.provide(makeLayer(makeDocsCloud(), { configured: false })),
        );
        assert.strictEqual(missing.reason, "not_configured");
        const listed = yield* Effect.flatMap(DocsCloudImport.DocsCloudImport, (cloud) =>
          cloud.listImports({ projectId, cwd: "/checkout" }),
        ).pipe(Effect.provide(makeLayer(makeDocsCloud(), { configured: false })));
        assert.deepStrictEqual(listed.imports, []);
        assert.strictEqual(listed.docs.length, 2);
      }),
  );
});
