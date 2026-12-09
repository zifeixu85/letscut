#!/bin/bash
# Build a redistributable FFmpeg for the editor: LGPL only (no --enable-gpl, no --enable-nonfree, so no x264 / x265),
# static, with what the app uses:
#   - H.264 / HEVC encoding through Apple VideoToolbox (the OS encoders; Apple licenses the codecs)
#   - AAC through AudioToolbox (aac_at) and FFmpeg's own aac, ProRes (prores_ks) for 剪映 alpha
#   - libvpx (VP9 with alpha: motion graphics), libopus, libmp3lame, libass (+ freetype, fribidi, harfbuzz)
# Everything is built in one folder; nothing is installed on the system. Output:
#   $OUT/bin/ffmpeg, $OUT/bin/ffprobe, $OUT/LICENSES/ (FFmpeg and each library's licence), $OUT/BUILD.txt
#
# usage: scripts/build-ffmpeg-lgpl.sh [out-dir]   (default .aicut-dev/ffmpeg-lgpl)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/.aicut-dev/ffmpeg-lgpl}"
WORK="$OUT/work"
PREFIX="$WORK/prefix"
JOBS="$(sysctl -n hw.ncpu)"
export MACOSX_DEPLOYMENT_TARGET=12.0

FFMPEG_V=7.1.1
PKGCONF_V=2.3.0
VPX_V=1.15.0
OPUS_V=1.5.2
LAME_V=3.100
FREETYPE_V=2.13.3
FRIBIDI_V=1.0.16
HARFBUZZ_V=10.1.0
LIBASS_V=0.17.3

mkdir -p "$WORK/src" "$PREFIX/bin" "$OUT/bin" "$OUT/LICENSES"
export PATH="$PREFIX/bin:$WORK/venv/bin:$PATH"
export PKG_CONFIG_PATH="$PREFIX/lib/pkgconfig"
export CFLAGS="-O2 -mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET"
export LDFLAGS="-mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET"

step() { printf '\n==> %s\n' "$*"; }
fetch() { # url dir
  local url="$1" dir="$2" file="$WORK/src/$(basename "$1")"
  [ -d "$WORK/src/$dir" ] && return
  [ -f "$file" ] || curl -fL --retry 3 -o "$file" "$url"
  tar -xf "$file" -C "$WORK/src"
}
done_mark() { [ -f "$PREFIX/.done-$1" ]; }
mark() { touch "$PREFIX/.done-$1"; }

step "build tools (pkgconf, meson, ninja) in $WORK"
if ! done_mark pkgconf; then
  fetch "https://distfiles.ariadne.space/pkgconf/pkgconf-$PKGCONF_V.tar.xz" "pkgconf-$PKGCONF_V"
  (cd "$WORK/src/pkgconf-$PKGCONF_V" && ./configure --prefix="$PREFIX" --disable-shared --with-pkg-config-dir="$PREFIX/lib/pkgconfig" >/dev/null && make -j"$JOBS" >/dev/null && make install >/dev/null)
  ln -sf pkgconf "$PREFIX/bin/pkg-config"
  mark pkgconf
fi
if [ ! -x "$WORK/venv/bin/meson" ]; then
  python3 -m venv "$WORK/venv"
  "$WORK/venv/bin/pip" install --quiet meson ninja
fi

step "libvpx $VPX_V (BSD)"
if ! done_mark vpx; then
  fetch "https://github.com/webmproject/libvpx/archive/refs/tags/v$VPX_V.tar.gz" "libvpx-$VPX_V"
  (cd "$WORK/src/libvpx-$VPX_V" && ./configure --prefix="$PREFIX" --target=arm64-darwin21-gcc --enable-static --disable-shared --enable-vp9-highbitdepth \
    --disable-examples --disable-tools --disable-docs --disable-unit-tests >/dev/null && make -j"$JOBS" >/dev/null && make install >/dev/null)
  cp "$WORK/src/libvpx-$VPX_V/LICENSE" "$OUT/LICENSES/libvpx.txt"
  mark vpx
