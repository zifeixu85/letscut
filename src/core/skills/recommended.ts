/**
 * The recommended list (settings page chips, and the first hits of find_skills in the chat): Skills for things a
 * talking-head video needs, each one folder pinned to the commit we read, MIT, working through the app's own tools.
 * Named by what they make, not by technique (「动效原则」「着色器」 meant nothing to an editor). Rule
 * packs (LottieFiles, Emil Kowalski) belong in our own ai-cut rules, not in a list the user manages.
 * Nothing here is preinstalled — a click fetches it and shows the review card like any other source.
 */
import { PRODUCT } from "../product.ts";
export interface RecommendedSkill {
  /** GitHub folder at a pinned commit */
  url: string;
  /** the library id it gets when installed (its SKILL.md name as a slug), what goes after @ */
  id: string;
  /** what it makes, in the user's words */
  name: string;
  /** one line: what comes out */
  what: string;
  /** how to call it from the chat */
  use: string;
  license: string;
  /** extra words find_skills matches on */
  keywords: string[];
}

const gh = (repo: string, commit: string, path = "") => `https://github.com/${repo}/tree/${commit}${path ? `/${path}` : ""}`;
const charlie = (dir: string) => gh("charlie947/motion-graphics-skills", "229022ebca76972e119e36ada23a1648d51665ab", `skills/${dir}`);

export const RECOMMENDED_SKILLS: RecommendedSkill[] = [
  {
    url: charlie("milestone-reveal"), id: "milestone-reveal", name: "数字揭晓", license: "MIT",
    what: "粉丝数、销量这类大数字：粒子聚拢成数字、强调线展开、标签浮现，透明叠在画面上",
    use: "@milestone-reveal 数字 12,431，标签「本月新增粉丝」", keywords: ["数字", "里程碑", "粉丝", "数据", "milestone", "number", "counter"],
  },
  {
    url: charlie("animated-chart"), id: "animated-chart", name: "图表动画", license: "MIT",
    what: "柱状图变折线、数字滚动、前后对比，数值照你给的不改",
    use: "@animated-chart 三个月销量 120、180、260，做成柱状图", keywords: ["图表", "柱状图", "折线", "对比", "数据", "chart", "graph", "stat"],
  },
  {
    url: gh("iart-ai/lower-thirds-skills", "aa8ef7ed9fa59d0a79fc57701e493cfd8197b5d8", "skills/lower-thirds"), id: "lower-thirds", name: "人名条", license: "MIT",
    what: "人名职务条、角标、关注提醒，版式、时长和安全区都有讲究",
    use: `@lower-thirds 张三，${PRODUCT.name}产品经理，第 3 秒出现`, keywords: ["人名条", "字条", "角标", "嘉宾", "lower third", "name tag", "title bar"],
  },
  {
    url: charlie("title-sequence-3d"), id: "title-sequence-3d", name: "3D 片头", license: "MIT",
    what: "8–15 秒电影感 3D 片头：镜头穿过场景，最后落下标题",
    use: "@title-sequence-3d 片头标题「一人公司的 AI 工具箱」", keywords: ["片头", "开场", "标题", "3d", "three.js", "intro", "opener", "title"],
  },
  {
    url: charlie("vox-explainer"), id: "vox-explainer", name: "纪录片风解说", license: "MIT",
    what: "Vox 式解说画面：撕纸、网点质感、粗体大字，适合讲原理、讲来龙去脉的段落",
    use: "@vox-explainer 第 20–35 秒讲「为什么短视频越来越短」，配解说画面", keywords: ["解说", "科普", "纪录片", "插画", "explainer", "documentary", "vox"],
  },
];

/** Recommended Skills matching what the user asked for (any word of the query in the name, use, id or keywords). */
export function matchRecommended(query: string): RecommendedSkill[] {
  const words = query.toLowerCase().split(/[\s,，、/]+/).filter(Boolean);
  if (!words.length) return RECOMMENDED_SKILLS;
  return RECOMMENDED_SKILLS.filter((r) => {
    const hay = `${r.name} ${r.what} ${r.id} ${r.keywords.join(" ")}`.toLowerCase();
    return words.some((w) => hay.includes(w) || r.keywords.some((k) => w.includes(k.toLowerCase())));
  });
}
