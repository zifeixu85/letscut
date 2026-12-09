import { useEditor } from "../lib/store.ts";
import { toChat } from "../generate/chat.ts";
import { chatWaits, chosenAnswer } from "./chat-answer.ts";

/**
 * 分镜看法和左边对话是同一件事的两头（在哪边选都算选了，另一边马上跟着变）。
 * 右边点了「用这个」「换三个」「生成成品」，事情马上开始做；对话里正等着用户回答（AI 刚给了选项）或 AI 正在说话时，
 * 再往对话里发一句同样的话：那张卡就算答过、收起来，AI 照常调同一个工具，服务那边接上已经在做的那件，不重做。
 * 对话里没在等、也没在说话时不发，免得多跑一轮。
 */

/** 给对话的选项卡用：这张卡分镜已经替用户答了吗（读编辑器里的项目，跟着撤销、别处的修改变） */
export function useChosenAnswer(labels: readonly string[]): string | undefined {
  const storyboard = useEditor((s) => s.project?.storyboard);
  return chosenAnswer(storyboard, labels);
}

/**
 * 右边点之前先看对话在不在等（点了以后分镜一变，问方向的卡就算答过了，再看就晚了）；事情做成了再照这个说一句。
 * 对话不在等、也没在说话时，返回的函数什么都不做。
 */
export function chatTeller(): (text: string) => void {
  const s = useEditor.getState();
  const waits = chatWaits(s.chat, s.chatRunning, s.project?.storyboard);
  return (text) => { if (waits) toChat("send", text); };
}

export { chooseWords, pickedInChat } from "./chat-answer.ts";