fi

step "opus $OPUS_V (BSD)"
if ! done_mark opus; then
  fetch "https://downloads.xiph.org/releases/opus/opus-$OPUS_V.tar.gz" "opus-$OPUS_V"
  (cd "$WORK/src/opus-$OPUS_V" && ./configure --prefix="$PREFIX" --disable-shared --enable-static --disable-doc --disable-extra-programs >/dev/null && make -j"$JOBS" >/dev/null && make install >/dev/null)
  cp "$WORK/src/opus-$OPUS_V/COPYING" "$OUT/LICENSES/opus.txt"
  mark opus
fi

step "lame $LAME_V (LGPL)"
if ! done_mark lame; then
  fetch "https://downloads.sourceforge.net/project/lame/lame/$LAME_V/lame-$LAME_V.tar.gz" "lame-$LAME_V"
  # lame 3.100 lists a symbol that no longer exists; drop it so the static library links on macOS
  sed -i '' '/lame_init_old/d' "$WORK/src/lame-$LAME_V/include/libmp3lame.sym"
  (cd "$WORK/src/lame-$LAME_V" && ./configure --prefix="$PREFIX" --disable-shared --enable-static --disable-frontend --disable-decoder >/dev/null && make -j"$JOBS" >/dev/null && make install >/dev/null)
  cp "$WORK/src/lame-$LAME_V/COPYING" "$OUT/LICENSES/lame.txt"
  mark lame
fi

step "freetype $FREETYPE_V (FTL)"
if ! done_mark freetype; then
  fetch "https://download.savannah.gnu.org/releases/freetype/freetype-$FREETYPE_V.tar.xz" "freetype-$FREETYPE_V"
  (cd "$WORK/src/freetype-$FREETYPE_V" && ./configure --prefix="$PREFIX" --disable-shared --enable-static --with-harfbuzz=no --with-png=no --with-brotli=no --with-bzip2=no --with-zlib=yes >/dev/null && make -j"$JOBS" >/dev/null && make install >/dev/null)
  cp "$WORK/src/freetype-$FREETYPE_V/docs/FTL.TXT" "$OUT/LICENSES/freetype.txt"
  mark freetype
fi

step "fribidi $FRIBIDI_V (LGPL)"
if ! done_mark fribidi; then
  fetch "https://github.com/fribidi/fribidi/releases/download/v$FRIBIDI_V/fribidi-$FRIBIDI_V.tar.xz" "fribidi-$FRIBIDI_V"
  (cd "$WORK/src/fribidi-$FRIBIDI_V" && meson setup build --prefix="$PREFIX" --libdir=lib --default-library=static --buildtype=release -Ddocs=false -Dbin=false -Dtests=false >/dev/null && ninja -C build install >/dev/null)
  cp "$WORK/src/fribidi-$FRIBIDI_V/COPYING" "$OUT/LICENSES/fribidi.txt"
  mark fribidi
fi

step "harfbuzz $HARFBUZZ_V (MIT)"
if ! done_mark harfbuzz; then
  fetch "https://github.com/harfbuzz/harfbuzz/releases/download/$HARFBUZZ_V/harfbuzz-$HARFBUZZ_V.tar.xz" "harfbuzz-$HARFBUZZ_V"
  (cd "$WORK/src/harfbuzz-$HARFBUZZ_V" && meson setup build --prefix="$PREFIX" --libdir=lib --default-library=static --buildtype=release \
    -Dfreetype=enabled -Dglib=disabled -Dgobject=disabled -Dcairo=disabled -Dicu=disabled -Dtests=disabled -Ddocs=disabled -Dutilities=disabled >/dev/null && ninja -C build install >/dev/null)
  cp "$WORK/src/harfbuzz-$HARFBUZZ_V/COPYING" "$OUT/LICENSES/harfbuzz.txt"
  mark harfbuzz
