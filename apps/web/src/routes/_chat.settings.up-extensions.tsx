import { createFileRoute } from "@tanstack/react-router";
import { UpExtensionsSettings } from "../components/settings/UpExtensionsSettings";

export const Route = createFileRoute("/_chat/settings/up-extensions")({
  component: UpExtensionsSettings,
});
