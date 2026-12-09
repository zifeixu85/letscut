import { BACKDROP_DIM_DEFAULT, BACKDROP_SATURATE } from "../../core/visuals/backdrop.ts";

/**
 * The colour treatment of the blurred fill behind a picture, as one FFmpeg filter: the preview's CSS
 * `saturate() brightness()` (core/visuals/backdrop.ts, backdropCssGrade). Darkening scales Y, U and V, more saturation
 * scales U and V: that is the CSS maths on BT.709 video, without leaving YUV. minval / maxval follow the bit depth.
 * Not `eq`: it is GPL-only, so the LGPL FFmpeg we ship does not have it. Not `colorchannelmixer`: going through RGB
 * lets FFmpeg guess the colour matrix, and the fill's colours shift.
 * `brightness` is the clip's (backdropBrightness): 1 minus its 背景压暗.
 */
export function blurFillGrade(brightness: number): string {
  const middle = "(maxval+minval)/2";
  const chroma = `round(${middle}+(val-${middle})*${(BACKDROP_SATURATE * brightness).toFixed(3)})`;
  return `lutyuv=y=round(minval+(val-minval)*${brightness}):u=${chroma}:v=${chroma}`;
}

/** The grade at the default 背景压暗 (brightness 0.88): the fill's look before it could be changed. */
export const BLUR_FILL_GRADE = blurFillGrade(Math.round((1 - BACKDROP_DIM_DEFAULT) * 1000) / 1000);
