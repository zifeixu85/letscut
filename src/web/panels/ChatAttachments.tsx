import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { Modal } from "../components/Modal.tsx";
import { api, type ChatAttachment } from "../lib/api.ts";
import { bytes, errText } from "../lib/format.ts";

/** Files per message (the server enforces the same). */
const MAX_FILES = 10;
/** Files the browser can upload; larger media is attached in place by its path. */
const MAX_UPLOAD = 300 * 1024 * 1024;
const MEDIA = /\.(mp4|m4v|mov|webm|mkv|avi|mts|mp3|wav|m4a|aac|ogg|flac|aiff?)$/i;
const IMAGE = /\.(png|jpe?g|webp|gif|heic|heif|bmp|tiff?)$/i;

export interface PendingFile {
  key: string;
  name: string;
  size: number;
  status: "uploading" | "ready" | "error";
  /** a local preview while the image uploads */
  preview?: string;
  att?: ChatAttachment;
  error?: string;
}

const kindOf = (name: string): ChatAttachment["kind"] => (IMAGE.test(name) ? "image" : MEDIA.test(name) ? (/\.(mp3|wav|m4a|aac|ogg|flac|aiff?)$/i.test(name) ? "audio" : "video") : "file");

let seq = 0;

/** Where a file is on this Mac: the desktop shell knows; in a browser the server looks it up by name, size and date. */
async function pathOf(file: File): Promise<string | null> {
  try { const p = window.aicutDesktop?.pathForFile?.(file); if (p) return p; } catch { /* not in the desktop app */ }
  if (file.size <= MAX_UPLOAD) return null;
  const found = await api.locateFiles([{ name: file.name, size: file.size, modified: file.lastModified }]).catch(() => null);
  return found?.paths[0] ?? null;
}

/** Files waiting to go out with the next message. */
export function useAttachments(projectId: string, onError: (text: string) => void) {
  const [items, setItems] = useState<PendingFile[]>([]);
  const live = useRef(items);
  live.current = items;

  useEffect(() => () => { for (const it of live.current) if (it.preview) URL.revokeObjectURL(it.preview); }, []);

  const patch = (key: string, p: Partial<PendingFile>) => setItems((list) => list.map((it) => (it.key === key ? { ...it, ...p } : it)));

  const add = useCallback((files: File[]) => {
    const room = MAX_FILES - live.current.length;
    if (files.length > room) onError(t("editor.chat.attach.max", { n: MAX_FILES }));
    for (const file of files.slice(0, Math.max(0, room))) {
      const key = `p${++seq}`;
      const preview = kindOf(file.name) === "image" || file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      // pasted screenshots arrive as "image.png": give each its own name
      const name = file.name && file.name !== "image.png" ? file.name : t("editor.chat.attach.shot", { time: new Date().toLocaleTimeString("zh-CN", { hour12: false }).replace(/:/g, "") });
      setItems((list) => [...list, { key, name, size: file.size, status: "uploading", preview }]);
      void (async () => {
        try {
          const path = await pathOf(file);
          if (!path && file.size > MAX_UPLOAD) throw new Error(t("editor.chat.attach.tooBig"));
          const att = path ? await api.chatLink(projectId, path) : await api.chatUpload(projectId, name === file.name ? file : new File([file], name, { type: file.type }));
          patch(key, { status: "ready", att, name: att.name });
        } catch (e) {
          patch(key, { status: "error", error: errText(e) });
          onError(t("editor.chat.labelAndNote", { label: name, note: errText(e) }));
        }
      })();
    }
  }, [projectId, onError]);

  const remove = (key: string) => setItems((list) => {
    const it = list.find((x) => x.key === key);
    if (it?.preview) URL.revokeObjectURL(it.preview);
    return list.filter((x) => x.key !== key);
  });

  /** Take the ready files for sending (the tray empties); `restore` puts them back if sending fails. */
  const take = () => {
    const ready = live.current.filter((it) => it.status === "ready");
    setItems([]);
    return ready;
  };
  const restore = (back: PendingFile[]) => setItems((list) => [...back, ...list]);
  /** Files of a queued message moved back into the composer. */
  const restoreSent = (atts: ChatAttachment[]) => setItems((list) => [...list, ...atts.map((att) => ({ key: `p${++seq}`, name: att.name, size: att.size, status: "ready" as const, att }))]);

  return { items, add, remove, take, restore, restoreSent, busy: items.some((it) => it.status === "uploading"), ready: items.filter((it) => it.status === "ready") };
}

