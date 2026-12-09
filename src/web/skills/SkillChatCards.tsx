import { useEffect, useState } from "react";
import { fmt, t, tOr } from "../../core/i18n/index.ts";
import type { SkillCard, SkillLink, SkillUse } from "../../core/skills/cards.ts";
import type { SkillEntry } from "../../core/skills/manifest.ts";
import { RECOMMENDED_SKILLS } from "../../core/skills/recommended.ts";
import { I } from "../components/icons.tsx";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { skillsApi, type Staged } from "./api.ts";
import { ReviewCard } from "./SkillsPage.tsx";
import "./skills.css";

/**
 * Skills in the chat, mounted by ChatPanel on each AI reply:
 * - SkillTrail: 「用了 Skill：数字揭晓（你点名的）」 above the reply's tools, recorded by the server when read_skill
 *   ran (not taken from the AI's words); `inline` is the short form in the change card.
 * - SkillCards: what find_skills and propose_skill_install put under the reply. The AI can only show these; the
 *   install itself is the user's click on the review card, the same one as in settings.
 */

/** The Skill fields a reply may carry (src/server/agent.ts ChatMessage). */
interface SkillFields { skillsUsed?: SkillUse[]; skillCards?: SkillCard[]; pending?: boolean }

const purpose = new Map(RECOMMENDED_SKILLS.map((r) => [r.id, tOr(`catalog.skill.${r.id}.name`, r.name)]));
const label = (u: Pick<SkillUse, "id" | "name">) => purpose.get(u.id) ?? u.name;

export function SkillTrail({ m, inline }: { m: SkillFields; inline?: boolean }) {
  const used = m.skillsUsed ?? [];
  if (!used.length) return null;
  if (inline) return <span className="sk-trail-inline" title={used.map((u) => `@${u.id}`).join(" ")}>{t("skills.trailInline", { names: used.map(label) })}</span>;
  return (
    <div className="sk-trail" title={t("skills.trailTip")}>
      <I.wand size={12} />
      <span>{m.pending ? t("skills.trailPending") : t("skills.trailDone")}</span>
      {used.map((u) => (
        <span key={u.id} className={`sk-trail-item ${u.named ? "named" : ""}`} title={`@${u.id}`}>
          <b data-user-content>{label(u)}</b><em>{u.named ? t("skills.trailNamed") : t("skills.trailPicked")}</em>
        </span>
      ))}
    </div>
  );
}

export function SkillCards({ m }: { m: SkillFields }) {
  const cards = m.skillCards ?? [];
  if (!cards.length) return null;
  return <>{cards.map((c) => (c.kind === "search" ? <SearchCard key={c.id} card={c} /> : <InstallCard key={c.id} card={c} />))}</>;
}

/** What the card ends with: installed (with how to call each), or left alone. */
function Outcome({ installed }: { installed: SkillEntry[] | null }) {
  if (!installed?.length) return <p className="sk-card-note small muted">{t("skills.outcomeNone")}</p>;
  return (
    <p className="sk-card-done small">
      <I.check size={13} />{t("skills.outcomeDone", { ids: fmt.list(installed.map((s) => `@${s.id}`)) })}
    </p>
  );
}

/** propose_skill_install: the review of a GitHub link the user gave. */
function InstallCard({ card }: { card: Extract<SkillCard, { kind: "install" }> }) {
  const [staged, setStaged] = useState<Staged | null>(null);
  const [state, setState] = useState<"loading" | "review" | "expired" | "done">("loading");
  const [installed, setInstalled] = useState<SkillEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useEditor((s) => s.toast);

  useEffect(() => {
    let live = true;
    skillsApi.staged(card.stagingId).then(
      (s) => { if (live) { setStaged(s); setState("review"); } },
      async () => {
        // answered earlier (installed) or older than an hour
        const have = (await skillsApi.list().catch(() => ({ skills: [] as SkillEntry[] }))).skills.filter((s) => card.names.includes(s.name));
        if (!live) return;
        if (have.length) { setInstalled(have); setState("done"); } else setState("expired");
      },
    );
    return () => { live = false; };
  }, [card.stagingId, card.names]);

  const recheck = async () => {
    setBusy(true);
    try { setStaged(await skillsApi.inspect(card.source)); setState("review"); } catch (e) { toast({ tone: "error", text: errText(e) }); } finally { setBusy(false); }
  };

  return (
    <div className="sk-card" role="group" aria-label={t("skills.installCardAria")}>
      <div className="sk-card-head"><I.wand size={13} />{t("skills.installCardHead")}<small className="muted" title={card.source}>{shortSource(card.source)}</small></div>
      {state === "loading" && <p className="sk-card-note small muted">{t("skills.loadingReview")}</p>}
      {state === "review" && staged && <ReviewCard staged={staged} onDone={(r) => { setInstalled(r); setState("done"); }} />}
      {state === "expired" && (
        <p className="sk-card-note small muted">{t("skills.expired")}
          <button className="btn sm" disabled={busy} onClick={() => void recheck()}>{busy ? t("skills.checking") : t("skills.recheck")}</button>
        </p>
      )}
      {state === "done" && <Outcome installed={installed} />}
    </div>
  );
}

