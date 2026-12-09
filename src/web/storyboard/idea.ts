/** 用户的想法：题目和原话合在一起时，去掉被另一句包含的那句（「幸存者偏差」+「讲讲幸存者偏差，1 分钟左右」只留后一句） */
export function ideaOf(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.filter((l, i) => !lines.some((o, j) => j !== i && o.length > l.length && o.includes(l))).join("；");
}
