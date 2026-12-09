/**
 * What to read aloud when recording a voice to clone (Chinese and English, in the style of a product
 * video). A cloned voice sounds most natural in the language of its recording, so a voice for English videos is
 * recorded in English; for a language the speaker cannot read (Arabic, Thai…) the English take is used. Each text
 * runs about 1.5–2 minutes and mixes questions, exclamations, numbers, short and long sentences, so the clone hears
 * the speaker's whole range.
 */

export interface ReadAloud { lang: "zh" | "en"; name: string; text: string }

export const READ_ALOUD: readonly ReadAloud[] = [
  {
    lang: "zh",
    name: "中文",
    text: `大家好，欢迎来到我们的直播间！今天给大家带来的，是一款我自己用了三个月的保温杯。

先说结论：真的好用。为什么这么说？我们一起来看细节。

杯身是三一六不锈钢，拿在手里有分量，但不会累。早上七点倒进去的开水，到晚上六点，还是烫嘴的。你说，这是不是有点夸张？

再看杯盖。轻轻一按，就打开了，单手就能喝，开车、骑车都方便。而且它不漏水——我把它倒过来，摇一摇，一滴都没有。

很多朋友问我：颜色怎么选？我的建议是，上班选雾灰色，耐脏、低调；送人选奶油白，干净、好看。

容量有两种：五百毫升，适合随身带；七百五十毫升，适合放在办公桌上，一天喝够八杯水，一点都不难。

价格方面，今天在直播间下单，第二件半价，还送一个替换杯盖。

最后提醒大家几件小事：第一次用之前，用温水洗一遍；不要装碳酸饮料；也不要放进微波炉。

好了，还有什么问题，欢迎在评论区留言，我一个一个回答。喜欢的话点个关注，我们下次见！`,
  },
  {
    lang: "en",
    name: "English",
    text: `Hi everyone, and welcome back! Today I want to show you something I've used every single day for the last three months: this insulated bottle.

Let's start with the big question. Does it really keep drinks hot? I filled it with boiling water at seven in the morning, and at six in the evening... it was still too hot to sip. Honestly, I was surprised.

Now, look at the lid. One press, and it opens. You can drink with one hand, so it's perfect for driving, cycling, or a busy day at your desk. And it doesn't leak. Watch this: I turn it upside down, I shake it — not a single drop!

The body is food-grade stainless steel. It feels solid in your hand, but it isn't heavy.

A lot of you have asked me which color to choose. Here's my advice: for work, go with stone gray. It's simple, and it hides scratches. As a gift? Pick the cream white. It looks clean and elegant.

There are two sizes. The small one holds about seventeen ounces, so it fits in your bag. The large one holds twenty-five ounces — enough to keep you going all afternoon.

A few quick tips before you use it: rinse it with warm water first, don't fill it with soda, and please, never put it in the microwave.

And here's the best part: order today, and your second bottle is half price.

Any questions? Leave them in the comments, and I'll answer every single one. Thanks for watching, and see you next time!`,
  },
];

/** How to record well, shown above the text. */
export const RECORDING_TIPS = ["找安静的房间，关掉风扇、空调和背景音乐", "嘴离麦克风一拳左右", "用平时拍视频的语气读，不用刻意字正腔圆", "读错了不用停，接着往下读", "1–2 分钟最好，至少 30 秒"] as const;
