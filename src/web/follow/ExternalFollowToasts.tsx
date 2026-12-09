import { useEffect, useState } from "react";
import { EXTERNAL_FOLLOW_TOPIC, type ExternalFollowRequest } from "../../core/external-follow.ts";
import { Toasts } from "../components/Toasts.tsx";
import { api } from "../lib/api.ts";
import { useEditor } from "../lib/store.ts";
import { hasModalLayer } from "../ui/layers.ts";
import { useTopic } from "../ui/live.ts";
import { excludedFromFollow, ExternalFollow, isFollowBusy } from "./controller.ts";

interface Props {
  navigate(projectId: string): void;
  isWorkbench(id: string): boolean;
}

function followPage(isWorkbench: Props["isWorkbench"], desktop: boolean) {
  const query = new URLSearchParams(location.search);
  const projectId = query.get("project");
  const wb = query.get("wb");
  const editor = useEditor.getState();
  const current = Boolean(projectId && projectId === editor.projectId);
  return {
    query, desktop, visible: document.visibilityState === "visible",
    workbench: !projectId && wb !== null && isWorkbench(wb),
    busy: isFollowBusy(current && editor.chatRunning, current ? Object.values(editor.jobs) : [], hasModalLayer()),
  };
}

export function ExternalFollowToasts({ navigate, isWorkbench }: Props) {
  const [pending, setPending] = useState<ExternalFollowRequest | null>(null);
  const desktop = window.aicutDesktop;
  const [follow] = useState(() => new ExternalFollow({
    page: () => followPage(isWorkbench, Boolean(desktop)),
    claim: desktop?.claimExternalFollow,
    notify: setPending,
    navigate,
    readEnabled: async () => (await api.settings()).followExternalAgent !== false,
  }));
  useEffect(() => {
    const clear = () => follow.clear();
    window.addEventListener("popstate", clear);
    return () => window.removeEventListener("popstate", clear);
  }, [follow]);

  const excluded = excludedFromFollow(new URLSearchParams(location.search));
  useTopic(excluded || (desktop && !desktop.claimExternalFollow) ? null : EXTERNAL_FOLLOW_TOPIC,
    (message) => void follow.receive(message), () => void follow.refreshEnabled());
  return <Toasts follow={pending && { name: pending.name, open: () => void follow.open(), close: () => follow.clear() }} />;
}
