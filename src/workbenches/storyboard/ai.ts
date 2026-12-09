import { basename } from "node:path";
import { Brief, RATIO_SIZE, Storyboard, askCap, newId, type Mode, type Ratio, type StoryKind } from "../../core/storyboard/model.ts";
import { LONG_FILMS, wantsParts } from "../../core/storyboard/parts.ts";
import type { Services } from "../../server/services.ts";
import { ratioOfSize } from "./vibe.ts";

/**
 * 新分镜：在哪个项目里开、画幅、用户给的素材。AI 写方向、写分镜、一句话改在 flow.ts / vibe.ts；旧的逐步流程那套
 * （写要点 / 脚本 / 分镜、一句话改某一部分）11-13 删了。
 */

export interface StartInput {
  topic: string;
  kind?: StoryKind;
  /** 不给就由内容决定；比开分镜能收的长（askCap）按它记；分段长片开着时超过短片的按长片写（brief.long） */
  seconds?: number;
  ratio?: Ratio;
  audience?: string;
  style?: string;
  notes?: string;
  mode?: Mode;
  /** 用户自己的素材（视频、图片的路径），分镜可以直接用它们 */
  materials?: Array<{ path: string; note?: string }>;
  /** 在这个项目里开分镜（剪辑台的分镜看法）；不给就新建项目 */
  projectId?: string;
}

/**
 * 新分镜：在给的项目里开（画幅就是那个项目的），或建一个普通项目（画布按比例）。新建时没说画幅，画幅算「自动」
 * （项目画布跟素材走），出方向时由方向自己选；说了就照办（vibe.ts 的 fixedRatio）。
 */
export async function createBoard(services: Services, input: StartInput): Promise<Storyboard> {
  const name = input.topic.trim().slice(0, 40) || "新分镜";
  const given = input.projectId ? await services.store.get(input.projectId) : null;
  const ratio = input.ratio ?? (given ? ratioOfSize(given.settings.width, given.settings.height) : "9:16");
  const project = given ?? await services.store.create(name, { ...RATIO_SIZE[ratio], fps: 30 });
  if (!given && !input.ratio) await services.setMeta(project.id, { canvas: "footage" });
  const at = new Date().toISOString();
  const materials = (input.materials ?? []).map((m) => ({ id: newId("mat"), path: m.path, name: basename(m.path).slice(0, 120), ...(m.note ? { note: m.note } : {}) }));
  const seconds = input.seconds ? Math.min(input.seconds, askCap()) : undefined;
  const long = LONG_FILMS && wantsParts(seconds);
  return Storyboard.parse({
    id: newId("sb"), projectId: project.id, name, createdAt: at, updatedAt: at, rev: 0, mode: input.mode ?? "quick", step: "brief", confirmed: {},
    brief: Brief.parse({ topic: input.topic.trim(), ratio, ...(seconds ? { seconds } : {}), ...(long ? { long: true } : {}), kind: input.kind ?? "explainer", ...(input.audience ? { audience: input.audience } : {}), ...(input.style ? { style: input.style } : {}), materials }),
    shots: [], anchors: [], compose: { sound: "music", captions: true, music: "none", transition: "cut", clipIds: [] },
    ...(input.notes?.trim() ? { asks: [input.notes.trim().slice(0, 400)] } : {}),
  });
}
