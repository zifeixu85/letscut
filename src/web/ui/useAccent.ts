import { useEffect, useState } from "react";
import { accentPref, onAccentChange, type AccentPref } from "./accent.ts";

/** the current 主题色 setting, updated when 设置 › 外观 changes it */
export function useAccentPref(): AccentPref {
  const [pref, setPref] = useState(accentPref);
  useEffect(() => onAccentChange(setPref), []);
  return pref;
}
