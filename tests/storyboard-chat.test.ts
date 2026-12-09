import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/web/lib/api.ts";
import { chatWaits, chooseWords, chosenAnswer, pickedInChat } from "../src/web/storyboard/chat-answer.ts";

/** 分镜看法和左边对话之间要认的几件事（在哪边选都算选了） */

// A real project as it was: the board's names, and the card the AI gave
const board = { chosen: 2, directions: [{ name: "返航机库" }, { name: "我是没被看见的那颗（大胆版）" }, { name: "只展赢家的博物馆" }] };
const asked = ["返航机库", "我是没被看见的那颗", "只展赢家的博物馆", "换三个"];
const at = "2026-11-11T10:00:00.000Z";
const card = (labels: string[], flow?: "guided" | "auto"): ChatMessage => ({ id: "a", role: "assistant", text: "选一个方向开分镜？", at, ...(flow ? { flow } : {}), choices: { question: "选一个方向开分镜？", options: labels.map((label) => ({ label })) } });

describe("问方向的卡，分镜已经选了", () => {
  it("counts as answered with the option of the chosen direction", () => {
    expect(chosenAnswer(board, asked)).toBe("只展赢家的博物馆");
    // the card's label without the board's 「（大胆版）」 still matches
    expect(chosenAnswer({ ...board, chosen: 1 }, asked)).toBe("我是没被看见的那颗");
  });

  it("leaves other cards and boards without a choice alone", () => {
    expect(chosenAnswer(board, ["生成成品", "延伸部分再多讲点", "加上配音旁白", "我说要改哪儿"])).toBeUndefined();
    expect(chosenAnswer({ directions: board.directions }, asked)).toBeUndefined();
    expect(chosenAnswer(undefined, asked)).toBeUndefined();
    // one matching name is not a card about the directions
    expect(chosenAnswer(board, ["只展赢家的博物馆", "先不做"])).toBeUndefined();
  });
});

describe("对话在不在等用户回答", () => {
  it("waits on an open card, a running AI; not on a direction card the board already answered", () => {
    expect(chatWaits([card(asked)], false, { directions: board.directions })).toBe(true);
    expect(chatWaits([card(asked)], false, board)).toBe(false);
    expect(chatWaits([card(["生成成品", "我说要改哪儿"])], false, board)).toBe(true);
    expect(chatWaits([card(asked), { id: "u", role: "user", text: "返航机库", at }], false)).toBe(false);
    expect(chatWaits([card(asked, "auto")], false)).toBe(false);
    expect(chatWaits([], true)).toBe(true);
  });
});

describe("对话里刚选了、AI 还没接手", () => {
  it("finds the direction named in the user's last words while the AI runs", () => {
    const b = { directions: board.directions } as Parameters<typeof pickedInChat>[2];
    const chat: ChatMessage[] = [card(asked), { id: "u", role: "user", text: "只展赢家的博物馆", at }, { id: "p", role: "assistant", text: "", at, pending: true }];
    expect(pickedInChat(chat, true, b)).toBe(2);
    expect(pickedInChat(chat, false, b)).toBeUndefined();
    expect(pickedInChat([...chat.slice(0, 1), { id: "u", role: "user", text: "都不要", at }], true, b)).toBeUndefined();
  });

  it("says the pick in words the card can find", () => {
    const b = { directions: board.directions } as Parameters<typeof chooseWords>[0];
    expect(chooseWords(b, 2)).toBe("用第 3 个方向「只展赢家的博物馆」");
    expect(chosenAnswer(board, asked) && chooseWords(b, 2).includes(chosenAnswer(board, asked)!)).toBe(true);
  });
});
