import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  EMBED_FEATURES,
  EMBED_PROTOCOL_VERSION,
  type EmbedParentMessage,
  type EmbedSendToAgentMessage,
  parseFrameMessage,
  refusedSendToAgentId,
} from "@t3tools/client-runtime/up-comms-embed";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useActiveThemeColors } from "~/hooks/useHtmlRenderTheme";
import { useRightPanelStore } from "~/rightPanelStore";

import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Spinner } from "../ui/spinner";
import { appendToPrompt } from "./commsHandoff";
import type { UpCommsPanelProps } from "./upCommsHostStore";

/** How long the page may take to load at all. */
const LOAD_TIMEOUT_MS = 20_000;
/** The app answers hello at once, so a loaded page that stays silent is a browser error page. */
const ANSWER_TIMEOUT_MS = 5_000;
const PROBE_TIMEOUT_MS = 5_000;

type Phase =
  | { readonly kind: "loading"; readonly loaded: boolean }
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly reachable: boolean };

/**
 * A browser tells the page neither that a frame failed to load nor that it was refused. An opaque
 * request tells them apart: it succeeds whenever something answers at the address.
 */
const answers = (origin: string, signal: AbortSignal): Promise<boolean> =>
  fetch(origin, {
    mode: "no-cors",
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]),
  }).then(
    () => true,
    () => false,
  );

/**
 * UP Comms beside the chat. The frame talks to UP Comms with its own sign-in; T3 Code tells it
 * only what `upCommsEmbed.ts` names, and nothing of the thread it is beside.
 */