fi

step "libass $LIBASS_V (ISC)"
if ! done_mark libass; then
  fetch "https://github.com/libass/libass/releases/download/$LIBASS_V/libass-$LIBASS_V.tar.xz" "libass-$LIBASS_V"
  (cd "$WORK/src/libass-$LIBASS_V" && ./configure --prefix="$PREFIX" --disable-shared --enable-static --disable-fontconfig --enable-coretext --disable-require-system-font-provider >/dev/null && make -j"$JOBS" >/dev/null && make install >/dev/null)
  cp "$WORK/src/libass-$LIBASS_V/COPYING" "$OUT/LICENSES/libass.txt"
  mark libass
fi

step "FFmpeg $FFMPEG_V (LGPL 2.1+)"
fetch "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_V.tar.xz" "ffmpeg-$FFMPEG_V"
cd "$WORK/src/ffmpeg-$FFMPEG_V"
./configure --prefix="$WORK/ffmpeg" --arch=arm64 --cc=/usr/bin/clang \
  --pkg-config=pkg-config --pkg-config-flags=--static \
  --extra-cflags="-I$PREFIX/include $CFLAGS" --extra-ldflags="-L$PREFIX/lib $LDFLAGS" \
  --enable-static --disable-shared --disable-doc --disable-ffplay --disable-debug \
  --disable-autodetect --enable-zlib --enable-bzlib --enable-iconv --enable-securetransport \
  --enable-videotoolbox --enable-audiotoolbox \
  --enable-libvpx --enable-libopus --enable-libmp3lame \
  --enable-libass --enable-libfreetype --enable-libfribidi --enable-libharfbuzz \
  >"$OUT/configure.log"
# nothing is picked up from the build machine (e.g. a Homebrew SDL2): only what is enabled above
# the guard that matters: refuse to ship anything GPL or nonfree
if grep -Eq "^(CONFIG_GPL|CONFIG_NONFREE)=yes" ffbuild/config.mak; then echo "GPL or nonfree got enabled — stopping" >&2; exit 1; fi
make -j"$JOBS" >/dev/null
make install >/dev/null
cp "$WORK/ffmpeg/bin/ffmpeg" "$WORK/ffmpeg/bin/ffprobe" "$OUT/bin/"
cp COPYING.LGPLv2.1 "$OUT/LICENSES/FFmpeg-LGPL-2.1.txt"
cp LICENSE.md "$OUT/LICENSES/FFmpeg-LICENSE.md"

{
  echo "FFmpeg $FFMPEG_V, LGPL 2.1 or later, built $(date -u +%Y-%m-%dT%H:%MZ) on macOS $(sw_vers -productVersion) arm64"
  echo "Source: https://ffmpeg.org/releases/ffmpeg-$FFMPEG_V.tar.xz (unmodified); built by scripts/build-ffmpeg-lgpl.sh"
  echo "Libraries: libvpx $VPX_V, opus $OPUS_V, lame $LAME_V, freetype $FREETYPE_V, fribidi $FRIBIDI_V, harfbuzz $HARFBUZZ_V, libass $LIBASS_V"
  echo
  "$OUT/bin/ffmpeg" -hide_banner -version | sed -n '1,3p'
} >"$OUT/BUILD.txt"
otool -L "$OUT/bin/ffmpeg" | tail -n +2 >"$OUT/linked-libraries.txt"
# it must run on any Mac: only system frameworks and /usr/lib
if grep -v -e "/System/Library/" -e "/usr/lib/" "$OUT/linked-libraries.txt" | grep -q .; then echo "links a library outside the system:" >&2; grep -v -e "/System/Library/" -e "/usr/lib/" "$OUT/linked-libraries.txt" >&2; exit 1; fi
echo
cat "$OUT/BUILD.txt"
echo "linked (should be system frameworks only):"
cat "$OUT/linked-libraries.txt"
