import { describe, expect, it } from "vitest";
import { canStart, kindOfName, planStart, type StartFile } from "../src/web/start/plan.ts";

const file = (name: string, path?: string): StartFile => ({ key: name, name, kind: kindOfName(name), path });
const base = { text: "", files: [] as StartFile[], size: "auto" as const, today: "11月10日" };

describe("kindOfName", () => {
  it("sorts files by what the project can do with them", () => {
    expect(kindOfName("展会采访.MP4")).toBe("video");
    expect(kindOfName("旁白.m4a")).toBe("audio");
    expect(kindOfName("产品图.heic")).toBe("image");
    expect(kindOfName("卖点脚本.docx")).toBe("file");
    expect(kindOfName("README")).toBe("file");
  });
});

describe("planStart", () => {
  it("one sentence: names the project after it, canvas follows footage added later, the sentence goes to the chat", () => {
    const p = planStart({ ...base, text: "  讲清楚为什么冰会浮在水上，1 分钟左右\n" });
    expect(p.title).toBe("讲清楚为什么冰会浮在水上，1 分钟左右");
    expect(p.aspect).toBe("16:9");
    expect(p.canvas).toBe("footage");
    expect(p.media).toEqual([]);
    expect(p.message).toBe("讲清楚为什么冰会浮在水上，1 分钟左右");
  });

  it("only words, no footage: opens on 分镜", () => {
    expect(planStart({ ...base, text: "冰为什么浮在水上" }).view).toBe("storyboard");
    // a script is no footage: still 分镜
    expect(planStart({ ...base, text: "照脚本做", files: [file("脚本.docx", "/d/脚本.docx")] }).view).toBe("storyboard");
    expect(planStart({ ...base, text: "竖屏讲邓巴数", size: "9:16", scene: { name: "知识讲解", aspect: "9:16" } }).view).toBe("storyboard");
  });

  it("footage, or no words: the view stays as it was (the timeline)", () => {
    expect(planStart({ ...base, text: "剪成 3 分钟", files: [file("采访.mov", "/v/采访.mov")] }).view).toBeNull();
    // footage the browser could not locate is still footage
    expect(planStart({ ...base, text: "剪成 3 分钟", files: [file("大文件.mp4")] }).view).toBeNull();
    expect(planStart({ ...base, files: [file("vlog.mp4", "/v/vlog.mp4")] }).view).toBeNull();
    expect(planStart({ ...base, files: [file("脚本.docx", "/d/脚本.docx")] }).view).toBeNull();
    expect(planStart({ ...base, scene: { name: "知识讲解", aspect: "9:16" } }).view).toBeNull();
  });

  it("先多看几种: opens on the canvas and tells the AI to prepare versions there; off by default", () => {
    const p = planStart({ ...base, text: "冰为什么浮在水上", explore: true });
    expect(p.view).toBe("canvas");
    expect(p.message).toBe("冰为什么浮在水上\n\n（先在画布上多看几种：在画布上准备几种做法，我挑好的再放进分镜或时间线）");
    // pictures only, no words: opens on the canvas, nothing sent
    const q = planStart({ ...base, files: [file("冰块.png", "/p/冰块.png")], explore: true });
    expect(q).toMatchObject({ view: "canvas", message: null, media: ["/p/冰块.png"] });
  });

  it("keeps long sentences to a short project name", () => {
    const p = planStart({ ...base, text: "做一条介绍我们新出的保温杯的视频，要突出它十二个小时保温和一只手就能打开" });
    expect(p.title.length).toBeLessThanOrEqual(24);
    expect(p.message).toContain("一只手就能打开");
  });

  it("media with a known path is imported; documents and unlocated files ride with the first message", () => {
    const p = planStart({ ...base, text: "剪成 3 分钟", files: [file("采访.mov", "/v/采访.mov"), file("脚本.docx", "/d/脚本.docx"), file("大文件.mp4")] });
    expect(p.media).toEqual(["/v/采访.mov"]);
    expect(p.chatFiles.map((f) => f.name)).toEqual(["脚本.docx", "大文件.mp4"]);
    expect(p.canvas).toBeNull(); // the first footage decides the canvas
  });

  it("an explicit size wins over the footage", () => {
    const p = planStart({ ...base, size: "9:16", files: [file("采访.mov", "/v/采访.mov")] });
    expect(p.aspect).toBe("9:16");
    expect(p.canvas).toBe("9:16");
  });

  it("an explicit size without footage is set when the project is created", () => {
    const p = planStart({ ...base, text: "竖屏讲邓巴数", size: "9:16" });
    expect(p.aspect).toBe("9:16");
    expect(p.canvas).toBeNull();
  });

  it("only footage, no words: opens the editor without a chat message", () => {
    const p = planStart({ ...base, files: [file("vlog.mp4", "/v/vlog.mp4")] });
    expect(p.title).toBe("vlog");
    expect(p.message).toBeNull();
  });

  it("documents without words still reach the AI", () => {
    const p = planStart({ ...base, files: [file("脚本.docx", "/d/脚本.docx")] });
    expect(p.message).not.toBeNull();
    expect(p.chatFiles).toHaveLength(1);
  });

  it("a scene without words or footage starts at the scene's shape and is named after it", () => {
    const p = planStart({ ...base, scene: { name: "知识讲解", aspect: "9:16" } });
    expect(p.title).toBe("知识讲解 · 11月10日");
    expect(p.aspect).toBe("9:16");
    expect(p.message).toBeNull();
  });
});

describe("canStart", () => {
  it("needs words, a file or a scene", () => {
    expect(canStart({ text: "  ", files: [] })).toBe(false);
    expect(canStart({ text: "做个视频", files: [] })).toBe(true);
    expect(canStart({ text: "", files: [file("a.mp4", "/a.mp4")] })).toBe(true);
    expect(canStart({ text: "", files: [], scene: { name: "口播", aspect: "9:16" } })).toBe(true);
  });
});