export function UpCommsPanel(props: UpCommsPanelProps) {
  const { baseUrl: origin, threadRef, path } = props;
  const gt = useGT();
  const frame = useRef<HTMLIFrameElement>(null);
  // Only the first path loads through src; later ones navigate inside the app.
  const [load, setLoad] = useState(() => ({ attempt: 0, src: `${origin}${path ?? "/"}` }));
  const [phase, setPhase] = useState<Phase>({ kind: "loading", loaded: false });
  /** Where the loaded app last said it is; null until it has. */
  const reported = useRef<string | null>(null);
  const postToFrame = (message: EmbedParentMessage) =>
    frame.current?.contentWindow?.postMessage(message, origin);

  const { appearance, colors } = useActiveThemeColors();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the framed app in T3 Code's palette
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(
      { type: "up-comms:theme", appearance, colors } satisfies EmbedParentMessage,
      origin,
    );
  }, [origin, appearance, colors]);

  const handleNewThread = useNewThreadHandler();
  /** Puts the hand-off in a composer, unsent. Returns what went wrong, for the frame to show. */
  const deliver = async (request: EmbedSendToAgentMessage): Promise<string | null> => {
    const drafts = useComposerDraftStore.getState();
    const promptOf = (target: UpCommsPanelProps["composerDraftTarget"]) =>
      useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
    if (request.target === "composer") {
      const target = props.composerDraftTarget;
      const prompt = appendToPrompt(promptOf(target), request.text);
      drafts.setPrompt(target, prompt);
      // A draft that is gone takes no text, and says nothing.
      return promptOf(target) === prompt
        ? null
        : gt`This conversation is no longer open. Open a thread and try again.`;
    }
    if (props.projectId === null) return gt`Open a project thread to start a new one.`;
    const prompt = `${request.text}\n`;
    const opened = await handleNewThread(
      scopeProjectRef(threadRef.environmentId, props.projectId),
      {
        prompt,
      },
    ).catch(() => null);
    return opened !== null && promptOf(opened.draftId) === prompt
      ? null
      : gt`The new thread could not be opened. Try again.`;
  };

  const onFrameMessage = useEffectEvent((data: unknown) => {
    const message = parseFrameMessage(data);
    if (message === null) {
      const requestId = refusedSendToAgentId(data);
      if (requestId === null) return;
      postToFrame({
        type: "up-comms:sent-to-agent",
        requestId,
        error: gt`T3 Code could not read these messages. Try again with fewer of them.`,
      });
      return;
    }
    if (message.type === "up-comms:send-to-agent") {
      const { requestId } = message;
      void deliver(message).then((error) =>
        postToFrame({ type: "up-comms:sent-to-agent", requestId, error }),
      );
      return;
    }
    const justLoaded = reported.current === null;
    reported.current = message.path;
    setPhase({ kind: "ready" });
    // The frame loaded somewhere else than this tab was: it started for another tab, or reloaded.
    if (justLoaded && path !== undefined && path !== message.path) {
      postToFrame({ type: "up-comms:navigate", path });
      return;
    }
    useRightPanelStore.getState().selectCommsPath(threadRef, message.path);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the framed app speaks through window messages
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow) return;
      onFrameMessage(event.data);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the framed app to where the shown thread's tab was
  useEffect(() => {
    if (path === undefined || reported.current === null || path === reported.current) return;
    frame.current?.contentWindow?.postMessage(
      { type: "up-comms:navigate", path } satisfies EmbedParentMessage,
      origin,
    );
  }, [origin, path]);

  const waitMs =
    phase.kind !== "loading" ? null : phase.loaded ? ANSWER_TIMEOUT_MS : LOAD_TIMEOUT_MS;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a frame that fails to load fires no error, so only silence shows it
  useEffect(() => {
    if (waitMs === null) return;
    const waiting = new AbortController();
    const timer = setTimeout(() => {
      void answers(origin, waiting.signal).then((reachable) => {
        if (!waiting.signal.aborted) setPhase({ kind: "failed", reachable });
      });
    }, waitMs);
    return () => {
      clearTimeout(timer);
      waiting.abort();
    };
  }, [origin, waitMs]);

  const retry = () => {
    reported.current = null;
    setPhase({ kind: "loading", loaded: false });
    setLoad({ attempt: load.attempt + 1, src: `${origin}${path ?? "/"}` });
  };
  const openInBrowser = () =>
    window.open(`${origin}${reported.current ?? path ?? "/"}`, "_blank", "noopener");

  return (
    <section aria-label={gt`UP Comms`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border pe-1.5 ps-3">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          <T>UP Comms</T>
        </span>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Open in browser`}
          onClick={openInBrowser}
        >
          <ExternalLinkIcon />
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1">
        <iframe
          key={load.attempt}
          ref={frame}
          title={gt`UP Comms`}
          src={load.src}
          allow="clipboard-write"
          // Popups carry Google's sign-in and links out of the frame. Nothing here may navigate
          // T3 Code away. It is cross-origin, so allow-same-origin cannot lift the sandbox.
          // oxlint-disable-next-line react/iframe-missing-sandbox
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
          className="min-h-0 w-full flex-1 border-0 bg-background"
          inert={phase.kind !== "ready"}
          onLoad={() => {
            reported.current = null;
            setPhase({ kind: "loading", loaded: true });
            postToFrame({
              type: "up-comms:hello",
              features: EMBED_FEATURES,
              protocolVersion: EMBED_PROTOCOL_VERSION,
            });
            postToFrame({ type: "up-comms:theme", appearance, colors });
          }}
        />
        {phase.kind === "ready" ? null : (
          <div className="absolute inset-0 flex items-center justify-center bg-background">
            {phase.kind === "loading" ? (
              <Spinner />
            ) : (
              <Empty size="compact" role="alert">
                <EmptyHeader>
                  <EmptyTitle>
                    {phase.reachable ? (
                      <T>UP Comms cannot open here</T>
                    ) : (
                      <T>UP Comms cannot be reached</T>
                    )}
                  </EmptyTitle>
                  <EmptyDescription>
                    {phase.reachable ? (
                      <T>
                        <Var>{origin}</Var> answered, but did not open in this panel. If it is your
                        UP Comms, add <Var>{window.location.origin}</Var> to its FRAME_ANCESTORS
                        setting, then try again.
                      </T>
                    ) : (
                      <T>
                        <Var>{origin}</Var> did not answer. Check that it is running and that its
                        address in Settings is right, then try again.
                      </T>
                    )}
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button size="sm" onClick={retry}>
                      <T>Try again</T>
                    </Button>
                    <Button size="sm" variant="outline" onClick={openInBrowser}>
                      <T>Open in browser</T>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      render={
                        <Link
                          to="/settings/up-extensions"
                          search={{ machine: threadRef.environmentId }}
                          hash="up-comms"
                        />
                      }
                    >
                      <T>Change address</T>
                    </Button>
                  </div>
                </EmptyContent>
              </Empty>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
