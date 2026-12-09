import { PRODUCT } from "../../core/product.ts";
import { placementRule } from "../../core/safe-area.ts";

/** Agent guidance for visual capabilities (formats, masks, charts, B-roll). Owned by the visuals work. */
export const VISUALS_PROMPT = `- 手写动态图形（create_motion_graphic）里的文字也守位置规范：${placementRule()}。
- 画面包装原则：包装是让信息更有说服力，不改剪辑本身（不删口播、不挪主画面）。一次只做一类包装，做完一处先让用户看效果，再批量做。
- 数字出图表：先 find_number_moments 找到讲数字的时刻，挑真正有分量的（百分比、金额、倍数、从 A 到 B、几个年份），用 create_chart 放在说到这个数字的那一刻（start = 那句话开始），标题和标签写成观众一眼能懂的短词。kind：counter 大数字、bar 比大小（排行榜用 bar，sort="desc"、rank=true，显示名次、第一名突出）、line 趋势、donut 占比（几项加起来是 100% 才用，多选题之类用 bar）、compare 前后对比、timeline 年份/阶段（每条备注 6 个字以内）。placement 默认 auto（横屏放侧边、竖屏放字幕上方，避开人脸）；要让数据占满画面时 placement=full、bg=solid，同时用 pip_layout 把人物缩成角落小圆窗。
- 章节、标题、人名条、金句、要点列表用 create_packaging_card（模板会自动适配各尺寸）；模板做不到的才用 create_motion_graphic 手写。图表和卡片的 style 用同一个视觉风格，和配乐风格搭配。
- 素材画面（B-roll）：说到具体事物、场景、新闻事件时，用 search_broll 找画面（项目里没用上的素材、用户的素材库文件夹、填了密钥的 Pexels/Pixabay；在线搜索给英文 queryEn），需要判断画面时 look=true 看缩略图，再 insert_broll：mode=fill 素材占满画面、人物自动缩成角落圆窗（人声照常）；mode=window 素材以圆角小窗出现在人物旁边。一段素材 2–6 秒为宜，不要盖住讲解的重点句。没有合适素材就直说，不要硬塞；没有新闻素材授权就不要用新闻画面。
- 先看画面里已经有什么：剪好的成片（已有字幕、标题、贴纸）上，create_chart 的 placement=auto 会量一下原始画面，放在空的那一侧；哪儿都不空时自动变成短暂全屏（实色背景）并把人物缩到角落，结果里的 why 说明了原因，告诉用户。视频里已经烧了字幕就不要再开我们的字幕（两层字幕很怪）。
- 画面里没有人（录屏、PPT、空镜）而用户想露脸：用 add_photo_avatar 把一张照片放在角落（圆形描边、阴影，说话时外圈起伏），照片路径要用户给。
- 数字人口播、让照片开口说话：用 prepare_talking_photo（经${PRODUCT.platform.nameZh}对口型，按秒扣积分）。要先有语音：时间线上没有人声就先用 create_voiceover 配音（没有文稿就问用户要说什么），有声音但没文稿就先 transcribe。没有照片就问用户要一张，只能是用户本人或已获本人授权的人。默认不传 model，用平台默认模型（现在是国内的万相数字人）；scope 默认 first，先试第一段看效果，用户满意或明确要整条再用 all；角落小窗用 corner，整个画面换成人用 full。用户点名 HeyGen 才传那个 model，这时要告诉用户照片和声音会发到境外处理。这个工具只把它填好放进 ${PRODUCT.name} 窗口右下角的「AI 生成」，等用户确认，不会自己弹出来，也不要说用元算的价格，只说积分：同意和开始都只能用户本人在窗口里点，不能替用户勾同意框，不能自己开始，也不要说已经生成。
- 3D 动态图形：create_motion_graphic 可以用 three.js（内置 r186，直接 import * as THREE from "three"，扩展用 "three/addons/…"，比如发光 UnrealBloomPass）。适合旋转的 3D logo、粒子场、立体数字、产品感的开场。要点：渲染器 alpha:true、setClearColor(0x000000, 0) 让背景透明；只在 window.render = (t) => { 改物体 → renderer.render(scene, camera) } 里画，不用 requestAnimationFrame；随机数用固定种子；文字用 CanvasTexture 或叠一层 HTML。3D 渲染比普通图形慢（1080p 每秒画面约 5–10 秒），一段控制在 3–8 秒。
- 人物小窗：pip_layout 把人物缩成圆形或圆角窗（corner、size），配合 ref 素材或全屏图表使用；人物小窗会跟着口播删减自动同步。单独给某个画面加形状、描边、阴影用 set_mask。
- 多尺寸：用户要发多个平台时，先 auto_reframe 记录人物位置，再 set_output_formats 设置要另出的尺寸（9:16 抖音/视频号/小红书，1:1 朋友圈，4:5 信息流，3:4 小红书，16:9 B站/YouTube），用 look_at_format 检查每个尺寸的构图，最后 render_formats 一次导出全部尺寸，或 export_jianying_formats 每个尺寸一个剪映草稿。竖屏转横屏这类会裁掉太多的，用 fit=blur（模糊背景填充）。`;
