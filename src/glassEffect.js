import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';

export { hexToRgbNorm } from './theme.js';

const LIQUID_GLASS_DECLARATIONS = `
uniform float u_width;
uniform float u_height;
uniform float u_radius;
uniform float u_refraction;
uniform float u_specular;
uniform float u_saturation;
uniform float u_tint_r;
uniform float u_tint_g;
uniform float u_tint_b;
uniform float u_tint_a;
uniform float u_edge_shade;
uniform float u_brightness;
uniform float u_opacity;
uniform float u_is_dark;
uniform float u_contrast_guard;

float pane_roundedBoxSDF(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

vec2 pane_roundedBoxNormal(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    vec2 s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
    vec2 outside = max(q, vec2(0.0));
    float outLen = length(outside);
    vec2 n;
    if (outLen > 0.0001) {
        n = outside / outLen;
    } else if (q.x > q.y) {
        n = vec2(1.0, 0.0);
    } else {
        n = vec2(0.0, 1.0);
    }
    return n * s;
}

vec3 pane_adjustSaturation(vec3 col, float sat) {
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    return clamp(mix(vec3(luma), col, sat), 0.0, 1.0);
}

float pane_hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
`;

const LIQUID_GLASS_FRAGMENT = `
    vec2 uv = cogl_tex_coord_in[0].xy;
    vec2 size = vec2(max(1.0, u_width), max(1.0, u_height));
    vec2 pos = uv * size;
    vec2 halfSize = size * 0.5;
    vec2 p = pos - halfSize;
    float r = clamp(u_radius, 0.0, min(halfSize.x, halfSize.y) - 0.5);

    float dist = pane_roundedBoxSDF(p, halfSize, r);
    float aa = 1.25;
    float coverage = 1.0 - smoothstep(-aa * 0.5, aa * 0.5, dist);

    if (coverage <= 0.001) {
        cogl_color_out = vec4(0.0);
    } else {
        vec2 normal2 = pane_roundedBoxNormal(p, halfSize, r);
        float innerDist = max(0.0, -dist);

        // Smooth curved Liquid Glass bevel with bounded Snell refraction
        float bevelWidth = clamp(min(size.x, size.y) * 0.16, 14.0, 22.0);
        float bevelT = clamp(innerDist / bevelWidth, 0.0, 1.0);
        float curve = (1.0 - bevelT) * (1.0 - bevelT);
        float slope = 0.72 * curve;
        vec3 n3 = normalize(vec3(normal2 * slope, 1.0));
        vec3 ray = refract(vec3(0.0, 0.0, -1.0), n3, 1.0 / 1.48);
        vec2 refrOffset = (ray.xy / max(-ray.z, 0.30)) * (u_refraction * 18.0) / size;
        float chroma = curve * u_refraction * 0.0042;

        vec2 uvR = clamp(uv + refrOffset + normal2 * chroma, vec2(0.002), vec2(0.998));
        vec2 uvG = clamp(uv + refrOffset, vec2(0.002), vec2(0.998));
        vec2 uvB = clamp(uv + refrOffset - normal2 * chroma, vec2(0.002), vec2(0.998));

        vec4 sR = texture2D(cogl_sampler0, uvR);
        vec4 sG = texture2D(cogl_sampler0, uvG);
        vec4 sB = texture2D(cogl_sampler0, uvB);

        // CRITICAL SAFETY GUARD: If the wallpaper slice is momentarily empty
        // (alpha == 0 during boot, resume, or monitor swap), render soft translucent
        // glass tint instead of SOLID PITCH BLACK vec4(0, 0, 0, 1)!
        float srcAlpha = clamp(max(sG.a, max(sR.a, sB.a)), 0.0, 1.0);
        vec3 tintCol = vec3(u_tint_r, u_tint_g, u_tint_b);
        vec3 baseCol;
        float effectiveOpacity;

        if (srcAlpha < 0.02) {
            baseCol = mix(u_is_dark > 0.5 ? vec3(0.16, 0.19, 0.26) : vec3(0.94, 0.96, 1.0), tintCol, 0.55);
            effectiveOpacity = u_opacity * clamp(u_tint_a + 0.16, 0.16, 0.38);
        } else {
            // Un-premultiply if alpha < 1 so semi-transparent pixels never darken toward black
            float invA = 1.0 / max(srcAlpha, 0.02);
            vec3 rawCol = clamp(vec3(sR.r, sG.g, sB.b) * invA, 0.0, 1.0);
            baseCol = clamp(pane_adjustSaturation(rawCol, u_saturation) * u_brightness, 0.0, 1.0);
            effectiveOpacity = u_opacity * mix(0.28, 1.0, smoothstep(0.02, 0.35, srcAlpha));
        }

        vec3 col = baseCol;

        // Soft contrast guardrail
        float g = clamp(u_contrast_guard, 0.0, 1.0);
        if (g > 0.001 && srcAlpha >= 0.02) {
            float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
            if (u_is_dark > 0.5) {
                float targetCeil = mix(0.88, 0.28, g);
                if (luma > targetCeil) {
                    col *= mix(1.0, targetCeil / max(luma, 0.001), g * 0.75);
                }
            } else {
                float targetFloor = mix(0.08, 0.72, g);
                if (luma < targetFloor) {
                    col = mix(col, vec3(0.96, 0.975, 1.0), (targetFloor - luma) * g);
                }
            }
        }

        // Gentle tint veil preserving translucency
        col = mix(col, tintCol, clamp(u_tint_a, 0.0, 0.85));

        // Subtle luminous overhead sheen
        float topSheen = pow(max(0.0, 1.0 - uv.y), 1.6) * (u_is_dark > 0.5 ? 0.09 : 0.11) * (0.35 + u_specular * 0.65);
        col = mix(col, vec3(1.0), clamp(topSheen, 0.0, 0.16));

        // Directional Fresnel specular rim highlight
        vec2 lightDir = normalize(vec2(-0.62, -0.78));
        float facing = dot(normal2, lightDir);
        float rimSharp = 1.0 - smoothstep(0.15, 1.65, abs(innerDist - 0.65));
        float rimSoft = (1.0 - smoothstep(0.0, 4.5, innerDist)) * pow(max(0.0, 1.0 - n3.z), 2.0);
        float specularCatch = (rimSharp * (0.14 + 0.48 * max(facing, 0.0) + 0.26 * max(-facing, 0.0))
                             + rimSoft * 0.16) * u_specular;
        col = mix(col, vec3(1.0), clamp(specularCatch, 0.0, 0.90));

        // Delicate recessed edge thickness shadow
        float oppShadow = (1.0 - smoothstep(0.0, 3.2, innerDist)) * max(-facing, 0.0) * u_edge_shade * 0.32;
        col *= (1.0 - oppShadow);

        // Micro-dither eliminates 8-bit gradient banding
        float dither = (pane_hash(pos) - 0.5) * (1.2 / 255.0);
        col = clamp(col + dither, 0.0, 1.0);

        float alpha = coverage * effectiveOpacity;
        cogl_color_out = vec4(col * alpha, alpha);
    }
`;

