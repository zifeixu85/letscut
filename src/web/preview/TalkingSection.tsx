import type { Asset, Clip } from "../../core/model.ts";
import { TALK_TAG } from "../../core/visuals/talking.ts";
import { useEditor } from "../lib/store.ts";
import { talkMenu } from "./talkMenu.tsx";
import { V } from "./vicons.tsx";
import { t as tr } from "../../core/i18n/index.ts";

/** The inspector's 「数字人」 block for a talking clip: which model made it, and the way back to the task. */
export function TalkingSection({ clip, asset }: { clip: Clip; asset: Asset }) {
  const project = useEditor((s) => s.project)!;
  const model = asset.tags.find((t) => t !== TALK_TAG);
  return (
    <section className="vz-talk-sec" aria-label={tr("editor.talk.digital")}>
      <h4><V.sparkle size={13} />{tr("editor.talk.digital")}{model && <small>{model}</small>}</h4>
      <div>
        {talkMenu(project, clip).map((it) => <button key={it.label} type="button" className="btn sm ghost" onClick={it.onSelect}>{it.label.replace("…", "")}</button>)}
      </div>
    </section>
  );
}
