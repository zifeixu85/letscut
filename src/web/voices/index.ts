/**
 * 配音中心's page pieces, for 设置 › 配音 and every workbench that picks a voice:
 *
 * - `<VoiceHub defaults onDefault ownService onOwnService onSetup />` — the whole hub, for 设置 › 配音.
 * - `<VoiceHubExtras.Provider>` around that dialog — what a workbench adds while it opens it (多语言台's languages and
 *   video cuts).
 * - `<VoicePicker value onChange lang? emptyLabel? />` — pick any voice; the value is a `speak()` id
 *   (`clone:<profile>`, a Mac voice name, `platform:<model>::<voice>`), ready for `create_voiceover`'s `voice`.
 * - `speakId` / `refOf` — between a `speak()` id and the hub's { provider, voiceId }.
 * - `withDefault(defaults, lang, id)` — the default voices with one language's changed, for saving `onDefault`.
 */

export { refOf, speakId, type VoiceInfo, type VoiceRef } from "./api.ts";
export { withDefault } from "./catalog.ts";
export { CHINESE, FOREIGN, langLabel, VOICE_LANGS } from "./langs.ts";
export { forgetVoices, useVoiceLibrary } from "./library.ts";
export { VoiceHub, VoiceHubExtras, type VoiceHubProps, type VoiceHubTab } from "./VoiceHub.tsx";
export { playVoice, VoicePicker, type VoicePickerProps } from "./VoicePicker.tsx";
