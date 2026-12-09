# 随应用带的字体

都是 SIL Open Font License 1.1：可以随软件分发、免费商用；不能单独卖字体，改了字形要换名字。每个字体的许可原文是同目录的 `OFL-<名字>.txt`，随安装包一起带。

| 文件 | 字体 | 来源 |
|---|---|---|
| NotoSansArabic-Regular / Bold.ttf | Noto Sans Arabic | Google Fonts |
| NotoSans-Variable.ttf | Noto Sans（拉丁、西里尔、希腊、越南语） | github.com/google/fonts `ofl/notosans`，2026-11-12 |
| Inter-Variable.ttf | Inter | `ofl/inter` |
| Montserrat-Variable.ttf | Montserrat | `ofl/montserrat` |
| Anton-Regular.ttf | Anton | `ofl/anton` |
| BebasNeue-Regular.ttf | Bebas Neue（只有大写） | `ofl/bebasneue` |
| Nunito-Variable.ttf | Nunito | `ofl/nunito` |
| PlayfairDisplay-Variable.ttf | Playfair Display | `ofl/playfairdisplay` |
| EBGaramond-Variable.ttf | EB Garamond | `ofl/ebgaramond` |
| Caveat-Variable.ttf | Caveat | `ofl/caveat` |

- 带 `-Variable` 的是可变字体（一个文件里有各种粗细），只带了正体，没带斜体。
- 网页预览和离屏渲染用的是 `@fontsource*` 包里的同名字体（package.json），这里的 TTF 给剪映草稿和不走网页的地方用。
- 思源黑体、思源宋体只有 `@fontsource-variable` 的包，没有放 TTF。
- 加新字体：先确认许可是 OFL / Apache 这一类，把许可原文一起放进来，在上表登记来源和日期。日、韩、泰、印地这类体积大的不放这里，做成设置里的下载包（2026-11-12 定）。
