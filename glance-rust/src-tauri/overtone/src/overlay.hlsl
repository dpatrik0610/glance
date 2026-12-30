// Draws the whole bar in one pass. Output is premultiplied alpha.
// "x", "y" and everything measured with them are in bar heights, so the look is the same on every screen.
cbuffer Frame : register(b0) {
    float2 size; float time; float open;   // open: 0..1 reveal from the centre outwards
    float drop; float kick; float snare; float fade;
    float4 color[3];
    float4 old_color[3];                   // the previous song, right of the crest during a song change
    float4 rect[9];                        // x, y, w, h in pixels
    float4 look[9];                        // x: alpha, y: how much of the line has been sung
    float4 bands[16];
    float lyric_half; float lyric_dark; float title_end; float title_dark;  // where text needs a darker backdrop
    float spectrum_from; float crest; float changing; float behind;
    float glass; float3 pad;
};
Texture2D cover : register(t0);
Texture2D text[8] : register(t1);          // title, artist, old title, old artist, then four lyric slots
SamplerState smooth_ : register(s0);

float4 vs(uint i : SV_VertexID) : SV_Position {
    float2 p = float2((i << 1) & 2, i & 2);
    return float4(p * float2(2, -2) + float2(-1, 1), 0, 1);
}

float band(int i) { i = clamp(i, 0, 63); return bands[i / 4][i % 4]; }

// Cubic B-spline through the bands: no corners, no overshoot. 0 is bass, 1 is treble.
float spectrum(float at) {
    float f = at * 63; int i = (int)floor(f); float t = f - i, r = 1 - t;
    return (r*r*r * band(i-1) + (3*t*t*t - 6*t*t + 4) * band(i)
          + (3*r*r*r - 6*r*r + 4) * band(i+1) + t*t*t * band(i+2)) / 6;
}

float3 tint(float4 c[3], float u) {
    float t = saturate(u + 0.08 * sin(time * 0.35)) * 2;
    return t < 1 ? lerp(c[0].rgb, c[1].rgb, smoothstep(0, 1, t)) : lerp(c[1].rgb, c[2].rgb, smoothstep(0, 1, t - 1));
}

void over(inout float4 dst, float3 rgb, float a) { a = saturate(a); dst = dst * (1 - a) + float4(rgb * a, a); }

float glyphs(Texture2D t, float2 p, float4 r) {
    float2 uv = (p - r.xy) / max(r.zw, 1);
    return any(uv < 0) || any(uv > 1) ? 0 : t.SampleLevel(smooth_, uv, 0).a;
}

void write(inout float4 dst, Texture2D t, float2 p, float4 r, float4 l, float3 hue, float glow) {
    float reach = size.y * 0.14;
    if (l.x < 0.004 || any(p < r.xy - reach) || any(p > r.xy + r.zw + reach)) return;
    if (glow > 0.01) {
        float halo = 0;
        for (int i = 0; i < 16; i++) {     // two rings around the pixel make a cheap blur
            float2 s; sincos(i * 0.7854 + (i / 8) * 0.39, s.y, s.x);
            halo += glyphs(t, p + s * reach * (i < 8 ? 0.4 : 0.85), r) * (i < 8 ? 0.085 : 0.04);
        }
        over(dst, lerp(hue, 1, 0.35), halo * glow * l.x);
    }
    float o = size.y / 48;
    float shadow = glyphs(t, p - float2(0, o), r) + glyphs(t, p - float2(o, 0), r)
                 + glyphs(t, p + float2(o, 0), r) + glyphs(t, p + float2(0, o * 0.5), r);
    over(dst, 0, shadow * 0.2 * l.x * (1 - 0.7 * glow));
    float u = (p.x - r.x) / max(r.z, 1);
    float sung = smoothstep(u - 0.06, u + 0.06, l.y * 1.12 - 0.06);
    over(dst, lerp(lerp(hue, 1, 0.6), 1, sung), glyphs(t, p, r) * l.x * lerp(0.72, 1, sung));
}

