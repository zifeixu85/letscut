/**
 * What the server says when something fails (docs/requests/app-error.md). The key is also the `code` a response
 * carries; a workbench's own errors live in its own area (`clips.errors.*`), these are the shared ones.
 */
export const errors = {
  /** anything not foreseen: the ref is in the server log next to the full stack */
  internal: (p: { ref: string }) => `出了内部错误（编号 ${p.ref}）`,
  /** the request's body or parameters did not have the expected shape; nothing was done */
  badRequest: "这次的请求内容不对，没有执行",
  /** a program the app runs (FFmpeg, FFprobe…) ended with an error; what it said is only in the log */
  programFailed: (p: { program: string; code: number }) => `${p.program} 没有正常结束（退出码 ${p.code}）`,
  /** a program printed more than run() keeps (process.ts STDOUT_LIMIT): it was stopped */
  outputTooLarge: (p: { program: string }) => `${p.program} 输出的内容太多，已经停下`,
  diskFull: "磁盘空间不够了，清出一些空间后再试",
  /** a write that did not come from the app's own pages (no x-aicut-client header) */
  notFromApp: "这个请求不是从应用里发出的，没有执行",
  /** something asked for by id that is not there (a library item, a media file) */
  notFound: "要找的东西已经不在了",
  fileMissing: "这个文件已经不在了",
  /** a path a request named that is not on this computer (Windows: a network share or a relative path; base/request-path.ts) */
  notOnThisComputer: "这个路径不是这台电脑上的文件：网络共享和相对路径都不行，先把文件放到本机，再用它的完整路径",
  projectMissing: "这个项目已经不在了",
  projectFolderMissing: "项目文件夹已经不在了",
  noExportsYet: "这个项目还没有导出过文件",

  // projects (src/server/store.ts, store-files.ts)
  invalidProjectId: "无效的项目 id",
  projectNotFound: (p: { id: string }) => `项目不存在：${p.id}`,
  /** `reason` is what the disk said, already in words (base/json-file.ts diskErrorText) */
  saveFailed: (p: { reason: string }) => `保存失败，修改未生效：${p.reason}`,
  projectChanged: (p: { now: number; base: number }) => `项目已更新到 v${p.now}（你基于 v${p.base}），请重新读取后再修改`,
  nothingToUndo: "没有可以撤销的操作",
  undoLaterFirst: "这一轮修改之后还有新的改动，请先撤销后面的改动",
  nothingToRedo: "没有可以重做的操作",
  /** `kept`: where the unreadable file was set aside, inside the project folder */
  projectUnreadable: (p: { problem: string; kept: string }) => `项目文件读不出来：${p.problem}。原文件另存在项目文件夹里（${p.kept}），上一次保存的版本还在，可以在首页恢复`,
  projectUnreadableNoBackup: (p: { problem: string; kept: string }) => `项目文件读不出来：${p.problem}。原文件另存在项目文件夹里（${p.kept}），没有可以恢复的上一份`,
  noBackup: "没有可以恢复的上一份：这个项目只保存过一次，或者上一份也读不出来了",

  // media and exports (src/server/media.ts, render.ts, exports.ts)
  unsupportedFile: (p: { name: string }) => `不支持的文件类型：${p.name}`,
  /** `what`: the derived file (poster.jpg, peaks.json…); `file`: the media it is made from */
  notMade: (p: { what: string; file: string }) => `${p.what} 没生成出来：${p.file}`,
  stripFailed: "无法生成缩略图",
  timelineEmpty: "时间线是空的，没有可导出的内容",
  exportWayMissing: (p: { way: string }) => `这种导出在这个版本里没有：${p.way}`,
  exportTimedOut: (p: { minutes: number }) => `导出超过 ${p.minutes} 分钟仍未完成，已停止`,
  draftCopyFailed: (p: { reason: string }) => `没能把草稿里的素材复制进项目：${p.reason}`,
  noCover: "没有封面",
  /** the export is made but stayed where it was rendered (`folder`: the export folder it should have gone to) */
  deliverFailed: (p: { folder: string; reason: string }) => `没能放进导出文件夹（${p.folder}）：${p.reason}`,
  /** wait_job for an id the server does not know */
  jobMissing: "任务不存在（服务重启后正在进行的任务会丢失，请重新开始）",

  // own Keys (src/server/keys): `kind` is image | video | music | talking | speech, absent = any feature
  keysNoVendor: (p: { kind?: string }) => `你填的 Key 里没有能做${({ image: "图片", video: "视频", music: "音乐", talking: "数字人", speech: "配音" } as Record<string, string>)[p.kind ?? ""] ?? "这个功能"}的服务商：在「设置 › 我的 Key」里加一家`,
  keysNoPrice: "这个服务商没有给出这个选项的价格",
  keysCannotCreate: (p: { vendor: string }) => `${p.vendor} 现在还不能这样生成`,
  keysPriceMoved: (p: { now: number }) => `价格变了：现在约 ${p.now}，超过了确认的价格。请在卡片上重新确认`,
  keysTaskGone: "找不到这个生成任务（可能已超过 7 天）",
  keysKeyDeleted: (p: { vendor: string }) => `${p.vendor} 的 Key 已经删掉了，查不到这个任务`,
  keysCannotSpeak: (p: { vendor: string }) => `${p.vendor} 不能配音`,
  keysConsent: "复刻声音要先确认这是你本人的声音，或已取得本人授权",
  keysCannotClone: (p: { vendor: string }) => `${p.vendor} 不能复刻声音`,
  keysVoiceGone: "服务商那边已经没有这个声音了",
  keysNotOwnKey: "这个功能还不能用自己的 Key",
  keysNotStored: "钥匙串没有存进这把 Key：请检查 macOS 的「钥匙串访问」是否锁着，再试一次",

  // background tasks (src/server/base/tasks)
  taskGone: "这个任务做完太久，已经清理了：从页面上重新开始",
  taskEnded: "这个任务早就结束了",
  taskMissing: "任务不存在",
  taskDone: "这个任务已经做完了，不用重试",
  taskNoRetry: "这个任务不能重试",
  // the check sheet (src/server/checkup)
  checkupEmpty: "时间线是空的，没有可看的画面",
  checkupNoVideo: "找不到这个视频文件",
  // pictures, talking photos, stock media (src/server/visuals)
  visualsNoPrice: "平台没有给出价格",
  visualsNotWav: "这段声音不是 wav 文件",
  visualsNoVideoUrl: "平台说做好了，但没有给视频地址",
  visualsNoVoicePart: "这一段没有可用的人声",
  visualsTalkModelGone: "平台上没有这个照片说话模型了，请重新选一个",
  visualsPickPhoto: "先选一张照片（或先加照片头像）",
  visualsPhotoOnly: "请选择一张照片（jpg / png）",
  visualsPhotoOnlyHeic: "请选择一张照片（jpg / png / heic）",
  visualsPhotoGone: (p: { name: string }) => `读不到照片「${p.name}」，文件可能移动或删掉了`,
  visualsNoSpeech: "选的范围里没有口播，先识别文稿",
  visualsFileGone: "文件不存在",
  visualsTalkRunning: "这个项目已经有一条照片说话在生成，等它做完再来",
  visualsCannotCancel: "正在生成，取消不了：照片和声音已经发出去了",
  visualsNoPicture: "这里没有画面",
  visualsMp4Only: "只能播放导出的 MP4",
  visualsNotInMedia: "不在素材文件夹里",
  visualsCannotRead: "读不了这个文件",
  visualsSnapshotGone: "快照已过期",
  visualsNotOfficial: "这个素材地址不是素材网站的官方地址，已拒绝下载",
  visualsDownloadFailed: (p: { status: number }) => `下载失败（${p.status}）`,
  visualsRedirectedAway: "下载被重定向到了素材网站以外的地址，已停止",
  visualsNoTemplate: (p: { name: string }) => `没有这个图形模板：${p.name}`,
  visualsNoAsset: (p: { id: string }) => `项目里没有素材 ${p.id}`,
  visualsAudioNotPicture: "这是音频文件，不能当画面素材",
  visualsNoClip: (p: { id: string }) => `找不到片段 ${p.id}`,
  visualsTooShortForAvatar: "时间太短，放不下头像",
  visualsNoSizes: "没有可导出的尺寸",
};
