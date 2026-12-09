/**
 * Languages and the markets they are spoken in: one language for one region (en-US, es-MX…), with its name, script
 * and writing direction. Shared data: 多语言台 translates and dubs into these markets, and the voice hub
 * (src/web/voices/langs.ts) picks a voice for each of them.
 */

export interface Market {
  /** BCP 47 locale, also used in file names */
  code: string;
  /** language name in Chinese */
  name: string;
  region: string;
  /** the language's own name */
  native: string;
  group: "欧美" | "亚洲" | "中东";
  flag: string;
  rtl?: boolean;
  /** script class used by the line-length estimate */
  script: "latin" | "cjk" | "indic" | "thai" | "arabic" | "cyrillic";
  /** a short product sentence, shown on the style frame before any translation exists */
  sample: string;
}

export const MARKETS: readonly Market[] = [
  { code: "en-US", name: "英语", region: "美国", native: "English", group: "欧美", flag: "🇺🇸", script: "latin", sample: "Smooth writing, quick-drying ink, 0.5 mm tip." },
  { code: "es-MX", name: "西班牙语", region: "墨西哥", native: "Español", group: "欧美", flag: "🇲🇽", script: "latin", sample: "Escritura suave y tinta de secado rápido." },
  { code: "pt-BR", name: "葡萄牙语", region: "巴西", native: "Português", group: "欧美", flag: "🇧🇷", script: "latin", sample: "Escrita macia e tinta de secagem rápida." },
  { code: "fr-FR", name: "法语", region: "法国", native: "Français", group: "欧美", flag: "🇫🇷", script: "latin", sample: "Une écriture fluide et une encre à séchage rapide." },
  { code: "de-DE", name: "德语", region: "德国", native: "Deutsch", group: "欧美", flag: "🇩🇪", script: "latin", sample: "Geschmeidiges Schreiben und schnell trocknende Tinte." },
  { code: "it-IT", name: "意大利语", region: "意大利", native: "Italiano", group: "欧美", flag: "🇮🇹", script: "latin", sample: "Scrittura fluida e inchiostro ad asciugatura rapida." },
  { code: "pl-PL", name: "波兰语", region: "波兰", native: "Polski", group: "欧美", flag: "🇵🇱", script: "latin", sample: "Płynne pisanie i szybkoschnący tusz." },
  { code: "ru-RU", name: "俄语", region: "俄语市场", native: "Русский", group: "欧美", flag: "🇷🇺", script: "cyrillic", sample: "Мягкое письмо и быстросохнущие чернила." },
  { code: "ja-JP", name: "日语", region: "日本", native: "日本語", group: "亚洲", flag: "🇯🇵", script: "cjk", sample: "なめらかな書き心地、速乾インク。" },
  { code: "ko-KR", name: "韩语", region: "韩国", native: "한국어", group: "亚洲", flag: "🇰🇷", script: "cjk", sample: "부드러운 필기감, 빠르게 마르는 잉크." },
  { code: "id-ID", name: "印尼语", region: "印度尼西亚", native: "Bahasa Indonesia", group: "亚洲", flag: "🇮🇩", script: "latin", sample: "Tulisan halus dan tinta cepat kering." },
  { code: "ms-MY", name: "马来语", region: "马来西亚", native: "Bahasa Melayu", group: "亚洲", flag: "🇲🇾", script: "latin", sample: "Tulisan lancar dan dakwat cepat kering." },
  { code: "th-TH", name: "泰语", region: "泰国", native: "ไทย", group: "亚洲", flag: "🇹🇭", script: "thai", sample: "เขียนลื่น หมึกแห้งเร็ว" },
  { code: "vi-VN", name: "越南语", region: "越南", native: "Tiếng Việt", group: "亚洲", flag: "🇻🇳", script: "latin", sample: "Viết êm tay, mực khô nhanh." },
  { code: "hi-IN", name: "印地语", region: "印度", native: "हिन्दी", group: "亚洲", flag: "🇮🇳", script: "indic", sample: "स्मूद लिखावट और जल्दी सूखने वाली स्याही।" },
  { code: "ar-SA", name: "阿拉伯语", region: "沙特 / 海湾", native: "العربية", group: "中东", flag: "🇸🇦", rtl: true, script: "arabic", sample: "كتابة سلسة وحبر سريع الجفاف، رأس 0.5 mm." },
  { code: "tr-TR", name: "土耳其语", region: "土耳其", native: "Türkçe", group: "中东", flag: "🇹🇷", script: "latin", sample: "Akıcı yazım ve hızlı kuruyan mürekkep." },
  { code: "ur-PK", name: "乌尔都语", region: "巴基斯坦", native: "اردو", group: "中东", flag: "🇵🇰", rtl: true, script: "arabic", sample: "ہموار لکھائی اور جلد خشک ہونے والی سیاہی۔" },
];

export const MARKET_CODES = MARKETS.map((m) => m.code);

export function market(code: string): Market {
  const m = MARKETS.find((x) => x.code === code);
  if (!m) throw new Error(`不支持的目标市场：${code}`);
  return m;
}

/** Base language (`ar` for `ar-SA`): the key the shared caption renderer understands (RTL, Arabic font). */
export const baseLang = (code: string) => code.split("-")[0]!.toLowerCase();

/** Spoken languages the local recogniser accepts for the source video. */
export const SOURCE_LANGS: ReadonlyArray<{ code: string; name: string }> = [
  { code: "zh", name: "中文（普通话）" },
  { code: "en", name: "英语" },
  { code: "ja", name: "日语" },
  { code: "ko", name: "韩语" },
  { code: "es", name: "西班牙语" },
  { code: "fr", name: "法语" },
  { code: "de", name: "德语" },
  { code: "pt", name: "葡萄牙语" },
  { code: "ar", name: "阿拉伯语" },
];
