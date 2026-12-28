import type {
  DocsCloudCommentForChat,
  DocsCloudDiagramCommentForChat,
} from "@t3tools/client-runtime/docs-cloud";
import type {
  OrchestrationMessageContext,
  ReviewCommentContextRecord,
} from "@t3tools/contracts/composerContext";
import type { DocComment } from "@t3tools/contracts/docs";
import {
  formatComposerContextHref,
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

const QUOTE_LABEL_MAX_CHARS = 48;

/** "Title · “quote”", as the web composer labels a doc comment. */
function docCommentLabel(title: string, quote: string): string {
  const flat = quote.trim().replace(/\s+/g, " ");
  if (!flat) return sanitizeComposerContextLabel(title, "review-comment");
  const clipped =
    flat.length > QUOTE_LABEL_MAX_CHARS
      ? `${flat.slice(0, QUOTE_LABEL_MAX_CHARS - 1).trimEnd()}…`
      : flat;
  return sanitizeComposerContextLabel(`${title} · “${clipped}”`, "review-comment");
}

/**
 * A comment thread on one of the project's files as composer context, the
 * same record web's "Add to chat" makes. The agent answers it with the
 * docs_comment_* tools.
 */
export function localDocCommentRecord(
  path: string,
  thread: DocComment,
): ReviewCommentContextRecord {
  return {
    version: 1,
    kind: "review-comment",
    contextId: toKindScopedComposerContextId("review-comment", `doc-comment-${thread.id}`),
    label: docCommentLabel(path, thread.quote),
    sectionId: `doc:${path}`,
    sectionTitle: `Doc comment ${thread.id} (reply with docs_comment_reply)`,
    filePath: path,
    startIndex: 0,
    endIndex: 0,
    rangeLabel: "quoted text",
    text: thread.body.trim(),
    diff: thread.quote,
    fenceLanguage: "text",
  };
}

/** A Docs Cloud comment as composer context, as web's "Add to chat" makes it. */
export function docsCloudCommentRecord(
  comment: DocsCloudCommentForChat,
): ReviewCommentContextRecord {
  const { quote, body, anchor, ...docsCloud } = comment;
  return {
    version: 1,
    kind: "review-comment",
    contextId: toKindScopedComposerContextId("review-comment", `docs-cloud-${comment.commentId}`),
    label: docCommentLabel(comment.docTitle.trim() || "Untitled", quote),
    sectionId: `docs-cloud:${comment.docId}/${comment.tabId}`,
    sectionTitle: "Docs Cloud comment",
    filePath: comment.url,
    startIndex: 0,
    endIndex: 0,
    rangeLabel: comment.docTitle.trim() || "Untitled",
    text: body.trim(),
    diff: quote,
    fenceLanguage: "text",
    docsCloud: { ...docsCloud, ...(anchor === null ? {} : { anchor }) },
  };
}

/** A Docs Cloud diagram comment as composer context, as web's diagram "Add to chat" makes it. */
export function docsCloudDiagramCommentRecord(
  comment: DocsCloudDiagramCommentForChat,
): ReviewCommentContextRecord {
  const title = comment.diagramTitle.trim() || "Untitled diagram";
  return {
    version: 1,
    kind: "review-comment",
    contextId: toKindScopedComposerContextId("review-comment", `docs-cloud-${comment.commentId}`),
    label: docCommentLabel(title, comment.quote),
    sectionId: `docs-cloud-diagram:${comment.diagramId}`,
    sectionTitle: "Docs Cloud diagram comment",
    filePath: comment.url,
    startIndex: 0,
    endIndex: 0,
    rangeLabel: comment.page === null ? title : `${title} · ${comment.page}`,
    text: comment.body.trim(),
    diff: comment.quote,
    fenceLanguage: "text",
    docsCloudDiagram: {
      diagramId: comment.diagramId,
      commentId: comment.commentId,
      diagramTitle: title,
      url: comment.url,
      ...(comment.page === null ? {} : { page: comment.page }),
    },
  };
}

/**
 * The draft's context with `record` in place of the one it already holds, or
 * null when the draft text does not reference it yet. A reply to a thread
 * that is already in the draft then updates its chip instead of adding one.
 */
export function contextWithReplacedRecord(
  draft: { readonly text: string; readonly context?: OrchestrationMessageContext | undefined },
  record: ReviewCommentContextRecord,
): OrchestrationMessageContext | null {
  const href = formatComposerContextHref(record.kind, record.contextId);
  const records = draft.context?.records ?? [];
  if (!draft.text.includes(`(${href})`) || !records.some((r) => r.contextId === record.contextId)) {
    return null;
  }
  return {
    ...draft.context!,
    records: records.map((existing) =>
      existing.contextId === record.contextId ? record : existing,
    ),
  };
}
