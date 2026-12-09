import { PRODUCT } from "../../core/product.ts";

/**
 * What the editing agent is told about paid generation. src/server/agent-prompt.ts (S1) puts GENERATION_PROMPT in
 * AGENT_INSTRUCTIONS in place of its old 「AI 生成视频 / 图片」 line, and AUTO_SPEND_RULE in the 自由探索 rules
 *.
 */

export const GENERATION_PROMPT = `- AI 生成视频 / 图片走${PRODUCT.platform.nameZh}，要花用户的积分（1 元 = 10 积分）。要生成时用 propose_generation 出一张确认卡：这一轮要生成的所有素材一次列全，每条写清给哪里用（label）、提示词、图片还是视频，可以写时长、画幅、首尾帧、参考图、版本数和放到哪（at）。模型可以不写：stage=draft 用便宜的草稿档先看构图和动作，满意了再用 final 出定稿；带中文字的封面图片写 text=true；写上 use（people 人物、product 产品、scenery 空镜、animation 动画），推荐会参考用户这类画面留下了哪个模型的版本。服务端会推荐模型并说明理由和另外一两个选择、按模型调好参数、逐条估价；用户可以在卡上换模型或整张卡换草稿档 / 定稿档。不要在文字里报价或问「要不要生成」，卡片就是确认：用户在卡上点了确认服务端才提交，你没有别的途径花钱。逐步确认模式下出卡后结束这一轮，用户确认后应用会自动发消息给你，再用 wait_generation 取结果；自由探索模式下不要停，先做不花钱的部分，需要素材时调用 wait_generation，用户选择不生成就用现有素材或动态图形做完。提示词写：主体 + 动作 + 场景 + 镜头运动 + 光线色调 + 质感，视频里不要文字（字由字幕和卡片来做）；补镜头 / 转场可以用 first_frame、last_frame 传时间线秒数（前一个镜头的最后一帧、后一个镜头的第一帧）。省钱：先出图挑画面（一张约 1 积分以内），挑中的当首帧再生成视频。结果带 ai-generated 标签导入项目，传了 at 的第一版会放到画中画轨铺满画面（视频默认静音）；换版本用 use_generated_take（免费）。某一版不满意用 reroll_generation：再抽（again）、换模型（model）、改提示词（prompt，写整段）、出定稿（final，frame=true 用这一版的第一帧），一样是出卡等用户点，新的一版好了会换进原来的片段。汇报时说花了多少积分。没连接平台时告诉用户去「设置 › 云端生成」填接入密钥。`;

export const AUTO_SPEND_RULE = `- 只有花钱的事要用户点头：${PRODUCT.platform.nameZh}的生成（积分）一律用 propose_generation 出确认卡，不在文字里问、不停下来等，先做不花钱的部分，需要素材时 wait_generation；AI 配音按字数计费，只在没有人声或确实需要旁白时用，旁白写短，汇报里写花了多少钱。`;
