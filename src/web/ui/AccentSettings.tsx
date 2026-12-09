import { useEffect, useState } from "react";
import { WORKBENCHES } from "../../workbenches/registry.ts";
import { ACCENTS, accentFor, applyAccent, readAccentPref, type AccentId, type AccentPref } from "./accent.ts";
import "./ui.css";
import { t } from "../../core/i18n/index.ts";
import { wbText } from "../lib/wb-text.ts";

/**
 * 设置 › 外观 › 主题色（设计稿第四节）：
 * 「各工作台用各自的颜色」时每个工作台一行，点色点就换，带小点的是默认色；「全部统一」时只挑一个，工作台那几行变灰。
 * 改了马上生效（根节点和工作台外框跟着变），同时存进设置。
 */

/** the workbenches with a colour of their own: 分镜台 is a view inside the editor now */
const ROWS = WORKBENCHES.filter((w) => w.id !== "storyboard");
const EDITOR_DEFAULT: AccentId = WORKBENCHES.find((w) => w.id === "editor")?.color ?? "tangerine";

interface Props {
  /** settings.accent as the server gave it (undefined until loaded, or on a server without the field yet) */
  value: unknown;
  onSave: (pref: AccentPref) => Promise<unknown> | void;
}

function Swatches({ picked, def, onPick, label, disabled }: { picked: AccentId; def?: AccentId; onPick: (c: AccentId) => void; label: string; disabled?: boolean }) {
  return (
    <span className="ui-swatches" role="radiogroup" aria-label={label}>
      {ACCENTS.map((a) => (
        <button key={a.id} type="button" role="radio" aria-checked={picked === a.id} disabled={disabled}
          className={`ui-swatch${picked === a.id ? " on" : ""}${def === a.id ? " def" : ""}`} data-accent={a.id}
          title={`${t(`look.color.${a.id}`)}${def === a.id ? t("common.default") : ""}`} onClick={() => onPick(a.id)} />
      ))}
    </span>
  );
}

export function AccentSettings({ value, onSave }: Props) {
  const [pref, setPref] = useState<AccentPref>(() => readAccentPref(value));
  // follow what the server says once it says something
  useEffect(() => { if (value !== undefined) setPref(readAccentPref(value)); }, [value]);
  const change = (next: AccentPref) => {
    setPref(next);
    applyAccent(next, EDITOR_DEFAULT);
    void onSave(next);
  };
  const one = pref.mode === "one";
  return (
    <div className="ui-accent-set">
      <h3>{t("look.accent")}</h3>
      <div className="seg" role="radiogroup" aria-label={t("look.accent")}>
        <button role="radio" aria-checked={!one} className={one ? "" : "on"} onClick={() => change({ ...pref, mode: "each" })}>{t("look.accentEach")}</button>
        <button role="radio" aria-checked={one} className={one ? "on" : ""} onClick={() => change({ ...pref, mode: "one" })}>{t("look.accentOne")}</button>
      </div>
      <p className="muted small">{t("look.accentHint")}</p>
      {one && (
        <div className="ui-accent-row">
          <span>{t("look.accentUse")}</span>
          <Swatches label={t("look.accentUseLabel")} picked={pref.color} onPick={(c) => change({ ...pref, color: c })} />
        </div>
      )}
      <div className={`ui-accent-rows${one ? " off" : ""}`}>
        {ROWS.map((w) => (
          <div key={w.id} className="ui-accent-row">
            <span>{wbText(w, "name")}</span>
            <Swatches label={t("look.accentOf", { name: wbText(w, "name") })} disabled={one} def={w.color} picked={accentFor(w.id, w.color, pref)}
              onPick={(c) => change({ ...pref, per: { ...pref.per, [w.id]: c === w.color ? undefined : c } })} />
          </div>
        ))}
      </div>
    </div>
  );
}