/** find_skills: hits, the reviewed ones first; 「看看」 fetches one and opens the review card in place. */
function SearchCard({ card }: { card: Extract<SkillCard, { kind: "search" }> }) {
  const [open, setOpen] = useState<{ url: string; staged: Staged } | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, SkillEntry[] | null>>({});
  const [have, setHave] = useState<string[]>([]);
  const toast = useEditor((s) => s.toast);

  useEffect(() => {
    let live = true;
    skillsApi.list().then((r) => { if (live) setHave(r.skills.map((s) => s.source.url)); }, () => {});
    return () => { live = false; };
  }, []);

  const look = async (item: SkillLink) => {
    setChecking(item.url);
    try { setOpen({ url: item.url, staged: await skillsApi.inspect(item.url) }); } catch (e) { toast({ tone: "error", text: errText(e) }); } finally { setChecking(null); }
  };
  const installed = (url: string) => have.some((h) => h === url || h.startsWith(`${url}/`));

  return (
    <div className="sk-card" role="group" aria-label={t("skills.searchCardAria")}>
      <div className="sk-card-head"><I.search size={13} />{t("skills.searchCardHead")}<small className="muted" data-user-content>{t("skills.query", { q: card.query })}</small></div>
      {card.items.length ? (
        <ul className="sk-hits">
          {card.items.map((it) => (
            <li key={it.url} className="sk-hit">
              <div className="sk-hit-top">
                <b data-user-content>{it.title}</b>
                <span className={`sk-badge ${it.reviewed ? "green" : "yellow"}`} title={it.reviewed ? t("skills.reviewedTip") : t("skills.unreviewedTip")}>{it.reviewed ? t("skills.reviewedBadge") : t("skills.unreviewedBadge")}</span>
                {it.license && <span className="sk-badge">{it.license}</span>}
                <span className="grow" />
                {installed(it.url) || done[it.url] ? <span className="small muted">{t("skills.alreadyInstalled")}</span> : (
                  <button className="btn sm" disabled={checking !== null || open?.url === it.url} onClick={() => void look(it)} title={t("skills.lookTip")}>{checking === it.url ? t("skills.checking") : t("skills.look")}</button>
                )}
              </div>
              {it.what && <p className="sk-desc" data-user-content>{it.what}</p>}
              <small className="muted" data-user-content>
                {[it.use && t("skills.howTo", { use: it.use }), it.stars !== undefined && `★ ${fmt.num(it.stars)}`, it.updated && t("skills.updated", { date: it.updated })].filter(Boolean).join(" · ")}
                {!it.reviewed && <> · <a href={it.url} target="_blank" rel="noreferrer">GitHub</a></>}
              </small>
              {open?.url === it.url && <ReviewCard staged={open.staged} onDone={(r) => { setOpen(null); setDone((d) => ({ ...d, [it.url]: r })); }} />}
              {it.url in done && <Outcome installed={done[it.url]!} />}
            </li>
          ))}
        </ul>
      ) : <p className="sk-card-note small muted">{t("skills.noMatch")}</p>}
      {card.note && <p className="sk-card-note small muted" data-user-content>{card.note}</p>}
    </div>
  );
}

function shortSource(url: string): string {
  const m = /github\.com\/([^/]+\/[^/]+)(?:\/(?:tree|blob)\/[^/]+\/?(.*))?/.exec(url);
  return m ? `GitHub · ${m[1]}${m[2] ? `/${m[2]}` : ""}` : url;
}
