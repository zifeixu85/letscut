/**
 * The bpy program render_3d runs inside the user's own Blender (`blender -b -P`). Written by us, MIT, kept as a string
 * so the packaged app needs no extra files. It reads one JSON job (after `--`), builds the scene for a template — or
 * runs the AI's own script in 开放 mode — and renders transparent RGBA PNG frames into the job folder.
 */
export const BLENDER_SCRIPT = String.raw`
import bpy, json, math, os, sys

job = json.load(open(sys.argv[sys.argv.index("--") + 1]))
W, H, FPS = int(job["width"]), int(job["height"]), int(job["fps"])
FRAMES = max(1, round(float(job["duration"]) * FPS))
P = job.get("params", {})

def hexcolor(h, a=1.0):
    h = h.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, a)

def ease(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    # 4.2–4.5 call it BLENDER_EEVEE_NEXT, 4.1 and 5.x BLENDER_EEVEE
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    s.render.engine = "BLENDER_EEVEE" if "BLENDER_EEVEE" in engines else "BLENDER_EEVEE_NEXT"
    s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = W, H, 100
    s.render.fps = FPS
    s.frame_start, s.frame_end = 1, FRAMES
    s.render.film_transparent = True
    s.render.image_settings.file_format = "PNG"
    s.render.image_settings.color_mode = "RGBA"
    s.render.image_settings.color_depth = "8"
    s.view_settings.view_transform = "Standard"
    s.render.filepath = os.path.join(job["out"], "frame_")
    world = bpy.data.worlds.new("World")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.6
    s.world = world
    return s

def material(color, metallic=0.2, rough=0.3):
    m = bpy.data.materials.new("mat")
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = hexcolor(color)
    b.inputs["Metallic"].default_value = metallic
    b.inputs["Roughness"].default_value = rough
    if "Coat Weight" in b.inputs:
        b.inputs["Coat Weight"].default_value = float(P.get("coat", 0.6))
    return m

def lights(s, target):
    for name, loc, energy in (("key", (4, -5, 6), 900), ("fill", (-5, -3, 3), 300), ("rim", (0, 6, 4), 600)):
        d = bpy.data.lights.new(name, "AREA")
        d.energy, d.size = energy, 4
        o = bpy.data.objects.new(name, d)
        o.location = loc
        s.collection.objects.link(o)
        c = o.constraints.new("TRACK_TO")
        c.target = target

def camera(s, target, dist):
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.lens = 50
    cam.location = (0, -dist, dist * 0.18)
    c = cam.constraints.new("TRACK_TO")
    c.target = target
    s.collection.objects.link(cam)
    s.camera = cam

def pivot(s, obj, offset=(0, 0, 0)):
    """An empty at the origin the object hangs from: its rotation and scale are the animation."""
    e = bpy.data.objects.new("pivot", None)
    s.collection.objects.link(e)
    e.location = offset
    obj.parent = e
    return e

def animate(s, e, mode):
    turns = float(P.get("turns", 1.0))
    enter, leave = 0.35, 0.35
    for f in range(1, FRAMES + 1):
        t = (f - 1) / max(1, FRAMES - 1)
        sec = (f - 1) / FPS
        grow = ease(sec / enter) * (1 - ease((sec - (FRAMES / FPS - leave)) / leave)) if P.get("enter", True) else 1
        e.scale = (max(grow, 0.001),) * 3
        if mode == "turntable":
            e.rotation_euler = (0, 0, turns * 2 * math.pi * t)
        else:
            swing = math.radians(float(P.get("swing", 18)))
            e.rotation_euler = (math.radians(8) * math.sin(t * math.pi), 0, swing * math.sin(t * 2 * math.pi))
        e.keyframe_insert("scale", frame=f)
        e.keyframe_insert("rotation_euler", frame=f)

def fit(obj, size):
    bpy.context.view_layer.update()
    dims = obj.dimensions
    k = size / max(dims.x, dims.y, dims.z, 1e-6)
    obj.scale = (obj.scale[0] * k, obj.scale[1] * k, obj.scale[2] * k)

def text3d(s):
    curve = bpy.data.curves.new("text", "FONT")
    curve.body = str(P.get("text", "AI"))[:40]
    font = P.get("font") or "/System/Library/Fonts/Hiragino Sans GB.ttc"
    if os.path.exists(font):
        curve.font = bpy.data.fonts.load(font)
    curve.align_x, curve.align_y = "CENTER", "CENTER"
    curve.extrude = float(P.get("depth", 0.12))
    curve.bevel_depth = float(P.get("bevel", 0.02))
    curve.bevel_resolution = 3
    obj = bpy.data.objects.new("text", curve)
    obj.rotation_euler = (math.radians(90), 0, 0)
    obj.data.materials.append(material(P.get("color", "#FF8A3D"), float(P.get("metallic", 0.3)), float(P.get("roughness", 0.25))))
    s.collection.objects.link(obj)
    fit(obj, 3.2)
    e = pivot(s, obj)
    lights(s, e)
    camera(s, e, 7.5)
    animate(s, e, "swing")

def turntable(s):
    path = P.get("model")
    if not path or not os.path.exists(path):
        raise SystemExit("model not found")
    before = set(bpy.data.objects)
    ext = os.path.splitext(path)[1].lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext in (".usd", ".usdz", ".usdc", ".usda"):
        bpy.ops.wm.usd_import(filepath=path)
    else:
        raise SystemExit("unsupported model type " + ext)
    added = [o for o in bpy.data.objects if o not in before]
    root = bpy.data.objects.new("model", None)
    s.collection.objects.link(root)
    for o in added:
        if o.parent is None:
            o.parent = root
    bpy.context.view_layer.update()
    pts = [o.matrix_world @ v.co for o in added if o.type == "MESH" for v in o.data.vertices]
    if pts:
        lo = [min(p[i] for p in pts) for i in range(3)]
        hi = [max(p[i] for p in pts) for i in range(3)]
        size = max(hi[i] - lo[i] for i in range(3)) or 1
        k = 3.0 / size
        root.scale = (k, k, k)
        root.location = (-(lo[0] + hi[0]) / 2 * k, -(lo[1] + hi[1]) / 2 * k, -(lo[2] + hi[2]) / 2 * k)
    e = pivot(s, root)
    lights(s, e)
    camera(s, e, 8.0)
    animate(s, e, "turntable")

s = reset()
if job["template"] == "text3d":
    text3d(s)
elif job["template"] == "turntable":
    turntable(s)
elif job["template"] == "script":
    exec(compile(open(job["script"]).read(), job["script"], "exec"), {"bpy": bpy, "job": job, "W": W, "H": H, "FPS": FPS, "FRAMES": FRAMES, "OUT": job["out"]})
    s = bpy.context.scene
    s.render.film_transparent = True
    s.render.image_settings.file_format = "PNG"
    s.render.image_settings.color_mode = "RGBA"
    s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = W, H, 100
    s.render.fps, s.frame_start, s.frame_end = FPS, 1, FRAMES
    s.render.filepath = os.path.join(job["out"], "frame_")
else:
    raise SystemExit("unknown template")
bpy.ops.render.render(animation=True)
`;