export const LiquidGlassEffect = GObject.registerClass({
    GTypeName: 'PaneLiquidGlassEffect',
}, class LiquidGlassEffect extends Clutter.Effect {
    _init(params = {}) {
        super._init();

        this._params = {
            radius: 24,
            refraction: 0.55,
            specular: 0.65,
            saturation: 1.22,
            tintRgb: [0.80, 0.86, 0.98],
            tintAlpha: 0.18,
            edgeShade: 0.14,
            brightness: 1.04,
            contrastGuard: 0.14,
            isLight: false,
            ...params,
        };

        this._target = null;
        this._failed = false;
        this._box = new Clutter.ActorBox();
        this._color = new Cogl.Color();
    }

    updateParams(partial) {
        Object.assign(this._params, partial);
        this.queue_repaint();
        this.get_actor()?.queue_redraw?.();
    }

    releaseTarget() {
        this._target = null;
    }

    get failed() {
        return this._failed;
    }

    vfunc_set_actor(actor) {
        if (!actor)
            this.releaseTarget();
        super.vfunc_set_actor(actor);
    }

    _createTarget(context, texWidth, texHeight) {
        const texture = Cogl.Texture2D.new_with_size(context, texWidth, texHeight);
        texture.set_components(Cogl.TextureComponents.RGBA);
        texture.allocate();

        const framebuffer = Cogl.Offscreen.new_with_texture(texture);
        framebuffer.allocate();
        framebuffer.set_modelview_matrix(new Graphene.Matrix().init_identity());

        const layerPipeline = Cogl.Pipeline.new(context);
        layerPipeline.set_layer_texture(0, texture);
        const transparent = new Cogl.Color();
        transparent.init_from_4f(0.0, 0.0, 0.0, 0.0);
        layerPipeline.set_color(transparent);

        const pipeline = Cogl.Pipeline.new(context);
        pipeline.set_layer_texture(0, texture);
        pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);

        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, LIQUID_GLASS_DECLARATIONS, null);
        snippet.set_replace(LIQUID_GLASS_FRAGMENT);
        pipeline.add_snippet(snippet);

        const locs = {
            width: pipeline.get_uniform_location('u_width'),
            height: pipeline.get_uniform_location('u_height'),
            radius: pipeline.get_uniform_location('u_radius'),
            refraction: pipeline.get_uniform_location('u_refraction'),
            specular: pipeline.get_uniform_location('u_specular'),
            saturation: pipeline.get_uniform_location('u_saturation'),
            tintR: pipeline.get_uniform_location('u_tint_r'),
            tintG: pipeline.get_uniform_location('u_tint_g'),
            tintB: pipeline.get_uniform_location('u_tint_b'),
            tintA: pipeline.get_uniform_location('u_tint_a'),
            edgeShade: pipeline.get_uniform_location('u_edge_shade'),
            brightness: pipeline.get_uniform_location('u_brightness'),
            opacity: pipeline.get_uniform_location('u_opacity'),
            isDark: pipeline.get_uniform_location('u_is_dark'),
            contrastGuard: pipeline.get_uniform_location('u_contrast_guard'),
        };

        this._target = {
            context,
            texture,
            framebuffer,
            layerPipeline,
            pipeline,
            locs,
            texWidth,
            texHeight,
            logicalWidth: 0,
            logicalHeight: 0,
        };
    }

    _ensureTarget(context, width, height, scale) {
        const texWidth = Math.max(1, Math.ceil(width * scale));
        const texHeight = Math.max(1, Math.ceil(height * scale));
        const t = this._target;

        if (!t || t.context !== context || t.texWidth !== texWidth || t.texHeight !== texHeight) {
            this._createTarget(context, texWidth, texHeight);
            this._target.framebuffer.set_viewport(0, 0, texWidth, texHeight);
        }

        const cur = this._target;
        if (cur.logicalWidth !== width || cur.logicalHeight !== height) {
            cur.framebuffer.orthographic(0, 0, width, height, -1, 1);
            cur.logicalWidth = width;
            cur.logicalHeight = height;
        }
    }

    _syncUniforms(width, height, opacity) {
        const { pipeline, locs } = this._target;
        const p = this._params;
        const safeSet = (loc, val) => {
            if (loc >= 0)
                pipeline.set_uniform_1f(loc, val);
        };

        safeSet(locs.width, width);
        safeSet(locs.height, height);
        safeSet(locs.radius, p.radius);
        safeSet(locs.refraction, p.refraction);
        safeSet(locs.specular, p.specular);
        safeSet(locs.saturation, p.saturation);
        safeSet(locs.tintR, p.tintRgb[0]);
        safeSet(locs.tintG, p.tintRgb[1]);
        safeSet(locs.tintB, p.tintRgb[2]);
        safeSet(locs.tintA, p.tintAlpha);
        safeSet(locs.edgeShade, p.edgeShade);
        safeSet(locs.brightness, p.brightness);
        safeSet(locs.opacity, opacity);
        safeSet(locs.isDark, p.isLight ? 0.0 : 1.0);
        safeSet(locs.contrastGuard, p.contrastGuard ?? 0.14);
    }

    vfunc_paint(node, paintContext, flags) {
        const actor = this.get_actor();
        if (!actor)
            return;

        if (this._failed || (flags & Clutter.EffectPaintFlags.BYPASS_EFFECT)) {
            node.add_child(new Clutter.ActorNode(actor, -1));
            return;
        }

        const width = actor.width;
        const height = actor.height;
        if (width <= 1 || height <= 1) {
            node.add_child(new Clutter.ActorNode(actor, -1));
            return;
        }

        let framebuffer = null;
        try {
            framebuffer = paintContext?.get_framebuffer?.() ?? null;
        } catch (_e) {
            framebuffer = null;
        }

        const context = framebuffer ? framebuffer.get_context() : this._target?.context;
        if (!context) {
            node.add_child(new Clutter.ActorNode(actor, -1));
            return;
        }

        try {
            const scale = Math.max(1.0, actor.get_resource_scale?.() ?? 1.0);
            this._ensureTarget(context, width, height, scale);

            const t = this._target;
            const layer = Clutter.LayerNode.new_to_framebuffer(t.framebuffer, t.layerPipeline);
            layer.set_name('PaneGlassInput');
            layer.add_child(new Clutter.ActorNode(actor, 255));
            node.add_child(layer);

            const opacity = Math.max(0.0, Math.min(1.0, actor.get_paint_opacity() / 255));
            this._syncUniforms(width, height, opacity);

            this._color.init_from_4f(1.0, 1.0, 1.0, 1.0);
            t.pipeline.set_color(this._color);

            const outNode = new Clutter.PipelineNode(t.pipeline);
            outNode.set_name('PaneGlassOutput');
            this._box.init(0, 0, width, height);
            outNode.add_rectangle(this._box);
            node.add_child(outNode);
        } catch (e) {
            console.warn(`Pane: LiquidGlassEffect fallback due to error: ${e}`);
            this._failed = true;
            this.releaseTarget();
            node.add_child(new Clutter.ActorNode(actor, -1));
        }
    }
});
