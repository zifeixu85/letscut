import { z } from "zod";
import { beatTimes, contentBox, esc, json, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

export const GlobeParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  places: z.array(z.object({
    name: z.string().max(10),
    lat: z.number().min(-90).max(90).describe("纬度（事实，照用）"),
    lng: z.number().min(-180).max(180),
    at: z.number().optional(),
  })).min(1).max(6),
  arcs: z.array(z.object({ from: z.string(), to: z.string(), at: z.number().optional() })).max(6).default([]).describe("两地之间的弧线（按地名）"),
});
export type GlobeParams = z.infer<typeof GlobeParams>;

/**
 * 地图与地球：three-globe 画地球（经纬网、大气光），地点和弧线由我们按 t 画；讲到哪个地方，地球就转过去。
 * 没有国家边界数据（world-atlas 未安装），所以只画经纬网，不画国界。
 */
export const globeTemplate: MotionTemplate<GlobeParams> = {
  id: "globe",
  name: "地图与地球",
  kind: "地图与地球",
  hint: "讲地点之间的关系：传播路线、两地距离、分布在哪；地球转到讲到的地方，弧线连起来",
  libs: ["globe"],
  params: GlobeParams,
  seconds: 8,
  example: { kicker: "路线", title: "一条消息绕地球半圈要多久", places: [{ name: "上海", lat: 31.23, lng: 121.47 }, { name: "旧金山", lat: 37.77, lng: -122.42 }, { name: "伦敦", lat: 51.5, lng: -0.13 }], arcs: [{ from: "上海", to: "旧金山" }, { from: "旧金山", to: "伦敦" }] },
  build(p, ctx) {
    const { u, theme } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const placeTimes = beatTimes(p.places.map((x) => x.at), ctx.seconds, 0.3, 1.4);
    const arcTimes = p.arcs.map((a, i) => a.at ?? Math.min(ctx.seconds - 1.2, (placeTimes[p.places.findIndex((x) => x.name === a.to)] ?? placeTimes[i]!) + 0.1));
    for (const a of p.arcs) for (const n of [a.from, a.to]) if (!p.places.some((x) => x.name === n)) throw new Error(`弧线里的地名「${n}」不在 places 里`);
    const size = Math.min(box.w, box.h);
    const cv = { x: box.x + (box.w - size) / 2, y: box.y + Math.max(0, (box.h - size) * 0.3), w: size, h: size };
    const body = `<canvas id="gl" style="position:absolute;left:${cv.x}px;top:${cv.y}px;width:${cv.w}px;height:${cv.h}px"></canvas>
${p.places.map((pl, i) => `<div class="pl" data-i="${i}" style="opacity:0"><span>${esc(pl.name)}</span></div>`).join("")}`;
    const css = `.pl{position:absolute;transform:translate(-50%,-140%);white-space:nowrap}
.pl span{display:inline-block;padding:${Math.round(8 * u)}px ${Math.round(20 * u)}px;border-radius:999px;background:var(--panel);border:1px solid var(--line);font-size:var(--t-small);font-weight:600}
.pl.on span{background:var(--main);border-color:var(--main);color:var(--on-main)}`;
    const script = `
import * as THREE from "three";
window.THREE = THREE;
window.aicutReady = (async () => {
  const ThreeGlobe = await motion.globe();
  const U = ${u}, CV = ${json(cv)}, places = ${json(p.places)}, placeTimes = ${json(placeTimes)}, arcs = ${json(p.arcs)}, arcTimes = ${json(arcTimes)};
  const C = { main: ${json(theme.main)}, panel: ${json(theme.panel)}, line: ${json(theme.line)}, bg: ${json(theme.bg)}, ink: ${json(theme.ink)} };
  const canvas = document.getElementById("gl");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(CV.w, CV.h, false); renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 1, 2000);
  camera.position.set(0, 0, 400);
  // 投影标签要用相机矩阵：在这里算好，不靠上一帧的 renderer.render 顺带算
  camera.updateMatrixWorld(true);
  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(-200, 160, 300); scene.add(sun);
  const globe = new ThreeGlobe({ animateIn: false, waitForGlobeReady: false })
    .showGraticules(true).showAtmosphere(true).atmosphereColor(C.main).atmosphereAltitude(0.16)
    .globeMaterial(new THREE.MeshPhongMaterial({ color: new THREE.Color(C.panel).lerp(new THREE.Color(C.main), 0.22), emissive: new THREE.Color(C.panel), emissiveIntensity: 0.6, shininess: 10 }));
  globe.pauseAnimation && globe.pauseAnimation();
  const pivot = new THREE.Group(); pivot.add(globe); scene.add(pivot);
  const R = globe.getGlobeRadius ? globe.getGlobeRadius() : 100;
  const vec = (lat, lng, alt) => { const c = globe.getCoords(lat, lng, alt || 0); return new THREE.Vector3(c.x, c.y, c.z); };
  const dots = places.map((pl) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(R * 0.028, 20, 20), new THREE.MeshBasicMaterial({ color: new THREE.Color(C.main) }));
    m.position.copy(vec(pl.lat, pl.lng, 0.01)); globe.add(m); return m;
  });
  const lines = arcs.map((a) => {
    const A = places.find((x) => x.name === a.from), B = places.find((x) => x.name === a.to);
    const va = vec(A.lat, A.lng).normalize(), vb = vec(B.lat, B.lng).normalize();
    const ang = va.angleTo(vb);
    const pts = [];
    for (let k = 0; k <= 64; k++) {
      const f = k / 64;
      const v = va.clone().multiplyScalar(Math.sin((1 - f) * ang) / Math.sin(ang)).add(vb.clone().multiplyScalar(Math.sin(f * ang) / Math.sin(ang)));
      pts.push(v.normalize().multiplyScalar(R * (1 + Math.sin(Math.PI * f) * ang * 0.22)));
    }
    const geo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 96, R * 0.008, 8, false);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(C.main) }));
    globe.add(mesh);
    return { mesh, count: geo.index.count };
  });
  // 朝向：让 (lat, lng) 转到正对镜头
  const look = (pl) => ({ x: pl.lat * Math.PI / 180, y: -pl.lng * Math.PI / 180 });
  const labels = [...document.querySelectorAll(".pl")];
  const lerpAngle = (a, b, f) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d * f; };
  window.render = (t) => {
    let from = look(places[0]), to = from, f = 0;
    for (let i = 1; i < places.length; i++) if (t >= placeTimes[i] - 0.5) { from = look(places[i - 1]); to = look(places[i]); f = K.P(t, placeTimes[i] - 0.5, 1.1, "cubicInOut"); }
    // 镜头微微偏一点，让地点在画面中间偏上
    pivot.rotation.set(lerpAngle(from.x, to.x, f) - 0.12, lerpAngle(from.y, to.y, f) + Math.sin(t * 0.3) * 0.05, 0, "XYZ");
    dots.forEach((m, i) => { const s = K.P(t, placeTimes[i], 0.4, "backOut"); m.scale.setScalar(Math.max(0.001, s)); });
    lines.forEach((l, i) => { const g = K.P(t, arcTimes[i], 1.2, "cubicInOut"); l.mesh.geometry.setDrawRange(0, Math.floor(l.count * g / 6) * 6); l.mesh.visible = g > 0; });
    scene.updateMatrixWorld(true);
    labels.forEach((el, i) => {
      const w = dots[i].getWorldPosition(new THREE.Vector3());
      const facing = w.clone().normalize().dot(camera.position.clone().normalize());
      const s = w.clone().project(camera);
      el.style.left = (CV.x + (s.x + 1) / 2 * CV.w) + "px";
      el.style.top = (CV.y + (1 - s.y) / 2 * CV.h) + "px";
      el.style.opacity = String(K.P(t, placeTimes[i] + 0.15, 0.35) * Math.max(0, Math.min(1, (facing - 0.15) * 4)));
      const cur = placeTimes.reduce((k, at, j) => (t >= at ? j : k), 0);
      el.classList.toggle("on", i === cur);
    });
    renderer.render(scene, camera);
  };
})();`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, css, script, module: true }),
      marks: standardMarks(ctx, [
        ...p.places.map((pl, i) => ({ at: placeTimes[i]!, label: pl.name, settle: 1.1, mustSee: `${pl.name} 转到正面，标签可读` })),
        ...p.arcs.map((a, i) => ({ at: arcTimes[i]!, label: `${a.from} → ${a.to}`, settle: 1.3, mustSee: "弧线连到两地" })),
      ]),
    };
  },
};
