import type { MenuEntry } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { Upload } from "./CanvasTools.tsx";
import { GEN_KINDS, kindCost, type GenKind } from "./GenBar.tsx";
import { t } from "../../core/i18n/index.ts";

/**
 * 在画布空白处新建（双击空白处，或右键，从空的去新建素材；和 TapNow 一样）：
 * 生成的四种和卡片加号那份菜单同一个写法（种类、花积分还是只花 token），然后是写字、上传、粘贴。
 * 双击空白、右键空白、按 N 都是这一份；东西都放在点的那个位置。
 */

export const NEW_KEY = "n";

export interface NewActions {
  onGen: (kind: GenKind) => void;
  onText: () => void;
  onUpload: () => void;
  onPaste: () => void;
}

export function newMenuItems(a: NewActions): MenuEntry[] {
  return [
    ...GEN_KINDS.map((k): MenuEntry => {
      const Icon = I[k.icon];
      return { label: t("canvas.generateKind", { kind: k.name }), icon: <Icon size={15} />, hint: kindCost(k), onSelect: () => a.onGen(k.kind) };
    }),
    "divider",
    { label: t("canvas.writeText"), icon: <I.text size={15} />, hint: "T", onSelect: a.onText },
    { label: t("canvas.uploadMenu"), icon: <Upload />, onSelect: a.onUpload },
    { label: t("canvas.paste"), icon: <I.clip size={15} />, hint: "⌘V", onSelect: a.onPaste },
  ];
}