float4 ps(float4 pos : SV_Position) : SV_Target {
    float2 p = pos.xy;
    float u = p.x / size.x, x = p.x / size.y, y = p.y / size.y, px = 1 / size.y, width = size.x / size.y;
    float mask = smoothstep(0, 0.9, min(x, width - x)) * smoothstep(0, 0.14, open * 1.14 - abs(u - 0.5) * 2) * fade;
    if (mask <= 0) return 0;

    float was = smoothstep(-0.5, 0.5, x - crest);   // 1 where the previous song still shows
    float3 hue = lerp(tint(color, u), tint(old_color, u), was);
    float4 c = 0;

    // Dark glass. It hangs from the screen edge and fades out downwards, later where there is text to read.
    float words = smoothstep(1.6, 0, abs(x - width * 0.5) - lyric_half) * lyric_dark;
    float dark = max(words, smoothstep(1.2, 0, x - title_end) * title_dark);
    float solid = lerp(glass, lerp(glass, 1, 0.64 * saturate(glass * 2)), dark);
    over(c, hue * 0.07, solid * smoothstep(1, lerp(0.1, 0.82, dark), y / max(drop, 0.035)));

    // One line. It rests on the screen edge and hangs down where there is sound: bass left, treble right.
    float at = (x - spectrum_from) / (width - 0.9 - spectrum_from);
    float level = spectrum(saturate(at)) * smoothstep(0, 0.09, at) * smoothstep(1, 0.92, at);
    float swell = exp(-pow((x - crest) / 1.3, 2)) * changing;
    float sag = 1.6 * max(drop * (1 - drop), 0);         // opening and closing, the line swings down once
    float depth = 0.9 * (1 - (1 - level * 0.85) * (1 - swell * 0.78) * (1 - sag)) * drop;   // blended, so it never leaves the bar
    float tip = 0.02 + depth;
    float calm = lerp(1, behind, words * (1 - swell));   // the wave steps back behind the lyrics
    float slope = ddx(tip) * size.y, d = (y - tip) * size.y / sqrt(1 + slope * slope);
    float fill = saturate(y / max(tip, px)) * smoothstep(px, -px, y - tip);
    over(c, hue, fill * (0.42 + 0.4 * swell) * calm);
    float risen = saturate(depth * 9);
    over(c, hue, exp(-abs(d) / (size.y * 0.05)) * (0.10 + 0.5 * swell) * max(risen, 1 - drop) * calm);
    over(c, lerp(hue, 1, 0.35 + 0.5 * swell), exp(-d * d / 1.5) * lerp(0.35, 0.95, max(risen, 1 - saturate(drop))) * calm);

    // Snares and claps light the lyrics from behind.
    float2 e = float2(max(abs(x - width * 0.5) - lyric_half, 0) / 2.0, (y - 0.36) / 0.34);
    over(c, hue, exp(-dot(e, e) * 1.6) * snare * 0.5);

    // The crest pushes down the words it passes.
    float2 q = p - float2(0, swell * size.y * 0.05);
    float lyric = lerp(1, was, changing);
    write(c, text[4], q, rect[5], look[5] * float4(lyric, 1, 1, 1), hue, snare);
    write(c, text[5], q, rect[6], look[6] * float4(lyric, 1, 1, 1), hue, snare);
    write(c, text[6], q, rect[7], look[7] * float4(lyric, 1, 1, 1), hue, snare);
    write(c, text[7], q, rect[8], look[8] * float4(lyric, 1, 1, 1), hue, snare);
    write(c, text[0], q, rect[1], look[1] * float4(1 - was, 1, 1, 1), hue, 0);
    write(c, text[1], q, rect[2], look[2] * float4(1 - was, 1, 1, 1), hue, 0);
    write(c, text[2], q, rect[3], look[3] * float4(was, 1, 1, 1), hue, 0);
    write(c, text[3], q, rect[4], look[4] * float4(was, 1, 1, 1), hue, 0);

    // Cover: rounded rectangle. Kicks push light out from behind it.
    float2 half_ = rect[0].zw * 0.5, d2 = abs(p - rect[0].xy - half_) - half_;
    float round_ = min(half_.x, half_.y) * 0.26;
    d2 += round_;
    float edge = length(max(d2, 0)) + min(max(d2.x, d2.y), 0) - round_;
    over(c, hue, exp(-max(edge, 0) / (size.y * (0.05 + 0.20 * kick))) * (0.18 + 0.75 * kick) * smoothstep(1, 0.75, y) * look[0].x);
    over(c, cover.SampleLevel(smooth_, (p - rect[0].xy) / max(rect[0].zw, 1), 0).rgb, smoothstep(0.7, -0.7, edge) * look[0].x);
    return c * mask;
}
