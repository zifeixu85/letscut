// Product identity for this build.
export const PRODUCT = {
  "name": "Letscut",
  "mark": "L",
  "appId": "io.github.zifeixu85.letscut",
  "storage": {
    "dataDir": "Letscut",
    "keychainPlatform": "Letscut · Platform Key",
    "keychainOwnKeys": "Letscut · My Keys"
  },
  "platform": {
    "nameZh": "云端平台",
    "aiNameZh": "云端平台",
    "toolNameEn": "the cloud platform"
  },
  "platformKeyPrefixes": [
    "fcwj",
    "sxp"
  ],
  "icon": {
    "app": "resources/icon/icon.icns",
    "window": "resources/icon/icon-1024.png"
  },
  "microphoneUsage": "Letscut用麦克风录一段声音，用来复刻配音（复刻前会先请你确认），或者录屏时录你的讲话；录音只存在这台 Mac 上。Letscut uses the microphone to record a voice sample for voice cloning (it asks you first), or your voice while screen recording; recordings stay on this Mac.",
  "cameraUsage": "Letscut录屏时用摄像头录你的人像，单独存一条，录完可以改位置和大小；只存在这台 Mac 上。Letscut uses the camera to record you while screen recording, as a separate track you can move and resize later; it stays on this Mac."
} as const;