function FileIcon({ kind, size = 14 }: { kind: ChatAttachment["kind"]; size?: number }) {
  return kind === "image" ? <I.image size={size} /> : kind === "video" ? <I.film size={size} /> : kind === "audio" ? <I.music size={size} /> : <I.file size={size} />;
}

/** The files above the message box, before sending. */
export function AttachTray({ projectId, items, onRemove }: { projectId: string; items: PendingFile[]; onRemove: (key: string) => void }) {
  if (!items.length) return null;
  return (
    <ul className="attach-tray" aria-label={t("editor.chat.attach.trayLabel")}>
      {items.map((it) => {
        const kind = it.att?.kind ?? kindOf(it.name);
        const thumb = kind === "image" ? it.preview ?? (it.att ? api.chatFileUrl(projectId, it.att.id) : undefined) : undefined;
        return (
          <li key={it.key} className={`attach ${thumb ? "thumb" : "chip"} ${it.status}`} data-user-content title={it.error ?? t("editor.chat.attach.fileTip", { name: it.name, size: bytes(it.size), linked: Boolean(it.att?.linked) })}>
            {thumb ? <img src={thumb} alt={it.name} /> : <><FileIcon kind={kind} /><span className="attach-name">{it.name}</span><em>{bytes(it.size)}</em></>}
            {it.status === "uploading" && <i className="spin" aria-label={t("editor.chat.attach.uploading")} />}
            {it.status === "error" && <b className="attach-err" aria-label={t("editor.chat.attach.failedLabel")}>!</b>}
            <button className="attach-x" aria-label={t("editor.chat.attach.remove", { name: it.name })} onClick={() => onRemove(it.key)}><I.close size={11} /></button>
          </li>
        );
      })}
    </ul>
  );
}

/** Files shown in a sent message; images open larger on click. */
export function MessageAttachments({ projectId, list }: { projectId: string; list: ChatAttachment[] }) {
  const [open, setOpen] = useState<ChatAttachment | null>(null);
  const images = list.filter((a) => a.kind === "image");
  const files = list.filter((a) => a.kind !== "image");
  return (
    <div className="msg-files">
      {images.length > 0 && (
        <div className={`msg-images n${Math.min(images.length, 3)}`}>
          {images.map((a) => <button key={a.id} className="msg-image" data-user-content title={t("editor.chat.attach.imageTip", { name: a.name })} onClick={() => setOpen(a)}><img src={api.chatFileUrl(projectId, a.id)} alt={a.name} loading="lazy" /></button>)}
        </div>
      )}
      {files.map((a) => (
        <div key={a.id} className="msg-file" data-user-content title={a.linked ? t("editor.chat.attach.linkedTip", { path: a.path }) : a.name}>
          <FileIcon kind={a.kind} size={15} /><span className="attach-name">{a.name}</span><em>{bytes(a.size)}</em>
        </div>
      ))}
      {/* rendered at the top of the page: the chat list scrolls and clips */}
      {open && createPortal(
        <Modal title={open.name} onClose={() => setOpen(null)} width={960}>
          <img className="msg-image-full" src={api.chatFileUrl(projectId, open.id)} alt={open.name} />
        </Modal>,
        document.body,
      )}
    </div>
  );
}

/** Drag files onto the chat to attach them (instead of importing them into the project). */
export function useChatDrop(onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const has = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  // events stop here so the editor's own "drop to import" does not take them
  const props = {
    onDragEnter: (e: React.DragEvent) => { if (!has(e)) return; e.stopPropagation(); depth.current++; setOver(true); },
    onDragOver: (e: React.DragEvent) => { if (!has(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "copy"; },
    onDragLeave: (e: React.DragEvent) => { if (!has(e)) return; e.stopPropagation(); depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false); },
    onDrop: (e: React.DragEvent) => { if (!has(e)) return; e.preventDefault(); e.stopPropagation(); depth.current = 0; setOver(false); onFiles(Array.from(e.dataTransfer.files)); },
  };
  return { over, props };
}
