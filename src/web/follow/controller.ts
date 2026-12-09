import { readExternalFollow, type ExternalFollowRequest } from "../../core/external-follow.ts";
import { isExportJob } from "../lib/auto-flow.ts";

interface FollowPage {
  query: URLSearchParams;
  visible: boolean;
  desktop: boolean;
  workbench: boolean;
  busy: boolean;
}

interface FollowActions {
  page(): FollowPage;
  claim?: (rev: number) => Promise<boolean>;
  notify(request: ExternalFollowRequest | null): void;
  navigate(projectId: string): void;
  readEnabled(): Promise<boolean>;
}

export function excludedFromFollow(query: URLSearchParams): boolean {
  return query.get("surface") === "host" || (query.get("wb") === "record" && query.get("view") === "bar");
}

export function isFollowBusy(chatRunning: boolean, jobs: readonly { kind: string; status: string }[], modalOpen: boolean): boolean {
  return chatRunning || modalOpen || jobs.some((job) => job.status === "running" && isExportJob(job));
}

export class ExternalFollow {
  private enabled = true;
  private settingsVersion = 0;
  private latestRev = 0;
  private routeVersion = 0;
  private pending: ExternalFollowRequest | null = null;

  constructor(private readonly actions: FollowActions) {}

  clear(): void {
    this.routeVersion++;
    if (this.pending) this.show(null);
  }

  async refreshEnabled(): Promise<void> {
    const version = ++this.settingsVersion;
    // Keep the last known preference if the settings read fails during reconnect.
    const enabled = await this.actions.readEnabled().catch(() => undefined);
    if (version === this.settingsVersion && enabled !== undefined) this.setEnabled(enabled);
  }

  async receive(message: Record<string, unknown>): Promise<void> {
    const event = readExternalFollow(message);
    if (!event) return;
    if (event.type === "external-follow-setting") {
      this.setEnabled(event.enabled);
      return;
    }
    const from = this.actions.page();
    if (!this.canFollow(from) || event.rev <= this.latestRev) return;
    this.latestRev = event.rev;
    if (event.projectId === from.query.get("project")) return;
    const version = this.routeVersion;
    if (from.desktop && !(await this.actions.claim?.(event.rev).catch(() => false))) return;

    const page = this.actions.page();
    if (version !== this.routeVersion || event.rev !== this.latestRev || !this.canFollow(page)
      || event.projectId === page.query.get("project")) return;
    if (page.busy || page.workbench) this.show(event);
    else this.switchTo(event.projectId);
  }

  async open(): Promise<void> {
    const request = this.pending;
    if (!request || !this.canFollow(this.actions.page())) return;
    const version = this.settingsVersion;
    // Leave the notice available for retry if the saved preference cannot be checked.
    const enabled = await this.actions.readEnabled().catch(() => undefined);
    if (request !== this.pending || version !== this.settingsVersion || enabled === undefined) return;
    if (!enabled) {
      this.setEnabled(false);
      return;
    }
    const page = this.actions.page();
    if (this.canFollow(page) && request.projectId !== page.query.get("project")) this.switchTo(request.projectId);
  }

  private canFollow(page: FollowPage): boolean {
    return this.enabled && !excludedFromFollow(page.query) && (page.desktop ? Boolean(this.actions.claim) : page.visible);
  }

  private setEnabled(enabled: boolean): void {
    this.settingsVersion++;
    this.enabled = enabled;
    if (!enabled) this.clear();
  }

  private show(request: ExternalFollowRequest | null): void {
    this.pending = request;
    this.actions.notify(request);
  }

  private switchTo(projectId: string): void {
    this.clear();
    this.actions.navigate(projectId);
  }
}
