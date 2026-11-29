// "Peelable Stickers" — port of the Framer code component used on /work/work-gecko.
//
// De-minified from the production Framer bundle (scripts in the build scratchpad): the algorithm,
// WebGL shaders, peel geometry, drag/keyboard handling, sticker designs and materials are unchanged.
// Differences from the Framer original:
//   - Framer-only plumbing (property controls, static-renderer SVG fallback, editor-canvas check) removed.
//   - The Web Audio sound engine is not ported (the site sets `sound: false`); createSoundEngine() is a
//     silent stand-in so the code paths stay intact.
//   - safeImageUrl() accepts same-origin /assets/ URLs instead of Framer's CDN image URLs.
//
// Rendering overview: every sticker owns a 2D <canvas>. A single shared, offscreen WebGL context
// (createSharedRenderer) draws the bent sticker mesh + soft shadow for one sticker at a time and copies
// the result into that sticker's canvas. Peel state lives in a ref (motionRef) and is animated with rAF.
// Hook dependency lists are kept exactly as in the original component.
/* eslint-disable react-hooks/exhaustive-deps */

import { useState, useRef, useEffect, useMemo, useLayoutEffect } from 'react';
import { GECKO_STICKER_BOARD } from './stickersData.js';
function createSoundEngine() {
  const noop = () => {};
  return {
    unlock: () => Promise.resolve(false),
    pickup: noop,
    drag: noop,
    detach: noop,
    drop: noop,
    stop: noop,
    dispose: noop
  };
}
const clamp = (e2, t2 = 0, n2 = 1) => Number.isFinite(e2) ? Math.min(n2, Math.max(t2, e2)) : t2;
const clampRange = (e2, t2, n2) => Math.min(n2, Math.max(t2, Number.isFinite(e2) ? e2 : t2));
const VERTEX_SHADER = `
precision highp float;
attribute vec2 aUV;
uniform float uArtWidth;
uniform float uImageAspect;
uniform float uCanvasAspect;
uniform vec2 uBend;
uniform float uPeelLine;
uniform float uRadius;
uniform float uCurlAngle;
uniform float uElevation;
uniform float uShadowPass;
uniform vec2 uShadowJitter;
varying vec2 vUV;
varying vec3 vNormal;
varying float vHeight;

void main() {
    vUV = aUV;
    // Work in artwork-width coordinates, with screen-positive Y. Rendering is
    // orthographic so the CPU grip solver and the visible surface agree exactly.
    vec2 point = vec2(aUV.x - 0.5, (0.5 - aUV.y) / uImageAspect);
    vec2 direction = uBend;
    float distancePastFold = max(0.0, dot(point, direction) - uPeelLine);
    float angle = min(distancePastFold / uRadius, uCurlAngle);
    float tail = max(0.0, distancePastFold - uCurlAngle * uRadius);
    float curvedDistance = sin(angle) * uRadius + cos(angle) * tail;
    float height = (1.0 - cos(angle)) * uRadius + sin(angle) * tail + uElevation;
    vec2 bentPoint = point + direction * (curvedDistance - distancePastFold);
    vNormal = vec3(-direction.x * sin(angle), direction.y * sin(angle), cos(angle));
    vHeight = height;
    if (uShadowPass > 0.5) {
        bentPoint += vec2(0.009, 0.015) + height * vec2(0.23, 0.42)
                   + uShadowJitter * (0.009 + height * 0.13);
    }
    gl_Position = vec4(
        bentPoint.x * uArtWidth * 2.0 / uCanvasAspect,
        -bentPoint.y * uArtWidth * 2.0,
        uShadowPass > 0.5 ? 0.8 : -height * 0.4,
        1.0
    );
}
`;
const FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D uArtwork;
uniform vec2 uTexel;
uniform vec2 uLight;
uniform float uMaterial;
uniform float uWear;
uniform float uShadowPass;
uniform float uImageAspect;
uniform vec2 uBend;
uniform float uPeelLine;
uniform float uRadius;
uniform float uCurlAngle;
uniform float uFoldDetail;
uniform vec2 uCreaseNormal;
uniform float uCreaseLine;
uniform float uCreaseStrength;
uniform float uArtPixel;
varying vec2 vUV;
varying vec3 vNormal;
varying float vHeight;

float randomValue(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

vec3 rainbow(float t) {
    return 0.58 + 0.42 * cos(6.2831853 * (vec3(0.02, 0.35, 0.67) + t));
}

// Analytic height derivatives for a narrow compression ridge. Its slight
// waviness follows the paper fibres, not the pointer, so the material stays put.
// These are surface-normal details only: the exact grip geometry is unchanged.
vec2 ridgeGradient(vec2 point, vec2 direction, float line, float width, float amplitude) {
    vec2 tangent = vec2(-direction.y, direction.x);
    float lateral = dot(point, tangent);
    float waviness = sin(lateral * 39.0) * 0.0011 + sin(lateral * 91.0) * 0.0005;
    float wavinessSlope = cos(lateral * 39.0) * 0.0429 + cos(lateral * 91.0) * 0.0455;
    float distance = (dot(point, direction) - line + waviness) / width;
    float slope = -distance * exp(-0.5 * distance * distance) * amplitude / width;
    return (direction + tangent * wavinessSlope) * slope;
}

// Small lateral wrinkles occur where the peel bends toward the free side edges.
// Both derivatives include their envelope, keeping the raised fibres continuous.
vec2 wrinkleGradient(vec2 point, vec2 direction, float distance, float amplitude) {
    vec2 tangent = vec2(-direction.y, direction.x);
    float lateral = dot(point, tangent);
    float support = max(0.01, (abs(tangent.x) + abs(tangent.y) / uImageAspect) * 0.5);
    float sideT = clamp((abs(lateral) / support - 0.38) / 0.56, 0.0, 1.0);
    float side = sideT * sideT * (3.0 - 2.0 * sideT);
    float sideSlope = 6.0 * sideT * (1.0 - sideT) * sign(lateral) / (support * 0.56);
    float attachT = clamp(distance / 0.022, 0.0, 1.0);
    float attached = attachT * attachT * (3.0 - 2.0 * attachT);
    float attachedSlope = 6.0 * attachT * (1.0 - attachT) / 0.022;
    float spread = uRadius * 1.4 + 0.035;
    float longitudinal = (distance - uRadius * 0.9 - 0.022) / spread;
    float envelope = exp(-longitudinal * longitudinal);
    float envelopeSlope = -2.0 * longitudinal * envelope / spread;
    float phase = lateral * 112.0 + distance * 27.0 + sin(lateral * 29.0) * 0.7;
    float wave = sin(phase) * 0.68 + sin(phase * 0.47 + 1.7) * 0.32;
    float waveSlope = cos(phase) * 0.68 + cos(phase * 0.47 + 1.7) * 0.1504;
    float along = ((envelopeSlope * attached + envelope * attachedSlope) * wave
                + envelope * attached * waveSlope * 27.0) * side;
    float across = envelope * attached * (sideSlope * wave
                 + side * waveSlope * (112.0 + cos(lateral * 29.0) * 20.3));
    return (direction * along + tangent * across) * amplitude;
}

void main() {
    vec4 artwork = texture2D(uArtwork, vUV);
    if (artwork.a < 0.012) discard;
    if (uShadowPass > 0.5) {
        float opacity = artwork.a * 0.028 / (1.0 + vHeight * 2.0);
        gl_FragColor = vec4(vec3(0.17, 0.14, 0.10) * opacity, opacity);
        return;
    }
    vec2 point = vec2(vUV.x - 0.5, (0.5 - vUV.y) / uImageAspect);
    vec2 tangent = vec2(-uBend.y, uBend.x);
    float pastFold = dot(point, uBend) - uPeelLine;
    float surfaceAngle = min(max(0.0, pastFold) / uRadius, uCurlAngle);
    float sine = sin(surfaceAngle), cosine = cos(surfaceAngle);
    vec3 baseNormal = vec3(-uBend.x * sine, uBend.y * sine, cosine);
    vec3 alongSurface = vec3(uBend.x * cosine, -uBend.y * cosine, sine);
    vec3 acrossSurface = vec3(tangent.x, -tangent.y, 0.0);
    float pressureWidth = max(uArtPixel * 1.35, max(0.0055, uRadius * 0.13));
    float pressureHeight = uMaterial < 0.5 ? 0.0035 : (uMaterial > 1.5 ? 0.0029 : 0.0010);
    float wrinkleHeight = uMaterial < 0.5 ? 0.00095 : (uMaterial > 1.5 ? 0.00125 : 0.00016);
    float folding = uFoldDetail * smoothstep(0.06, 0.65, uCurlAngle);
    vec2 detail = ridgeGradient(point, uBend, uPeelLine + pressureWidth * 0.35,
                               pressureWidth, pressureHeight) * folding;
    detail += wrinkleGradient(point, uBend, pastFold, wrinkleHeight) * folding;

    // A shallow furrow with soft shoulders remains after bending. Moving the
    // light reverses its bright/dark sides; it is never painted into the artwork.
    float memoryWidth = max(uArtPixel * 1.20, 0.0048);
    float memoryHeight = uMaterial < 0.5 ? 0.0017 : (uMaterial > 1.5 ? 0.0020 : 0.00065);
    detail += (ridgeGradient(point, uCreaseNormal, uCreaseLine, memoryWidth, -memoryHeight)
             + ridgeGradient(point, uCreaseNormal, uCreaseLine, memoryWidth * 2.6, memoryHeight * 0.38))
             * uCreaseStrength;
    vec3 surfaceNormal = normalize(baseNormal - alongSurface * dot(detail, uBend)
                                             - acrossSurface * dot(detail, tangent));
    vec3 normal = gl_FrontFacing ? surfaceNormal : -surfaceNormal;
    vec3 light = normalize(vec3(uLight.x * 0.9 - 0.32, uLight.y * 0.75 + 0.55, 1.35));
    vec3 halfVector = normalize(light + vec3(0.0, 0.0, 1.0));
    float diffuse = max(0.0, dot(normal, light));
    float specular = max(0.0, dot(normal, halfVector));
    float grain = randomValue(floor(vUV / max(uTexel * 0.82, vec2(0.00025)))) - 0.5;
    vec3 base = artwork.rgb;
    vec3 color;

    if (!gl_FrontFacing) {
        // The adhesive backing stays quiet so the lifted edge reads as material.
        vec3 backing = uMaterial > 1.5 ? vec3(0.83, 0.85, 0.84) : vec3(0.93, 0.915, 0.87);
        float fiber = sin(vUV.y * 1150.0) * 0.007 + grain * 0.024;
        color = (backing + fiber + base * 0.018) * (0.72 + diffuse * 0.28);
        color += pow(specular, 28.0) * (uMaterial > 1.5 ? 0.17 : 0.025);
    } else {
        color = base * (uMaterial < 0.5 ? 0.76 + diffuse * 0.25 : 0.84 + diffuse * 0.17);
        if (uMaterial < 0.5) {
            // Uncoated stock: diffuse fibres, very broad and muted reflection.
            color += grain * 0.036 + pow(specular, 8.0) * 0.028;
        } else if (uMaterial < 1.5) {
            // Clear vinyl catches a soft moving light without washing the print out.
            float sheen = pow(specular, 42.0);
            float broad = pow(specular, 7.0);
            color = mix(color, vec3(1.0), sheen * 0.38 + broad * 0.055);
            color += grain * 0.008;
        } else {
            // Diffraction follows both the pointer and the actual surface normal.
            float phase = dot(vUV - 0.5, vec2(0.78, -0.5))
                        + dot(normal.xy, vec2(0.37, 0.23))
                        + dot(uLight, vec2(0.16, -0.11));
            vec3 foil = rainbow(phase * 1.85);
            float facing = 0.18 + 0.17 * pow(specular, 4.0);
            vec3 coated = base * (0.72 + foil * 0.50) + foil * 0.13;
            color = mix(color, coated, 0.82);
            color = mix(color, vec3(1.0), pow(specular, 56.0) * 0.50);
            color += grain * 0.018 + foil * facing * 0.10;
        }

        // Very small chips and hairline scratches; alpha silhouette is preserved.
        float inside = min(min(texture2D(uArtwork, vUV + vec2(uTexel.x * 2.0, 0.0)).a,
                               texture2D(uArtwork, vUV - vec2(uTexel.x * 2.0, 0.0)).a),
                           min(texture2D(uArtwork, vUV + vec2(0.0, uTexel.y * 2.0)).a,
                               texture2D(uArtwork, vUV - vec2(0.0, uTexel.y * 2.0)).a));
        float edgeWear = (1.0 - inside) * step(0.30, grain + 0.5);
        vec2 cell = floor(vUV * vec2(15.0, 87.0));
        float scratch = step(0.962, fract(vUV.y * 87.0 + randomValue(vec2(cell.x, 8.0))))
                      * step(0.91, randomValue(cell));
        color = mix(color, vec3(0.94, 0.925, 0.89), uWear * (edgeWear * 0.60 + scratch * 0.19));
    }
    // The rolled valley is gently occluded; the rest of the artwork stays true.
    color *= 1.0 - 0.075 * (1.0 - abs(baseNormal.z));
    gl_FragColor = vec4(clamp(color, 0.0, 1.0) * artwork.a, artwork.a);
}
`;
let sharedRenderer = null;
const DEFAULT_STICKERS = [{
  design: `framer`,
  label: `Framer`,
  subtitle: ``,
  color: `#111111`,
  ink: `#FFFFFF`,
  material: `vinyl`,
  width: 246,
  x: 19,
  y: 25,
  mobileX: 26,
  mobileY: 16,
  rotation: -18,
  wear: 0.06
}, {
  design: `figma`,
  label: `Figma`,
  subtitle: ``,
  color: `#FFFFFF`,
  ink: `#111111`,
  material: `vinyl`,
  width: 180,
  x: 47,
  y: 18,
  mobileX: 72,
  mobileY: 17,
  rotation: 17,
  wear: 0.03
}, {
  design: `notion`,
  label: `Notion`,
  subtitle: ``,
  color: `#FFFFFF`,
  ink: `#111111`,
  material: `paper`,
  width: 184,
  x: 78,
  y: 27,
  mobileX: 25,
  mobileY: 36,
  rotation: 9,
  wear: 0.13
}, {
  design: `react`,
  label: `React`,
  subtitle: ``,
  color: `#61DAFB`,
  ink: `#173B4B`,
  material: `vinyl`,
  width: 230,
  x: 65,
  y: 51,
  mobileX: 72,
  mobileY: 37,
  rotation: -22,
  wear: 0.04
}, {
  design: `claude`,
  label: `Claude`,
  subtitle: ``,
  color: `#D97757`,
  ink: `#FFFDF7`,
  material: `paper`,
  width: 226,
  x: 39,
  y: 48,
  mobileX: 30,
  mobileY: 55,
  rotation: -10,
  wear: 0.08
}, {
  design: `cursor`,
  label: `Cursor`,
  subtitle: ``,
  color: `#214DE7`,
  ink: `#FFFFFF`,
  material: `vinyl`,
  width: 194,
  x: 16,
  y: 64,
  mobileX: 23,
  mobileY: 76,
  rotation: -27,
  wear: 0.1
}, {
  design: `asterisk`,
  label: `Asterisk`,
  subtitle: ``,
  color: `#CED3D5`,
  ink: `#293242`,
  material: `foil`,
  width: 230,
  x: 44,
  y: 80,
  mobileX: 53,
  mobileY: 87,
  rotation: 12,
  wear: 0.08
}, {
  design: `save`,
  label: `Save`,
  subtitle: `v.03`,
  color: `#F36B38`,
  ink: `#382518`,
  material: `vinyl`,
  width: 202,
  x: 76,
  y: 81,
  mobileX: 81,
  mobileY: 75,
  rotation: -12,
  wear: 0.17
}, {
  design: `chatgpt`,
  label: `ChatGPT`,
  subtitle: ``,
  color: `#111111`,
  ink: `#FFFDF7`,
  material: `vinyl`,
  width: 184,
  x: 87,
  y: 54,
  mobileX: 76,
  mobileY: 56,
  rotation: 15,
  wear: 0.035
}];
const escapeXml = e2 => String(e2 ?? ``).replace(/[&<>"']/g, e3 => ({
  "&": `&amp;`,
  "<": `&lt;`,
  ">": `&gt;`,
  '"': `&quot;`,
  "'": `&apos;`
})[e3]);
const MEMO_OUTLINE = [[31, 24], [57, 29], [78, 22], [100, 27], [123, 23], [147, 28], [170, 21], [191, 25], [219, 20], [242, 26], [267, 22], [272, 57], [268, 88], [275, 116], [269, 148], [275, 177], [270, 205], [276, 239], [268, 271], [246, 267], [223, 275], [201, 270], [177, 277], [153, 272], [129, 278], [106, 272], [81, 277], [58, 271], [29, 275], [33, 244], [26, 213], [31, 186], [25, 154], [31, 123], [26, 91], [32, 61]];
const CURSOR_OUTLINE = [[46, 24], [252, 166], [168, 181], [209, 258], [171, 278], [128, 199], [72, 260]];
const SAVE_OUTLINE = [[51, 31], [219, 31], [268, 80], [268, 255], [256, 269], [44, 269], [31, 256], [31, 45]];
const ASTERISK_OUTLINE = Array.from({
  length: 8
}, (e2, t2) => {
  let n2 = t2 * Math.PI / 4 - Math.PI / 2;
  return [[Math.cos(n2 - 0.105) * 132 + 150, Math.sin(n2 - 0.105) * 132 + 150], [Math.cos(n2 + 0.105) * 132 + 150, Math.sin(n2 + 0.105) * 132 + 150], [Math.cos(n2 + Math.PI / 8) * 55 + 150, Math.sin(n2 + Math.PI / 8) * 55 + 150]];
}).flat();
const FRAMER_POLYGONS = [[[74, 27], [226, 27], [226, 103], [150, 103]], [[74, 103], [150, 103], [226, 179], [74, 179]], [[74, 179], [150, 179], [150, 255]]];
const FIGMA_PATHS = [`M66 234C66 210.804 84.804 192 108 192H150V234C150 257.196 131.196 276 108 276C84.804 276 66 257.196 66 234Z`, `M150 24V108H192C215.196 108 234 89.196 234 66C234 42.804 215.196 24 192 24H150Z`, `M233.65 150A42 42 0 1 1 149.65 150A42 42 0 1 1 233.65 150Z`, `M66 66C66 89.196 84.804 108 108 108H150V24H108C84.804 24 66 42.804 66 66Z`, `M66 150C66 173.196 84.804 192 108 192H150V108H108C84.804 108 66 126.804 66 150Z`];
const toPointList = e2 => e2.map(e3 => e3[0].toFixed(2) + `,` + e3[1].toFixed(2)).join(` `);
const toClipPolygon = e2 => `polygon(` + e2.map(e3 => (e3[0] / 3).toFixed(3) + `% ` + (e3[1] / 3).toFixed(3) + `%`).join(`,`) + `)`;
const arcPoints = (e2, t2, n2, r2 = 0, i2 = Math.PI * 2, a2 = 40) => Array.from({
  length: a2 + 1
}, (o2, s2) => [e2 + Math.cos(r2 + (i2 - r2) * s2 / a2) * n2, t2 + Math.sin(r2 + (i2 - r2) * s2 / a2) * n2]);
const FIGMA_OUTLINE = [[108, 15], [192, 15], ...arcPoints(192, 66, 51, -Math.PI / 2, Math.PI / 2, 16), ...arcPoints(191.65, 150, 51, -Math.PI / 2, Math.PI / 2, 16), [159, 201], [159, 234], ...arcPoints(108, 234, 51, 0, Math.PI, 16), [57, 192], [57, 108], ...arcPoints(108, 66, 51, Math.PI, Math.PI * 1.5, 8)];
const CLIP_PATHS = {
  framer: toClipPolygon([[66, 19], [234, 19], [234, 111], [170, 111], [234, 175], [234, 187], [158, 187], [158, 267], [66, 183], [66, 95], [128, 95], [66, 33]]),
  figma: toClipPolygon(FIGMA_OUTLINE),
  memo: toClipPolygon(MEMO_OUTLINE),
  cursor: toClipPolygon(CURSOR_OUTLINE),
  asterisk: toClipPolygon(ASTERISK_OUTLINE),
  save: toClipPolygon(SAVE_OUTLINE)
};
const toHitPoints = (e2, t2) => e2.flatMap(e3 => Array.from({
  length: t2 ? 12 : 1
}, (n2, r2) => {
  let i2 = r2 * Math.PI / 6;
  return [(e3[0] + Math.cos(i2) * t2 - 150) / 300, (e3[1] + Math.sin(i2) * t2 - 150) / 300];
}));
const HIT_POINTS = {
  framer: toHitPoints(FRAMER_POLYGONS.flat(), 8),
  figma: toHitPoints([...arcPoints(108, 66, 42), ...arcPoints(192, 66, 42), ...arcPoints(108, 150, 42), ...arcPoints(191.65, 150, 42), ...arcPoints(108, 234, 42), [150, 192], [150, 234]], 9),
  memo: toHitPoints(MEMO_OUTLINE, 1),
  cursor: toHitPoints(CURSOR_OUTLINE, 7),
  asterisk: toHitPoints(ASTERISK_OUTLINE, 5),
  save: toHitPoints(SAVE_OUTLINE, 6)
};
const REACT_PATHS = [`M18.91 6.633q-.367-.126-.74-.234.062-.252.115-.506c.56-2.72.194-4.912-1.058-5.634-1.2-.692-3.162.03-5.144 1.755q-.293.255-.572.525-.187-.18-.38-.352C9.053.344 6.97-.432 5.72.29 4.523.984 4.168 3.045 4.67 5.623q.077.383.17.762c-.293.084-.578.173-.85.268-2.435.85-3.99 2.18-3.99 3.56 0 1.425 1.67 2.855 4.206 3.72q.308.106.622.196-.102.407-.18.82c-.482 2.533-.106 4.545 1.09 5.235 1.234.712 3.306-.02 5.325-1.784q.24-.208.48-.442.302.293.62.568c1.956 1.682 3.886 2.36 5.08 1.67 1.235-.715 1.636-2.876 1.115-5.505q-.06-.3-.138-.614.218-.064.428-.133C21.285 13.07 23 11.657 23 10.213c0-1.386-1.605-2.725-4.09-3.58zM12.73 2.756c1.698-1.478 3.285-2.06 4.01-1.644.77.444 1.068 2.235.584 4.584q-.047.23-.103.457a23.538 23.538 0 0 0-3.076-.486A23.08 23.08 0 0 0 12.2 3.24q.258-.248.528-.484zM6.79 11.39q.313.604.653 1.19.347.6.722 1.183a20.922 20.922 0 0 1-2.12-.34c.204-.657.454-1.34.746-2.032zm0-2.31c-.286-.678-.53-1.345-.73-1.99.655-.147 1.355-.267 2.084-.358q-.366.57-.705 1.16-.34.586-.65 1.188zm.522 1.156q.454-.945.98-1.854.522-.91 1.114-1.775c.684-.052 1.385-.08 2.094-.08.712 0 1.414.028 2.098.08q.585.865 1.108 1.77.526.906.992 1.845-.46.948-.988 1.862-.523.908-1.104 1.78c-.682.05-1.387.074-2.106.074-.716 0-1.412-.022-2.082-.066q-.596-.87-1.124-1.783-.526-.91-.982-1.854zm8.25 2.34q.346-.603.666-1.22A20.867 20.867 0 0 1 17 13.38a20.852 20.852 0 0 1-2.145.365q.364-.578.706-1.17zm.656-3.495q-.318-.604-.66-1.196-.338-.582-.7-1.15c.733.093 1.436.216 2.097.367a20.96 20.96 0 0 1-.737 1.98zM11.51 3.945a21.013 21.013 0 0 1 1.354 1.634q-1.358-.065-2.718 0c.447-.59.905-1.138 1.365-1.634zM6.214 1.14c.77-.445 2.47.19 4.264 1.783.115.102.23.208.345.318a23.545 23.545 0 0 0-1.96 2.426 24.008 24.008 0 0 0-3.068.477q-.088-.352-.158-.71v.002c-.433-2.21-.146-3.876.577-4.294zM5.09 13.183q-.285-.082-.566-.177A8.324 8.324 0 0 1 1.84 11.58a2.03 2.03 0 0 1-.857-1.368c0-.837 1.248-1.905 3.33-2.63q.393-.138.792-.25a23.565 23.565 0 0 0 1.12 2.904 23.922 23.922 0 0 0-1.134 2.946zm5.326 4.48a8.322 8.322 0 0 1-2.575 1.61 2.03 2.03 0 0 1-1.612.062c-.725-.42-1.027-2.034-.616-4.2q.074-.385.168-.764a23.104 23.104 0 0 0 3.1.448 23.91 23.91 0 0 1 1.974 2.44q-.214.207-.438.403zm1.122-1.112c-.466-.502-.93-1.058-1.384-1.656q.66.026 1.346.026.703 0 1.388-.03a20.894 20.894 0 0 1-1.35 1.66zm5.967 1.367a2.03 2.03 0 0 1-.753 1.428c-.725.42-2.275-.126-3.947-1.564q-.287-.246-.578-.526a23.09 23.09 0 0 0 1.928-2.448 22.936 22.936 0 0 0 3.115-.48q.07.284.124.556a8.32 8.32 0 0 1 .11 3.035zm.834-4.907c-.127.042-.256.082-.388.12a23.06 23.06 0 0 0-1.164-2.913 23.05 23.05 0 0 0 1.12-2.87c.234.067.463.14.683.215 2.13.732 3.428 1.816 3.428 2.65 0 .89-1.403 2.044-3.68 2.798z`, `M11.5 8.159a2.054 2.054 0 1 1-2.054 2.052A2.054 2.054 0 0 1 11.5 8.16`];
const WEBFLOW_PATHS = [`M1080 0L735.386 673.684H411.695L555.916 394.481H549.445C430.464 548.934 252.942 650.61 -0.000488281 673.684V398.344C-0.000488281 398.344 161.813 388.787 256.938 288.776H-0.000488281V0.0053214H288.771V237.515L295.252 237.489L413.254 0.0053214H631.644V236.009L638.126 235.999L760.555 0H1080Z`];
const NOTION_PATHS = [`M6.017 4.313l55.333 -4.087c6.797 -0.583 8.543 -0.19 12.817 2.917l17.663 12.443c2.913 2.14 3.883 2.723 3.883 5.053v68.243c0 4.277 -1.553 6.807 -6.99 7.193L24.467 99.967c-4.08 0.193 -6.023 -0.39 -8.16 -3.113L3.3 79.94c-2.333 -3.113 -3.3 -5.443 -3.3 -8.167V11.113c0 -3.497 1.553 -6.413 6.017 -6.8z`, `M61.35 0.227l-55.333 4.087C1.553 4.7 0 7.617 0 11.113v60.66c0 2.723 0.967 5.053 3.3 8.167l13.007 16.913c2.137 2.723 4.08 3.307 8.16 3.113l64.257 -3.89c5.433 -0.387 6.99 -2.917 6.99 -7.193V20.64c0 -2.21 -0.873 -2.847 -3.443 -4.733L74.167 3.143c-4.273 -3.107 -6.02 -3.5 -12.817 -2.917zM25.92 19.523c-5.247 0.353 -6.437 0.433 -9.417 -1.99L8.927 11.507c-0.77 -0.78 -0.383 -1.753 1.557 -1.947l53.193 -3.887c4.467 -0.39 6.793 1.167 8.54 2.527l9.123 6.61c0.39 0.197 1.36 1.36 0.193 1.36l-54.933 3.307 -0.68 0.047zM19.803 88.3V30.367c0 -2.53 0.777 -3.697 3.103 -3.893L86 22.78c2.14 -0.193 3.107 1.167 3.107 3.693v57.547c0 2.53 -0.39 4.67 -3.883 4.863l-60.377 3.5c-3.493 0.193 -5.043 -0.97 -5.043 -4.083zm59.6 -54.827c0.387 1.75 0 3.5 -1.75 3.7l-2.91 0.577v42.773c-2.527 1.36 -4.853 2.137 -6.797 2.137 -3.107 0 -3.883 -0.973 -6.21 -3.887l-19.03 -29.94v28.967l6.02 1.363s0 3.5 -4.857 3.5l-13.39 0.777c-0.39 -0.78 0 -2.723 1.357 -3.11l3.497 -0.97v-38.3L30.48 40.667c-0.39 -1.75 0.58 -4.277 3.3 -4.473l14.367 -0.967 19.8 30.327v-26.83l-5.047 -0.58c-0.39 -2.143 1.163 -3.7 3.103 -3.89l13.4 -0.78z`];
const REACT_OUTLINE = Array.from({
  length: 144
}, (e2, t2) => {
  let n2 = t2 * Math.PI / 72;
  let r2 = Math.max(...[0, Math.PI / 3, Math.PI * 2 / 3].map(e3 => 1 / Math.sqrt((Math.cos(n2 - e3) / 120.75) ** 2 + (Math.sin(n2 - e3) / 43.05) ** 2))) + 7;
  return [150 + Math.cos(n2) * r2, 150 + Math.sin(n2) * r2];
});
const NOTION_OUTLINE = [[39, 44], [182, 34], [217, 39], [261, 70], [261, 246], [245, 260], [91, 269], [70, 262], [39, 220]];
const COMMAND_OUTLINE = [[64, 34], [236, 34], [254, 50], [277, 230], [276, 246], [255, 260], [45, 260], [24, 246], [23, 230], [46, 50]];
const WEBFLOW_OUTLINE = [[28, 74], [93.26, 74], [93.26, 127.68], [94.73, 127.68], [121.4, 74], [170.74, 74], [170.74, 127.34], [172.22, 127.34], [199.89, 74], [272.08, 74], [194.2, 226.25], [121.04, 226.25], [153.64, 163.15], [152.17, 163.15], [127, 191], [95, 213], [62, 223], [28, 226.25], [28, 164.03], [53, 159], [74, 147], [86.1, 139.27], [28, 139.27]];
Object.assign(CLIP_PATHS, {
  react: toClipPolygon(REACT_OUTLINE),
  notion: toClipPolygon(NOTION_OUTLINE),
  webflow: toClipPolygon(WEBFLOW_OUTLINE),
  command: toClipPolygon(COMMAND_OUTLINE)
});
Object.assign(HIT_POINTS, {
  react: toHitPoints(REACT_OUTLINE, 0),
  notion: toHitPoints(NOTION_OUTLINE, 8),
  webflow: toHitPoints(WEBFLOW_OUTLINE, 7),
  command: toHitPoints(COMMAND_OUTLINE, 6)
});
const CLAUDE_PATH = `M54.375 118.75L56.125 111L58.125 101L59.75 93L61.25 83.125L62.125 79.875L62 79.625L61.375 79.75L53.875 90L42.5 105.375L33.5 114.875L31.375 115.75L27.625 113.875L28 110.375L30.125 107.375L42.5 91.5L50 81.625L54.875 76L54.75 75.25H54.5L21.5 96.75L15.625 97.5L13 95.125L13.375 91.25L14.625 90L24.5 83.125L49.125 69.375L49.5 68.125L49.125 67.5H47.875L43.75 67.25L29.75 66.875L17.625 66.375L5.75 65.75L2.75 65.125L0 61.375L0.25 59.5L2.75 57.875L6.375 58.125L14.25 58.75L26.125 59.5L34.75 60L47.5 61.375H49.5L49.75 60.5L49.125 60L48.625 59.5L36.25 51.25L23 42.5L16 37.375L12.25 34.75L10.375 32.375L9.625 27.125L13 23.375L17.625 23.75L18.75 24L23.375 27.625L33.25 35.25L46.25 44.875L48.125 46.375L49 45.875V45.5L48.125 44.125L41.125 31.375L33.625 18.375L30.25 13L29.375 9.75C29.0417 8.625 28.875 7.375 28.875 6L32.75 0.750006L34.875 0L40.125 0.750006L42.25 2.625L45.5 10L50.625 21.625L58.75 37.375L61.125 42.125L62.375 46.375L62.875 47.75H63.75V47L64.375 38L65.625 27.125L66.875 13.125L67.25 9.125L69.25 4.375L73.125 1.87501L76.125 3.25L78.625 6.875L78.25 9.125L76.875 18.75L73.875 33.875L72 44.125H73.125L74.375 42.75L79.5 36L88.125 25.25L91.875 21L96.375 16.25L99.25 14H104.625L108.5 19.875L106.75 26L101.25 33L96.625 38.875L90 47.75L86 54.875L86.375 55.375H87.25L102.125 52.125L110.25 50.75L119.75 49.125L124.125 51.125L124.625 53.125L122.875 57.375L112.625 59.875L100.625 62.25L82.75 66.5L82.5 66.625L82.75 67L90.75 67.75L94.25 68H102.75L118.5 69.125L122.625 71.875L125 75.125L124.625 77.75L118.25 80.875L109.75 78.875L89.75 74.125L83 72.5H82V73L87.75 78.625L98.125 88L111.25 100.125L111.875 103.125L110.25 105.625L108.5 105.375L97 96.625L92.5 92.75L82.5 84.375H81.875V85.25L84.125 88.625L96.375 107L97 112.625L96.125 114.375L92.875 115.5L89.5 114.875L82.25 104.875L74.875 93.5L68.875 83.375L68.25 83.875L64.625 121.625L63 123.5L59.25 125L56.125 122.625L54.375 118.75Z`;
const CHATGPT_PATH = `M508.749 317.399C516.777 287.314 508.991 253.884 485.389 230.282C461.788 206.681 428.36 198.895 398.273 206.923C376.231 184.928 343.39 174.956 311.148 183.596C278.906 192.234 255.45 217.292 247.36 247.361C217.291 255.451 192.233 278.91 183.595 311.149C174.957 343.391 184.927 376.232 206.924 398.274C198.896 428.359 206.683 461.789 230.284 485.391C253.885 508.992 287.313 516.779 317.401 508.75C339.442 530.745 372.286 540.717 404.525 532.079C436.767 523.441 460.223 498.384 468.313 468.315C498.383 460.224 523.44 436.766 532.078 404.526C540.716 372.285 530.747 339.443 508.749 317.402V317.399ZM470.899 244.776C486.892 260.77 493.488 282.601 490.687 303.412L415.577 260.046C412.411 258.218 408.509 258.218 405.345 260.046L317.401 310.82V277.526C317.401 275.191 318.652 273.005 320.676 271.837L387.644 233.174C414.178 218.353 448.346 222.223 470.901 244.776H470.899ZM357.837 311.144L398.275 334.491V381.185L357.837 404.532L317.398 381.185V334.491L357.837 311.144ZM264.776 269.693C265.207 239.305 285.644 211.649 316.453 203.393C338.3 197.54 360.505 202.744 377.127 215.573L302.014 258.937C298.848 260.764 296.898 264.144 296.898 267.798V369.346L268.065 352.699C266.043 351.531 264.776 349.353 264.776 347.017V269.691V269.693ZM203.391 316.454C209.244 294.608 224.854 277.978 244.276 269.999V356.73C244.276 360.384 246.226 363.763 249.392 365.591L337.337 416.365L308.503 433.013C306.481 434.181 303.961 434.188 301.939 433.02L234.971 394.357C208.868 378.789 195.138 347.261 203.391 316.454ZM244.775 470.9C228.781 454.906 222.186 433.075 224.986 412.264L300.096 455.63C303.263 457.457 307.164 457.457 310.328 455.63L398.273 404.856V438.149C398.273 440.485 397.022 442.671 394.997 443.839L328.029 482.502C301.495 497.322 267.327 493.452 244.772 470.9H244.775ZM450.897 445.982C450.466 476.371 430.029 504.027 399.22 512.283C377.373 518.136 355.168 512.932 338.547 500.102L413.659 456.738C416.826 454.911 418.775 451.532 418.775 447.877V346.329L447.609 362.977C449.631 364.145 450.897 366.323 450.897 368.659V445.985V445.982ZM512.282 399.221C506.429 421.068 490.819 437.697 471.397 445.676V358.946C471.397 355.292 469.448 351.912 466.281 350.085L378.336 299.311L407.17 282.663C409.192 281.495 411.712 281.487 413.734 282.655L480.702 321.318C506.805 336.887 520.536 368.415 512.282 399.221Z`;
const CLAUDE_OUTLINE = pathToPoints(CLAUDE_PATH, 25, 25, 2);
const CHATGPT_OUTER_PATH = CHATGPT_PATH.split(`ZM`)[0] + `Z`;
const CHATGPT_OUTLINE = pathToPoints(CHATGPT_OUTER_PATH, -88.56, -88.56, 2 / 3);
Object.assign(CLIP_PATHS, {
  claude: toClipPolygon(CLAUDE_OUTLINE),
  chatgpt: toClipPolygon(CHATGPT_OUTLINE)
});
Object.assign(HIT_POINTS, {
  claude: toHitPoints(CLAUDE_OUTLINE, 6),
  chatgpt: toHitPoints(CHATGPT_OUTLINE, 7)
});
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
function resolveCurl(params, aspect = 1) {
  let imageAspect = clampRange(aspect, 0.1, 10);
  let nx = Number.isFinite(params.bendX) ? params.bendX : 0.7;
  let ny = Number.isFinite(params.bendY) ? params.bendY : -0.7;
  if (Math.hypot(nx, ny) < 1e-4) {
    nx = 0.7;
    ny = -0.7;
  }
  let length = Math.hypot(nx, ny);
  nx /= length;
  ny /= length;
  let support = (Math.abs(nx) + Math.abs(ny) / imageAspect) * 0.5;
  let radius = clampRange(params.radius ?? 0.055, 3e-3, 0.5);
  let angle = clampRange(params.curlAngle ?? Math.PI, 0, Math.PI);
  let line = Number.isFinite(params.peelLine) ? params.peelLine : support - clampRange(params.peel ?? params.lift ?? 0, 0, 1) * support * 2;
  return {
    nx,
    ny,
    maxSupport: support,
    minSupport: -support,
    radius,
    angle,
    line,
    elevation: clampRange(params.elevation ?? 0, 0, 2)
  };
}
function solvePeel(distance, bendX, bendY, aspect = 1, radius = 0.055, curlAngle = Math.PI) {
  let curl = resolveCurl({
    bendX,
    bendY,
    radius,
    curlAngle
  }, aspect);
  let pulled = Math.max(0, Number.isFinite(distance) ? distance : 0);
  let angle = Math.max(1e-3, curl.angle);
  let arcLength = angle * curl.radius;
  let arcSlack = curl.radius * (angle - Math.sin(angle));
  let peeled = 0;
  if (pulled <= arcSlack) {
    let e3 = 0;
    let t3 = arcLength;
    for (let n3 = 0; n3 < 24; n3++) {
      let n4 = (e3 + t3) / 2;
      if (n4 - curl.radius * Math.sin(n4 / curl.radius) < pulled) {
        e3 = n4;
      } else {
        t3 = n4;
      }
    }
    peeled = pulled === 0 ? 0 : (e3 + t3) / 2;
  } else {
    peeled = (pulled - Math.cos(angle) * arcLength + curl.radius * Math.sin(angle)) / Math.max(1e-7, 1 - Math.cos(angle));
  }
  let span = curl.maxSupport * 2;
  let peelLine = curl.maxSupport - peeled;
  return {
    peelLine,
    progress: clampRange(peeled / Math.max(1e-4, span), 0, 1),
    detached: peelLine <= curl.minSupport + 1e-5,
    fullBackfold: peeled >= span + arcLength,
    minSupport: curl.minSupport,
    maxSupport: curl.maxSupport,
    gripU: curl.maxSupport,
    peeledLength: peeled,
    normalX: curl.nx,
    normalY: curl.ny
  };
}
function projectPoint(point, params, aspect = 1) {
  let curl = resolveCurl(params, aspect);
  let pastFold = Math.max(0, point.x * curl.nx + point.y * curl.ny - curl.line);
  let angle = Math.min(pastFold / curl.radius, curl.angle);
  let tail = Math.max(0, pastFold - curl.angle * curl.radius);
  let curved = Math.sin(angle) * curl.radius + Math.cos(angle) * tail;
  let height = (1 - Math.cos(angle)) * curl.radius + Math.sin(angle) * tail;
  return {
    x: point.x + curl.nx * (curved - pastFold),
    y: point.y + curl.ny * (curved - pastFold),
    z: height + curl.elevation
  };
}
function createSharedRenderer() {
  let glCanvas = document.createElement(`canvas`);
  glCanvas.width = glCanvas.height = 1;
  let gl = glCanvas.getContext(`webgl`, {
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    depth: true,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: `low-power`
  });
  if (!gl) {
    return null;
  }
  let clients = new Set();
  let assets = new Map();
  let queue = new Set();
  let meshes = new Map();
  let program = null;
  let shaders = [];
  let uniforms = {};
  let uvAttrib = 0;
  let frameId = 0;
  let contextLost = false;
  let destroyed = false;
  let idleTimer = null;
  let maxSize = Math.min(2048, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE));
  let clampValue = clampRange;
  let fail = e3 => {
    if (!(e3.disposed || e3.painted)) {
      e3.settle(false);
      e3.options.onStatus?.(false);
      e3.options.onError?.();
    }
  };
  let releaseGl = () => {
    if (!gl.isContextLost()) {
      for (let e3 of assets.values()) {
        if (e3.texture) {
          gl.deleteTexture(e3.texture);
        }
      }
      for (let e3 of meshes.values()) {
        gl.deleteBuffer(e3.vertices);
        gl.deleteBuffer(e3.indices);
      }
      if (program) {
        gl.deleteProgram(program);
      }
      for (let e3 of shaders) {
        gl.deleteShader(e3);
      }
    }
    for (let e3 of assets.values()) {
      e3.texture = null;
    }
    meshes.clear();
    program = null;
    shaders = [];
    uniforms = {};
  };
  let initGl = () => {
    releaseGl();
    let e3 = (e4, n3) => {
      let r3 = gl.createShader(e4);
      if (!r3) {
        throw Error(`Sticker shader unavailable`);
      }
      shaders.push(r3);
      gl.shaderSource(r3, n3);
      gl.compileShader(r3);
      if (!gl.getShaderParameter(r3, gl.COMPILE_STATUS)) {
        throw Error(gl.getShaderInfoLog(r3) || `Sticker shader failed`);
      }
      return r3;
    };
    program = gl.createProgram();
    if (!program) {
      throw Error(`Sticker program unavailable`);
    }
    gl.attachShader(program, e3(gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(program, e3(gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw Error(gl.getProgramInfoLog(program) || `Sticker program failed`);
    }
    gl.useProgram(program);
    uvAttrib = gl.getAttribLocation(program, `aUV`);
    for (let e4 of [`uArtWidth`, `uImageAspect`, `uCanvasAspect`, `uBend`, `uPeelLine`, `uRadius`, `uCurlAngle`, `uElevation`, `uShadowPass`, `uShadowJitter`, `uArtwork`, `uTexel`, `uLight`, `uMaterial`, `uWear`, `uFoldDetail`, `uCreaseNormal`, `uCreaseLine`, `uCreaseStrength`, `uArtPixel`]) {
      uniforms[e4] = gl.getUniformLocation(program, e4);
    }
    gl.uniform1i(uniforms.uArtwork, 0);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  };
  let getMesh = e3 => {
    let n3 = meshes.get(e3);
    if (n3) {
      return n3;
    }
    let r3 = new Float32Array((e3 + 1) * (e3 + 1) * 2);
    let i3 = new Uint16Array(e3 * e3 * 6);
    let o3 = 0;
    let s3 = 0;
    for (let t3 = 0; t3 <= e3; t3++) {
      for (let n4 = 0; n4 <= e3; n4++) {
        r3[o3++] = n4 / e3;
        r3[o3++] = t3 / e3;
        if (t3 < e3 && n4 < e3) {
          let r4 = t3 * (e3 + 1) + n4;
          let a3 = r4 + 1;
          let o4 = r4 + e3 + 2;
          let c4 = r4 + e3 + 1;
          i3[s3++] = r4;
          i3[s3++] = a3;
          i3[s3++] = o4;
          i3[s3++] = r4;
          i3[s3++] = o4;
          i3[s3++] = c4;
        }
      }
    }
    let c3 = gl.createBuffer();
    let l3 = gl.createBuffer();
    if (!c3 || !l3) {
      if (c3) {
        gl.deleteBuffer(c3);
      }
      if (l3) {
        gl.deleteBuffer(l3);
      }
      throw Error(`Sticker mesh unavailable`);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, c3);
    gl.bufferData(gl.ARRAY_BUFFER, r3, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, l3);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, i3, gl.STATIC_DRAW);
    n3 = {
      vertices: c3,
      indices: l3,
      count: i3.length
    };
    meshes.set(e3, n3);
    return n3;
  };
  let getTexture = e3 => {
    if (e3.texture) {
      return e3.texture;
    }
    if (!e3.image || !e3.loaded) {
      throw Error(`Sticker image not loaded`);
    }
    let n3 = e3.image;
    let r3 = e3.image.naturalWidth;
    let i3 = e3.image.naturalHeight;
    if (r3 < 1 || i3 < 1) {
      throw Error(`Empty sticker image`);
    }
    if (Math.max(r3, i3) > maxSize) {
      let t3 = maxSize / Math.max(r3, i3);
      let a4 = document.createElement(`canvas`);
      a4.width = Math.max(1, Math.round(r3 * t3));
      a4.height = Math.max(1, Math.round(i3 * t3));
      let o3 = a4.getContext(`2d`);
      if (!o3) {
        throw Error(`Sticker image resize unavailable`);
      }
      o3.drawImage(e3.image, 0, 0, a4.width, a4.height);
      n3 = a4;
      r3 = a4.width;
      i3 = a4.height;
    }
    let a3 = gl.createTexture();
    if (!a3) {
      throw Error(`Sticker texture unavailable`);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, a3);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, n3);
      if (gl.isContextLost()) {
        throw Error(`Sticker context lost`);
      }
      if (gl.getError() !== gl.NO_ERROR) {
        throw Error(`Sticker texture upload failed`);
      }
    } catch (e4) {
      if (!gl.isContextLost()) {
        gl.deleteTexture(a3);
      }
      throw e4;
    }
    e3.texture = a3;
    e3.textureWidth = r3;
    e3.textureHeight = i3;
    return a3;
  };
  let signature = e3 => JSON.stringify([e3.width, e3.height, e3.dpr, e3.asset.aspect, e3.state]);
  let paint = n3 => {
    if (n3.disposed || !n3.asset.loaded || !program || contextLost || gl.isContextLost()) {
      return;
    }
    let r3 = signature(n3);
    if (!n3.force && n3.lastSignature === r3) {
      return;
    }
    let i3 = n3.state;
    let a3 = n3.asset;
    let s3 = n3.options;
    let u3 = clampValue(n3.dpr, 0.25, clampValue(s3.maxDpr ?? 2, 0.25, 3));
    let f3 = Math.min(u3, maxSize / n3.width, maxSize / n3.height);
    let p3 = Math.max(1, Math.round(n3.width * f3));
    let g3 = Math.max(1, Math.round(n3.height * f3));
    if (glCanvas.width < p3 || glCanvas.height < g3) {
      glCanvas.width = Math.max(glCanvas.width, p3);
      glCanvas.height = Math.max(glCanvas.height, g3);
    }
    let _3 = getTexture(a3);
    let v3 = getMesh(Math.round(clampValue(s3.segments ?? 64, 28, 96)));
    let S3 = n3.width / n3.height;
    let C3 = clampValue(s3.artworkScale ?? 0.3, 0.1, 0.9);
    let w3 = Math.min(C3, C3 * S3 / a3.aspect) * a3.aspect;
    let T3 = resolveCurl(i3, a3.aspect);
    gl.viewport(0, 0, p3, g3);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, v3.vertices);
    gl.enableVertexAttribArray(uvAttrib);
    gl.vertexAttribPointer(uvAttrib, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, v3.indices);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, _3);
    gl.uniform1f(uniforms.uArtWidth, w3);
    gl.uniform1f(uniforms.uImageAspect, a3.aspect);
    gl.uniform1f(uniforms.uCanvasAspect, S3);
    gl.uniform2f(uniforms.uTexel, 1 / a3.textureWidth, 1 / a3.textureHeight);
    gl.uniform2f(uniforms.uBend, T3.nx, T3.ny);
    gl.uniform1f(uniforms.uPeelLine, T3.line);
    gl.uniform1f(uniforms.uRadius, T3.radius);
    gl.uniform1f(uniforms.uCurlAngle, T3.angle);
    gl.uniform1f(uniforms.uElevation, T3.elevation);
    gl.uniform2f(uniforms.uLight, clampValue(i3.lightX, -1, 1), -clampValue(i3.lightY, -1, 1));
    gl.uniform1f(uniforms.uMaterial, i3.material === `foil` ? 2 : +(i3.material === `vinyl`));
    gl.uniform1f(uniforms.uWear, clampValue(i3.wear, 0, 1));
    gl.uniform1f(uniforms.uFoldDetail, clampValue(i3.foldDetail ?? 1, 0, 1));
    let E3 = Number.isFinite(i3.creaseX) ? i3.creaseX : T3.nx;
    let D3 = Number.isFinite(i3.creaseY) ? i3.creaseY : T3.ny;
    let O3 = Math.hypot(E3, D3);
    if (O3 < 1e-4) {
      E3 = T3.nx;
      D3 = T3.ny;
    } else {
      E3 /= O3;
      D3 /= O3;
    }
    gl.uniform2f(uniforms.uCreaseNormal, E3, D3);
    gl.uniform1f(uniforms.uCreaseLine, Number.isFinite(i3.creaseLine) ? i3.creaseLine : 0);
    gl.uniform1f(uniforms.uCreaseStrength, clampValue(i3.creaseStrength ?? 0, 0, 1));
    gl.uniform1f(uniforms.uArtPixel, 1 / Math.max(1, w3 * g3));
    if (s3.shadows) {
      let e3 = Math.round(clampValue(s3.shadowSamples ?? 9, 1, 24));
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.uniform1f(uniforms.uShadowPass, 1);
      for (let n4 = 0; n4 < e3; n4++) {
        let r4 = n4 * 2.399963229728653;
        let i4 = Math.sqrt((n4 + 0.5) / e3);
        gl.uniform2f(uniforms.uShadowJitter, Math.cos(r4) * i4, Math.sin(r4) * i4);
        gl.drawElements(gl.TRIANGLES, v3.count, gl.UNSIGNED_SHORT, 0);
      }
      gl.depthMask(true);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.uniform1f(uniforms.uShadowPass, 0);
    gl.uniform2f(uniforms.uShadowJitter, 0, 0);
    gl.drawElements(gl.TRIANGLES, v3.count, gl.UNSIGNED_SHORT, 0);
    if (gl.isContextLost()) {
      return;
    }
    if (n3.canvas.width !== p3 || n3.canvas.height !== g3) {
      n3.canvas.width = p3;
      n3.canvas.height = g3;
    }
    n3.context.globalCompositeOperation = `copy`;
    n3.context.drawImage(glCanvas, 0, glCanvas.height - g3, p3, g3, 0, 0, p3, g3);
    n3.context.globalCompositeOperation = `source-over`;
    let k3 = !n3.painted;
    n3.painted = true;
    n3.force = false;
    n3.lastSignature = r3;
    n3.settle(true);
    if (k3) {
      n3.options.onStatus?.(true);
    }
    n3.options.onReady?.();
  };
  let schedule = () => {
    if (!frameId && !contextLost && !destroyed && queue.size) {
      frameId = requestAnimationFrame(flush);
    }
  };
  let request = e3 => {
    if (!(e3.disposed || destroyed || e3.asset.failed)) {
      if (e3.asset.loaded && (e3.force || e3.lastSignature !== signature(e3))) {
        queue.add(e3);
        schedule();
      }
    }
  };
  let flush = () => {
    frameId = 0;
    if (destroyed || contextLost || gl.isContextLost()) {
      return;
    }
    let e3 = performance.now();
    let n3 = 0;
    for (let r3 of queue) {
      queue.delete(r3);
      if (!r3.disposed) {
        try {
          paint(r3);
        } catch {
          if (!gl.isContextLost()) {
            fail(r3);
          }
        }
      }
      n3++;
      if (gl.isContextLost() || n3 >= 12 || performance.now() - e3 > 9) {
        break;
      }
    }
    schedule();
  };
  let onContextLost = e3 => {
    e3.preventDefault();
    contextLost = true;
    frameId &&= (cancelAnimationFrame(frameId), 0);
    for (let e4 of clients) {
      e4.force = true;
    }
    releaseGl();
  };
  let onContextRestored = () => {
    if (!destroyed) {
      try {
        initGl();
        contextLost = false;
        for (let e3 of clients) {
          e3.force = true;
          request(e3);
        }
      } catch {
        contextLost = true;
        for (let e3 of clients) {
          fail(e3);
        }
      }
    }
  };
  glCanvas.addEventListener(`webglcontextlost`, onContextLost);
  glCanvas.addEventListener(`webglcontextrestored`, onContextRestored);
  let destroy = () => {
    destroyed = true;
    if (frameId) {
      cancelAnimationFrame(frameId);
    }
    if (idleTimer) {
      clearTimeout(idleTimer);
    }
    glCanvas.removeEventListener(`webglcontextlost`, onContextLost);
    glCanvas.removeEventListener(`webglcontextrestored`, onContextRestored);
    queue.clear();
    releaseGl();
    for (let e3 of assets.values()) {
      if (e3.image) {
        e3.image.onload = null;
        e3.image.onerror = null;
      }
    }
    assets.clear();
    clients.clear();
    if (!gl.isContextLost()) {
      gl.getExtension(`WEBGL_lose_context`)?.loseContext();
    }
    if (sharedRenderer === api) {
      sharedRenderer = null;
    }
  };
  let api = {
    asset(e3, t3) {
      let n3 = assets.get(e3);
      if (n3) {
        return n3;
      }
      let i3 = {
        source: e3,
        image: null,
        aspect: t3,
        texture: null,
        textureWidth: 1,
        textureHeight: 1,
        loaded: false,
        failed: false,
        clients: new Set()
      };
      assets.set(e3, i3);
      return i3;
    },
    attach(e3) {
      idleTimer &&= (clearTimeout(idleTimer), null);
      clients.add(e3);
      e3.asset.clients.add(e3);
      let t3 = e3.asset;
      if (t3.failed) {
        fail(e3);
        return;
      }
      if (t3.loaded) {
        request(e3);
        return;
      }
      if (t3.image) {
        return;
      }
      if (!t3.source.startsWith(`data:image/svg+xml;charset=utf-8,`) && !safeImageUrl(t3.source)) {
        t3.failed = true;
        fail(e3);
        return;
      }
      let r3 = new Image();
      t3.image = r3;
      r3.crossOrigin = `anonymous`;
      r3.referrerPolicy = `no-referrer`;
      r3.onload = () => {
        if (!destroyed && t3.clients.size) {
          t3.loaded = true;
          t3.aspect = clampValue(r3.naturalWidth / Math.max(1, r3.naturalHeight), 0.1, 10);
          for (let e4 of t3.clients) {
            e4.force = true;
            request(e4);
          }
        }
      };
      r3.onerror = () => {
        t3.failed = true;
        for (let e4 of t3.clients) {
          fail(e4);
        }
      };
      r3.src = t3.source;
    },
    detach(e3) {
      queue.delete(e3);
      clients.delete(e3);
      e3.asset.clients.delete(e3);
      if (!e3.asset.clients.size) {
        if (e3.asset.texture && !gl.isContextLost()) {
          gl.deleteTexture(e3.asset.texture);
        }
        if (e3.asset.image) {
          e3.asset.image.onload = null;
          e3.asset.image.onerror = null;
        }
        e3.asset.texture = null;
        e3.asset.image = null;
        assets.delete(e3.asset.source);
      }
      if (!clients.size && !idleTimer) {
        idleTimer = setTimeout(destroy, 500);
      }
    },
    request
  };
  try {
    initGl();
  } catch {
    destroy();
    return null;
  }
  return api;
}
function createStickerRenderer(canvas, source, options = {}) {
  let settled = false;
  let resolveReady = () => {};
  let ready = new Promise(e3 => {
    resolveReady = e3;
  });
  let settle = e3 => {
    if (!settled) {
      settled = true;
      resolveReady(e3);
    }
  };
  let inert = {
    ready,
    draw: () => {},
    resize: () => {},
    dispose: () => settle(false),
    projectedGrip: (e3, t3) => projectPoint(e3, t3, options.sourceAspect ?? 1),
    getArtworkSize: () => ({
      width: 0,
      height: 0,
      aspect: options.sourceAspect ?? 1
    })
  };
  if (typeof window === "undefined" || !canvas || !source) {
    settle(false);
    return inert;
  }
  let context = canvas.getContext(`2d`, {
    alpha: true
  });
  if (!context) {
    settle(false);
    options.onStatus?.(false);
    options.onError?.();
    return inert;
  }
  sharedRenderer ||= createSharedRenderer();
  let shared = sharedRenderer;
  if (!shared) {
    settle(false);
    options.onStatus?.(false);
    options.onError?.();
    return inert;
  }
  let asset = shared.asset(source, clampRange(options.sourceAspect ?? 1, 0.1, 10));
  let client = {
    canvas,
    context,
    options,
    asset,
    width: 256,
    height: 256,
    dpr: window.devicePixelRatio || 1,
    disposed: false,
    painted: false,
    lastSignature: ``,
    force: true,
    settle,
    state: {
      peel: 0,
      bendX: 0.7,
      bendY: -0.7,
      lightX: 0,
      lightY: 0,
      material: `paper`,
      wear: 0.15
    }
  };
  shared.attach(client);
  return {
    ready,
    draw(e3) {
      if (!client.disposed) {
        client.state = {
          ...e3
        };
        shared.request(client);
      }
    },
    resize(e3, t3, n3 = window.devicePixelRatio || 1) {
      if (!client.disposed) {
        client.width = Math.max(1, Number.isFinite(e3) ? e3 : 256);
        client.height = Math.max(1, Number.isFinite(t3) ? t3 : 256);
        client.dpr = Number.isFinite(n3) ? n3 : 1;
        shared.request(client);
      }
    },
    getArtworkSize: () => {
      let e3 = clampRange(options.artworkScale ?? 0.3, 0.1, 0.9);
      let t3 = Math.min(e3, e3 * client.width / client.height / asset.aspect) * client.height;
      return {
        width: t3 * asset.aspect,
        height: t3,
        aspect: asset.aspect
      };
    },
    projectedGrip: (e3, t3) => projectPoint(e3, t3, asset.aspect),
    dispose() {
      if (!client.disposed) {
        client.disposed = true;
        settle(false);
        shared.detach(client);
      }
    }
  };
}
function pathToPoints(path, dx, dy, scale) {
  let i2 = path.match(/[MLHVCZ]|-?(?:\d*\.)?\d+(?:e[-+]?\d+)?/gi) || [];
  let a2 = [];
  let o2 = 0;
  let s2 = 0;
  let c2 = 0;
  let l2 = 0;
  let u2 = 0;
  let d2 = ``;
  let f2 = () => Number(i2[o2++]);
  let p2 = (e3, i3) => a2.push([dx + e3 * scale, dy + i3 * scale]);
  for (; o2 < i2.length;) {
    if (/^[MLHVCZ]$/i.test(i2[o2])) {
      d2 = i2[o2++].toUpperCase();
    }
    if (d2 === `M` || d2 === `L`) {
      s2 = f2();
      c2 = f2();
      if (d2 === `M`) {
        l2 = s2;
        u2 = c2;
        d2 = `L`;
      }
      p2(s2, c2);
    } else if (d2 === `H`) {
      s2 = f2();
      p2(s2, c2);
    } else if (d2 === `V`) {
      c2 = f2();
      p2(s2, c2);
    } else if (d2 === `C`) {
      let e3 = s2;
      let t3 = c2;
      let n3 = f2();
      let r3 = f2();
      let i3 = f2();
      let a3 = f2();
      let o3 = f2();
      let l3 = f2();
      for (let s3 = 1; s3 <= 12; s3++) {
        let c3 = s3 / 12;
        let u3 = 1 - c3;
        p2(u3 * u3 * u3 * e3 + 3 * u3 * u3 * c3 * n3 + 3 * u3 * c3 * c3 * i3 + c3 * c3 * c3 * o3, u3 * u3 * u3 * t3 + 3 * u3 * u3 * c3 * r3 + 3 * u3 * c3 * c3 * a3 + c3 * c3 * c3 * l3);
      }
      s2 = o3;
      c2 = l3;
    } else if (d2 === `Z`) {
      s2 = l2;
      c2 = u2;
      p2(s2, c2);
      d2 = ``;
    } else {
      break;
    }
  }
  return a2;
}
function safeImageUrl(e) {
  if (typeof e != 'string' || !e) {
    return null;
  }
  try {
    let t = new URL(e, window.location.href);
    return t.origin !== window.location.origin || t.username || t.password || !t.pathname.startsWith('/assets/') ? null : t.href;
  } catch {
    return null;
  }
}
function stickerArtwork(e2) {
  if (!CLIP_PATHS[e2.design]) {
    return fallbackArtwork(e2);
  }
  let t2 = escapeXml(e2.color);
  let n2 = escapeXml(e2.ink);
  let r2 = escapeXml(e2.label);
  let i2 = escapeXml(e2.subtitle);
  let a2 = ``;
  let o2 = ``;
  let s2 = ``;
  let c2 = Array.from({
    length: 76
  }, (e3, t3) => {
    let n3 = 17 + (t3 * 83 + t3 * t3 * 7) % 270;
    let r3 = 17 + (t3 * 47 + t3 * t3 * 3) % 270;
    let i3 = t3 % 7 == 0 ? 1.05 : 0.45;
    return `<circle cx="` + n3 + `" cy="` + r3 + `" r="` + i3 + `" fill="#3F382C" opacity="` + (t3 % 3 == 0 ? 0.09 : 0.045) + `"/>`;
  }).join(``);
  if (e2.design === `claude`) {
    o2 = `<g transform="translate(25 25) scale(2)"><path d="` + CLAUDE_PATH + `"/></g>`;
    a2 = `<use href="#cut" fill="#FFFDF7" stroke="#FFFDF7" stroke-width="6" stroke-linejoin="round"/><use href="#cut" fill="#D97757"/>`;
    a2 += `<g clip-path="url(#clip)">` + c2 + `</g>`;
  } else if (e2.design === `chatgpt`) {
    o2 = `<g transform="translate(-88.56 -88.56) scale(.666666667)"><path d="` + CHATGPT_OUTER_PATH + `"/></g>`;
    a2 = `<use href="#cut" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="21" stroke-linejoin="round"/>`;
    a2 += `<g transform="translate(-88.56 -88.56) scale(.666666667)"><path d="` + CHATGPT_PATH + `" fill="#111111"/></g>`;
  } else if (e2.design === `react`) {
    o2 = `<g transform="translate(29.25 42.567) scale(10.5)"><path d="` + (REACT_PATHS[0].split(`zM`)[0] + `z`) + `"/></g>`;
    a2 = `<use href="#cut" fill="#FFFDF7" stroke="#FFFDF7" stroke-width="1.333333" stroke-linejoin="round"/>`;
    a2 += `<g transform="translate(29.25 42.567) scale(10.5)" fill="#61DAFB">` + REACT_PATHS.map(e3 => `<path d="` + e3 + `"/>`).join(``) + `</g>`;
  } else if (e2.design === `notion`) {
    o2 = `<g transform="translate(39 34) scale(2.32)"><path d="` + NOTION_PATHS[0] + `"/></g>`;
    a2 = `<use href="#cut" fill="#FFFDF7" stroke="#FFFDF7" stroke-width="6.896552" stroke-linejoin="round"/>`;
    a2 += `<g transform="translate(39 34) scale(2.32)"><path d="` + NOTION_PATHS[0] + `" fill="#FFFFFF"/><path d="` + NOTION_PATHS[1] + `" fill="#111111" fill-rule="evenodd"/></g>`;
  } else if (e2.design === `webflow`) {
    o2 = `<g transform="translate(28 74) scale(.226)"><path d="` + WEBFLOW_PATHS[0] + `"/></g>`;
    a2 = `<use href="#cut" fill="#FFFDF7" stroke="#FFFDF7" stroke-width="61.946903" stroke-linejoin="round"/><use href="#cut" fill="#146EF5" fill-rule="evenodd"/>`;
  } else if (e2.design === `command`) {
    o2 = `<path d="M64 34H236Q251 34 254 50L277 230Q281 250 255 260H45Q19 250 23 230L46 50Q49 34 64 34Z"/>`;
    a2 = `<use href="#cut" fill="#FFFDF7" stroke="#FFFDF7" stroke-width="12" stroke-linejoin="round"/><use href="#cut" fill="#A9B392" stroke="#8C987B" stroke-width="1.3"/>`;
    a2 += `<path d="M64 34H236Q251 34 254 50L262 218H38L46 50Q49 34 64 34Z" fill="` + t2 + `"/>`;
    a2 += `<path d="M76 51H224Q232 51 233 60L244 201Q244 208 236 208H64Q56 208 56 201L67 60Q68 51 76 51Z" fill="#EFF4D9" stroke="#A6B48D" stroke-width="1.4"/>`;
    a2 += `<path d="M78 57H222M61 201H238" stroke="#FFFFFF" stroke-width="2" opacity=".8"/>`;
    a2 += `<g transform="translate(23 13) scale(.84)" stroke="` + n2 + `" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M116 111H98Q82 111 82 95Q82 79 98 79Q116 79 116 97V193Q116 211 98 211Q82 211 82 195Q82 179 98 179H202Q218 179 218 195Q218 211 202 211Q184 211 184 193V97Q184 79 202 79Q218 79 218 95Q218 111 202 111H116"/></g>`;
    a2 += `<text x="150" y="241" font-family="Courier New,monospace" font-size="10" letter-spacing="2" fill="#49563D">COMMAND</text><path d="M50 228H59M242 228H251" stroke="#6F7E5C" stroke-width="1.2"/>`;
    a2 += `<g clip-path="url(#clip)">` + c2 + `</g>`;
  } else if (e2.design === `framer`) {
    let e3 = FRAMER_POLYGONS.map(e4 => `<polygon points="` + toPointList(e4) + `"/>`).join(``);
    a2 = `<g fill="#FFFDF7" stroke="#FFFDF7" stroke-width="16" stroke-linejoin="round">` + e3 + `</g><g fill="#090909">` + e3 + `</g>`;
    a2 += `<path d="M75 22H223M69 111V174" fill="none" stroke="#FFFFFF" stroke-width="2" opacity=".9"/>`;
  } else if (e2.design === `figma`) {
    let e3 = [`#24CB71`, `#FF7237`, `#00B6FF`, `#FF3737`, `#874FFF`];
    a2 = `<g fill="#FFFFFF" stroke="#FFFFFF" stroke-width="18" stroke-linejoin="round">` + FIGMA_PATHS.map(e4 => `<path d="` + e4 + `"/>`).join(``) + `</g>`;
    a2 += FIGMA_PATHS.map((t3, n3) => `<path d="` + t3 + `" fill="` + e3[n3] + `"/>`).join(``);
  } else {
    if (e2.design === `memo`) {
      o2 = `<polygon points="` + toPointList(MEMO_OUTLINE) + `"/>`;
      s2 = `<pattern id="grid" width="22" height="22" patternUnits="userSpaceOnUse"><path d="M22 0H0V22" fill="none" stroke="#6E91BE" stroke-width=".65" opacity=".36"/></pattern>`;
      a2 = `<use href="#cut" fill="` + t2 + `" stroke="#EAE0C6" stroke-width="1.4"/>`;
      a2 += `<g clip-path="url(#clip)"><rect x="0" y="0" width="300" height="300" fill="url(#grid)"/><path d="M58 18V282" stroke="#CF7565" stroke-width="1" opacity=".47"/>` + c2;
      a2 += `<text x="82" y="67" text-anchor="start" font-family="Bradley Hand,Comic Sans MS,cursive" font-size="20" font-weight="600" transform="rotate(-4 82 67)">` + (r2 || `idea / 03`) + `</text>`;
      a2 += `<g stroke="` + n2 + `" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M84 100Q151 96 225 101L222 190Q155 187 86 192Z" stroke-width="2.5"/><path d="M86 117Q151 120 222 117M96 108H98M105 108H107M114 108H116" stroke-width="2"/><path d="M100 174L128 138L154 165L174 143L210 175Z" stroke-width="2.3"/><circle cx="192" cy="133" r="6" stroke-width="2"/><path d="M73 204Q115 230 161 210M153 207L162 210L156 220" stroke-width="2.6"/><path d="M198 220l7 8 17-21" stroke-width="3"/></g>`;
      a2 += `<text x="91" y="250" text-anchor="start" font-family="Bradley Hand,Comic Sans MS,cursive" font-size="17" transform="rotate(-5 91 250)">` + (i2 || `try this`) + `</text></g>`;
      a2 += `<path d="M33 31L58 36M243 266L266 261" stroke="#FFFFFF" stroke-width="2" opacity=".55"/>`;
    } else if (e2.design === `cursor`) {
      o2 = `<polygon points="` + toPointList(CURSOR_OUTLINE) + `"/>`;
      a2 = `<use href="#cut" fill="#FFFDF7" stroke="#FFFDF7" stroke-width="14" stroke-linejoin="round"/><use href="#cut" fill="` + t2 + `"/>`;
      a2 += `<g clip-path="url(#clip)"><path d="M58 47L228 164L154 178" stroke="#90A7FF" stroke-width="2" opacity=".68" fill="none"/>` + c2 + `</g>`;
      a2 += `<path d="M174 261L187 254" stroke="#102C9A" stroke-width="2" opacity=".45"/>`;
    } else if (e2.design === `asterisk`) {
      o2 = `<polygon points="` + toPointList(ASTERISK_OUTLINE) + `"/>`;
      s2 = `<linearGradient id="silver" x1=".1" y1="0" x2=".9" y2="1"><stop stop-color="#EFF2F0"/><stop offset=".24" stop-color="#A6B0B8"/><stop offset=".46" stop-color="#F9FAF6"/><stop offset=".55" stop-color="#BAC6D1"/><stop offset=".77" stop-color="#DFDDE6"/><stop offset="1" stop-color="#929DA6"/></linearGradient><linearGradient id="prism" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#8FA8D8"/><stop offset=".32" stop-color="#DFDDD3"/><stop offset=".57" stop-color="#BEA4D3"/><stop offset=".8" stop-color="#A4D5C4"/><stop offset="1" stop-color="#F0DFB4"/></linearGradient>`;
      a2 = `<use href="#cut" fill="#FFFDF7" stroke="#FFFDF7" stroke-width="10" stroke-linejoin="round"/><use href="#cut" fill="url(#silver)" stroke="#A7ADB3" stroke-width=".8" stroke-linejoin="round"/>`;
      a2 += `<g clip-path="url(#clip)"><rect width="300" height="300" fill="url(#prism)" opacity=".32"/><path d="M-20 254L257-20M0 278L278 0M22 300L300 22" stroke="#FFFFFF" stroke-width="1" opacity=".45"/><circle cx="150" cy="150" r="41" fill="none" stroke="#FFFFFF" stroke-width=".9" opacity=".65"/>` + c2 + `</g>`;
      a2 += `<circle cx="150" cy="150" r="8" fill="none" stroke="` + n2 + `" stroke-width="1.4" opacity=".55"/><circle cx="150" cy="150" r="2" fill="` + n2 + `" opacity=".7"/>`;
    } else if (e2.design === `save`) {
      o2 = `<polygon points="` + toPointList(SAVE_OUTLINE) + `"/>`;
      a2 = `<use href="#cut" fill="#FFFDF7" stroke="#FFFDF7" stroke-width="12" stroke-linejoin="round"/><use href="#cut" fill="` + t2 + `" stroke="#D95427" stroke-width="1"/>`;
      a2 += `<g clip-path="url(#clip)">` + c2 + `<path d="M42 49V252M52 260H253" stroke="#FFD2AD" stroke-width="2" opacity=".65"/></g>`;
      a2 += `<path d="M80 31H214V119Q214 128 205 128H89Q80 128 80 119Z" fill="#FBE4C6"/><path d="M166 45H197V111H166Z" fill="` + n2 + `"/>`;
      a2 += `<path d="M65 171Q65 162 74 162H225Q234 162 234 171V268H65Z" fill="#FFF5DF"/><path d="M78 194H221M78 245H221" stroke="#D8BBA0" stroke-width=".9"/>`;
      a2 += `<text x="80" y="185" text-anchor="start" font-family="Courier New,monospace" font-size="11" letter-spacing="1.5">` + (i2 || `v.03`) + `</text><text x="149" y="232" font-family="Arial,Helvetica,sans-serif" font-size="35" font-weight="800" letter-spacing="-1.5">SAVE</text>`;
      a2 += `<rect x="44" y="237" width="8" height="15" rx="1.5" fill="` + n2 + `" opacity=".65"/><rect x="247" y="237" width="8" height="15" rx="1.5" fill="` + n2 + `" opacity=".65"/>`;
    }
  }
  let l2 = o2 ? `<g id="cut">` + o2 + `</g><clipPath id="clip">` + o2 + `</clipPath>` : ``;
  return `data:image/svg+xml;charset=utf-8,` + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 300 300"><defs>` + l2 + s2 + `</defs><g fill="` + n2 + `" font-family="Arial,Helvetica,sans-serif" text-anchor="middle">` + a2 + `</g></svg>`);
}
function fallbackArtwork(e2) {
  if (e2.design === `custom`) {
    let t3 = safeImageUrl(e2.image?.src);
    if (t3) {
      return t3;
    }
  }
  let t2 = escapeXml(e2.color);
  let n2 = escapeXml(e2.ink);
  let r2 = escapeXml(e2.label);
  let i2 = escapeXml(e2.subtitle);
  let a2 = `fill="${t2}" stroke="#FFFDF3" stroke-width="10" stroke-linejoin="round"`;
  let o2 = ``;
  o2 = e2.design === `burst` ? `<polygon points="${Array.from({
    length: 32
  }, (e3, t3) => {
    let n3 = t3 * Math.PI / 16 - Math.PI / 2;
    let r3 = t3 % 2 ? 112 : 143;
    return `${150 + Math.cos(n3) * r3},${150 + Math.sin(n3) * r3}`;
  }).join(` `)}" ${a2}/><path d="M100 77 Q150 53 200 77" fill="none" stroke="${n2}" stroke-width="2"/><text x="150" y="143" font-size="48" font-weight="900" letter-spacing="-2">${r2}</text><text x="150" y="181" font-size="29" font-weight="900" letter-spacing="-1">${i2}</text><path d="M126 213h48m-24-10v20" fill="none" stroke="${n2}" stroke-width="3"/>` : e2.design === `ticket` ? `<path d="M18 60H282V112Q264 112 264 130Q264 148 282 148V233H18V148Q36 148 36 130Q36 112 18 112Z" ${a2}/><rect x="40" y="78" width="220" height="137" rx="2" fill="none" stroke="${n2}" stroke-width="1.4"/><path d="M55 97H245M55 174H245" stroke="${n2}" stroke-width="1" stroke-dasharray="2 4"/><text x="150" y="91" font-family="monospace" font-size="9" letter-spacing="3">A SMALL COLLECTION</text><text x="150" y="144" font-size="31" font-weight="900" letter-spacing="-1.8">${r2}</text><text x="150" y="163" font-family="monospace" font-size="8" letter-spacing="1">${i2}</text><g stroke="${n2}" stroke-width="2">${Array.from({
    length: 27
  }, (e3, t3) => `<path d="M${63 + t3 * 4} 186v${t3 % 3 == 0 ? 15 : 12}"/>`).join(``)}</g><text x="225" y="199" font-family="monospace" font-size="13">No. 01</text>` : e2.design === `orbit` ? `<path d="M150 12C180 12 190 36 213 40C240 44 249 64 252 88C278 107 287 133 277 157C289 184 274 209 251 221C245 251 220 261 197 261C178 287 149 291 125 279C95 288 73 274 64 251C33 244 25 218 28 195C7 175 10 145 23 125C14 98 31 73 56 65C67 36 94 29 117 33C125 18 137 12 150 12Z" ${a2}/><circle cx="150" cy="145" r="69" fill="none" stroke="${n2}" stroke-width="2"/><ellipse cx="150" cy="145" rx="102" ry="30" transform="rotate(-32 150 145)" fill="none" stroke="${n2}" stroke-width="3"/><path d="M150 91l10 39 39 15-39 10-10 40-11-40-39-10 39-15Z" fill="${n2}"/><circle cx="222" cy="96" r="8" fill="${n2}"/><text x="150" y="236" font-family="monospace" font-size="15" font-weight="700" letter-spacing="2">${r2}</text><text x="150" y="253" font-family="monospace" font-size="8" letter-spacing="1">${i2}</text>` : e2.design === `bubble` ? `<path d="M47 39H247Q285 39 285 79V211Q285 245 247 245H104L55 279L62 245H47Q15 245 15 211V79Q15 39 47 39Z" ${a2}/><path d="M50 78h33m-16-16v33" stroke="${n2}" stroke-width="3"/><circle cx="234" cy="80" r="13" fill="none" stroke="${n2}" stroke-width="2"/><text x="150" y="145" font-size="34" font-weight="800" letter-spacing="-1.6">${r2}</text><text x="150" y="184" font-size="34" font-weight="800" letter-spacing="-1.6">${i2}</text><path d="M103 212Q150 224 197 212" fill="none" stroke="${n2}" stroke-width="2"/>` : `<path d="M52 21Q150 3 248 21Q275 29 279 56Q294 151 279 245Q275 272 248 279Q150 297 52 279Q25 272 21 245Q6 151 21 56Q25 29 52 21Z" ${a2}/><path d="M61 69Q150 35 239 69" stroke="${n2}" stroke-width="2" fill="none"/><text x="150" y="151" font-size="75" font-weight="900" letter-spacing="-5">${r2}</text><text x="150" y="184" font-size="22" font-weight="800" letter-spacing="-1">${i2}</text><path d="M131 226Q150 244 169 226" stroke="${n2}" stroke-width="3" stroke-linecap="round" fill="none"/><circle cx="136" cy="216" r="3" fill="${n2}"/><circle cx="164" cy="216" r="3" fill="${n2}"/>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 300 300"><g font-family="Arial,Helvetica,sans-serif" fill="${n2}" text-anchor="middle">${o2}</g></svg>`)}`;
}
function usePrefersReducedMotion() {
  let [reduced, setReduced] = useState(false);
  useEffect(() => {
    let e3 = window.matchMedia(`(prefers-reduced-motion: reduce)`);
    let n2 = () => setReduced(e3.matches);
    n2();
    e3.addEventListener(`change`, n2);
    return () => e3.removeEventListener(`change`, n2);
  }, []);
  return reduced;
}
function Sticker({
  item,
  index,
  board: boardRef,
  size,
  material,
  reset: resetKey,
  z,
  onSelect,
  audio: audioRef,
  sound,
  volume,
  peel,
  reduced,
  canvasMode,
  dragLock: dragLockRef
}) {
  let rootRef = useRef(null);
  let artRef = useRef(null);
  let canvasRef = useRef(null);
  let rendererRef = useRef(null);
  let [ready, setReady] = useState(false);
  let [showHint, setShowHint] = useState(false);
  let [active, setActive] = useState(false);
  let pointerRef = useRef(null);
  let keyboardRef = useRef(null);
  let keyboardModeRef = useRef(false);
  let motionRef = useRef({
    x: item.x / 100,
    y: item.y / 100,
    line: 1,
    targetLine: 1,
    radius: 0.055,
    angle: Math.PI,
    targetAngle: Math.PI,
    elevation: 0,
    targetElevation: 0,
    bx: 1,
    by: 0,
    lx: 0,
    ly: 0,
    targetLx: 0,
    targetLy: 0,
    tilt: 0,
    targetTilt: 0,
    progress: 0,
    previousProgress: 0,
    phase: `idle`,
    frame: 0,
    last: 0,
    contact: false,
    hold: null
  });
  let isPortraitPhone = size.w < 520 && size.h > size.w * 1.35;
  let scale = Math.max(0.01, Math.min(1, isPortraitPhone ? 0.55 * Math.min(size.w / 390, size.h / 900) : Math.min(size.w / 1e3, size.h / 760)));
  let artWidth = item.width * scale;
  let canvasSize = artWidth / 0.3;
  let latestRef = useRef({});
  latestRef.current = {
    item,
    material,
    sound,
    volume,
    peel,
    reduced,
    size,
    audio: audioRef,
    artWidth,
    width: canvasSize,
    canvasMode
  };
  let artworkUrl = useMemo(() => stickerArtwork(item), [item.design, item.label, item.subtitle, item.color, item.ink, item.image?.src]);
  let drawState = () => {
    let motion = motionRef.current;
    let latest = latestRef.current;
    return {
      peelLine: motion.line,
      bendX: motion.bx,
      bendY: motion.by,
      radius: motion.radius,
      curlAngle: motion.angle,
      elevation: motion.elevation,
      lightX: motion.lx,
      lightY: motion.ly,
      material: latest.material,
      wear: latest.item.wear,
      foldDetail: 0,
      creaseStrength: 0
    };
  };
  let applyPosition = () => {
    let motion = motionRef.current;
    if (rootRef.current) {
      rootRef.current.style.left = `${motion.x * 100}%`;
      rootRef.current.style.top = `${motion.y * 100}%`;
    }
  };
  let rotateVector = (e3, t3, n3) => {
    let r3 = n3 * Math.PI / 180;
    return {
      x: e3 * Math.cos(r3) - t3 * Math.sin(r3),
      y: e3 * Math.sin(r3) + t3 * Math.cos(r3)
    };
  };
  let getArtWidth = () => rendererRef.current?.getArtworkSize().width || latestRef.current.artWidth;
  let getArtAspect = () => rendererRef.current?.getArtworkSize().aspect || 1;
  let restingPeelLine = () => {
    let motion = motionRef.current;
    let t3 = Math.hypot(motion.bx, motion.by) || 1;
    return (Math.abs(motion.bx) / t3 + Math.abs(motion.by) / t3 / getArtAspect()) * 0.5 + 0.03;
  };
  let gripOffset = e3 => {
    let motion = motionRef.current;
    let latest = latestRef.current;
    let r3 = rendererRef.current?.projectedGrip(e3, drawState()) || projectPoint(e3, drawState());
    return rotateVector(r3.x * getArtWidth(), r3.y * getArtWidth(), latest.item.rotation + motion.tilt);
  };
  let followHold = () => {
    let motion = motionRef.current;
    let latest = latestRef.current;
    let n3 = motion.hold;
    if (!n3) {
      return;
    }
    let r3 = gripOffset(n3.grip);
    motion.x = (n3.x - n3.offsetX - r3.x) / latest.size.w;
    motion.y = (n3.y - n3.offsetY - r3.y) / latest.size.h;
    if (motion.phase === `detached`) {
      let n4 = gripOffset({
        x: 0,
        y: 0
      });
      let r4 = motion.x * latest.size.w + n4.x;
      let i3 = motion.y * latest.size.h + n4.y;
      motion.x += (clamp(r4, 12, Math.max(12, latest.size.w - 12)) - r4) / latest.size.w;
      motion.y += (clamp(i3, 12, Math.max(12, latest.size.h - 12)) - i3) / latest.size.h;
    }
    applyPosition();
  };
  let requestFrame = () => {
    let motion = motionRef.current;
    motion.frame ||= (motion.last = performance.now(), requestAnimationFrame(tick));
  };
  let tick = e3 => {
    let motion = motionRef.current;
    let latest = latestRef.current;
    let i3 = Math.min(0.032, Math.max(1e-3, (e3 - motion.last) / 1e3 || 0.016));
    motion.last = e3;
    motion.frame = 0;
    let a3 = !!pointerRef.current;
    let o3 = 1 - Math.exp(-i3 * 18);
    motion.lx += (motion.targetLx - motion.lx) * o3;
    motion.ly += (motion.targetLy - motion.ly) * o3;
    if (motion.phase === `peeling`) {
      motion.line = motion.targetLine;
    } else {
      motion.line += (motion.targetLine - motion.line) * (1 - Math.exp(-i3 * (latest.reduced ? 40 : 18)));
    }
    motion.angle += (motion.targetAngle - motion.angle) * (1 - Math.exp(-i3 * (latest.reduced ? 35 : 11)));
    motion.elevation += (motion.targetElevation - motion.elevation) * (1 - Math.exp(-i3 * (latest.reduced ? 40 : 14)));
    motion.tilt += (motion.targetTilt - motion.tilt) * (1 - Math.exp(-i3 * 13));
    if (motion.phase === `detached` || motion.phase === `settling`) {
      followHold();
    }
    let s2 = pointerRef.current || keyboardRef.current || motion.hold;
    if (s2?.max !== undefined) {
      motion.progress = clamp((s2.max - motion.line) / (s2.max - s2.min), 0, 1);
    }
    if (artRef.current) {
      artRef.current.style.transform = `rotate(${latest.item.rotation + motion.tilt}deg)`;
      artRef.current.style.filter = `none`;
    }
    rendererRef.current?.draw(drawState());
    if (latest.sound && latest.audio.current && (dragLockRef.current === null || dragLockRef.current === index)) {
      let e4 = Math.abs(motion.progress - motion.previousProgress) / i3 / 2.5;
      let t3 = motion.phase === `peeling` || motion.phase === `returning`;
      latest.audio.current.drag(latest.material, t3 ? clamp(e4, 0, 1) : 0, latest.volume * (motion.phase === `returning` ? 0.28 : 0.8));
    }
    motion.previousProgress = motion.progress;
    if ((motion.phase === `settling` || motion.phase === `returning`) && motion.contact) {
      let e4 = drawState();
      let i4 = getArtWidth();
      let a4 = t3 => {
        let n4 = rendererRef.current?.projectedGrip(t3, e4) ?? projectPoint(t3, e4, getArtAspect());
        return Math.max(0, n4.z * i4);
      };
      let o4 = a4(supportAlong(-motion.bx, -motion.by).grip);
      let s3 = a4(supportAlong(motion.bx, motion.by).grip);
      if (Math.min(o4, s3) <= 1 && Math.max(o4, s3) <= 2) {
        let e5 = motion.phase === `settling`;
        motion.contact = false;
        if (latest.sound && (dragLockRef.current === null || dragLockRef.current === index)) {
          latest.audio.current?.stop();
          latest.audio.current?.drop(latest.material, latest.volume * (e5 ? 1 : 0.2));
        }
      }
    }
    let c3 = Math.abs(motion.line - motion.targetLine) < 5e-4 && Math.abs(motion.angle - motion.targetAngle) < 3e-3 && Math.abs(motion.elevation - motion.targetElevation) < 5e-4 && Math.abs(motion.tilt - motion.targetTilt) < 0.02 && Math.abs(motion.lx - motion.targetLx) < 2e-3 && Math.abs(motion.ly - motion.targetLy) < 2e-3;
    if (c3 && (motion.phase === `returning` || motion.phase === `settling`)) {
      motion.phase;
      motion.phase = `idle`;
      motion.hold = null;
      motion.line = restingPeelLine();
      motion.targetLine = motion.line;
      motion.angle = Math.PI;
      motion.targetAngle = Math.PI;
      motion.elevation = 0;
      motion.progress = 0;
      motion.previousProgress = 0;
      applyPosition();
      if (dragLockRef.current === null || dragLockRef.current === index) {
        latest.audio.current?.stop();
      }
      motion.contact = false;
      rendererRef.current?.draw(drawState());
    }
    if (a3 || keyboardRef.current || !c3) {
      motion.frame = requestAnimationFrame(tick);
    }
  };
  let placeWithinBoard = (e3, t3) => {
    let latest = latestRef.current;
    let r3 = latest.item.rotation * Math.PI / 180;
    let i3 = getArtWidth();
    let a3 = supportAlong(Math.cos(r3), -Math.sin(r3));
    let o3 = supportAlong(Math.sin(r3), Math.cos(r3));
    let s2 = (6 - a3.min * i3) / Math.max(1, latest.size.w);
    let c3 = (latest.size.w - 6 - a3.max * i3) / Math.max(1, latest.size.w);
    let l2 = (6 - o3.min * i3) / Math.max(1, latest.size.h);
    let u2 = (latest.size.h - 6 - o3.max * i3) / Math.max(1, latest.size.h);
    motionRef.current.x = s2 < c3 ? clamp(e3, s2, c3) : 0.5;
    motionRef.current.y = l2 < u2 ? clamp(t3, l2, u2) : 0.5;
    applyPosition();
  };
  useEffect(() => {
    if (!canvasRef.current) {
      return;
    }
    let e3 = true;
    setReady(false);
    let t3 = createStickerRenderer(canvasRef.current, artworkUrl, {
      artworkScale: 0.3,
      segments: 72,
      shadows: true,
      onStatus: t4 => {
        if (e3) {
          setReady(t4);
        }
      },
      onError: () => {
        if (e3) {
          setReady(false);
        }
      }
    });
    rendererRef.current = t3;
    t3.resize(canvasSize, canvasSize);
    t3.draw(drawState());
    t3.ready.then(t4 => {
      if (e3) {
        setReady(t4);
        requestFrame();
      }
    });
    return () => {
      e3 = false;
      t3.dispose();
      rendererRef.current = null;
    };
  }, [artworkUrl, canvasMode]);
  useEffect(() => {
    rendererRef.current?.resize(canvasSize, canvasSize);
    requestFrame();
  }, [canvasSize, material, item.rotation, item.wear, reduced, peel]);
  useEffect(() => {
    placeWithinBoard(item.x / 100, item.y / 100);
    requestFrame();
  }, [item.x, item.y, resetKey]);
  let cancelInteraction = () => {
    let e3 = pointerRef.current || keyboardRef.current;
    if (!e3) {
      return;
    }
    let motion = motionRef.current;
    pointerRef.current = null;
    keyboardRef.current = null;
    if (dragLockRef.current === index) {
      dragLockRef.current = null;
    }
    setActive(false);
    motion.targetLx = 0;
    motion.targetLy = 0;
    motion.hold = null;
    motion.x = e3.startX;
    motion.y = e3.startY;
    motion.phase = `returning`;
    motion.targetLine = restingPeelLine();
    motion.targetAngle = Math.PI;
    motion.targetElevation = 0;
    motion.targetTilt = 0;
    motion.contact = false;
    applyPosition();
    latestRef.current.audio.current?.stop();
    requestFrame();
    if (e3.id !== undefined && rootRef.current?.hasPointerCapture(e3.id)) {
      rootRef.current.releasePointerCapture(e3.id);
    }
  };
  useEffect(() => {
    let e3 = () => {
      if (document.hidden) {
        cancelInteraction();
      }
    };
    let n3 = e4 => {
      keyboardModeRef.current = true;
      if (e4.key === `Escape`) {
        cancelInteraction();
      }
    };
    let r3 = () => {
      keyboardModeRef.current = false;
      setShowHint(false);
    };
    window.addEventListener(`pointerdown`, r3, true);
    window.addEventListener(`blur`, cancelInteraction);
    document.addEventListener(`visibilitychange`, e3);
    window.addEventListener(`keydown`, n3);
    return () => {
      window.removeEventListener(`pointerdown`, r3, true);
      window.removeEventListener(`blur`, cancelInteraction);
      document.removeEventListener(`visibilitychange`, e3);
      window.removeEventListener(`keydown`, n3);
      cancelAnimationFrame(motionRef.current.frame);
      motionRef.current.frame = 0;
      if (dragLockRef.current === index) {
        dragLockRef.current = null;
        latestRef.current.audio.current?.stop();
      }
    };
  }, []);
  useEffect(() => {
    if (!pointerRef.current && !keyboardRef.current) {
      placeWithinBoard(motionRef.current.x, motionRef.current.y);
    }
  }, [size.w, size.h, canvasSize, item.rotation]);
  let unlockAudio = () => {
    if (sound) {
      audioRef.current ||= createSoundEngine();
      audioRef.current.unlock();
    }
  };
  let supportAlong = (t3, n3) => {
    let r3 = [];
    r3 = HIT_POINTS[item.design] ? HIT_POINTS[item.design] : item.design === `ticket` ? [[-0.46, -0.3], [0.46, -0.3], [0.46, 0.293], [-0.46, 0.293]] : item.design === `bubble` ? [[-0.46, -0.38], [0.46, -0.38], [0.46, 0.333], [-0.16, 0.333], [-0.32, 0.45], [-0.29, 0.333], [-0.46, 0.333]] : item.design === `custom` ? [[-0.5, -0.5 / getArtAspect()], [0.5, -0.5 / getArtAspect()], [0.5, 0.5 / getArtAspect()], [-0.5, 0.5 / getArtAspect()]] : item.design === `seal` ? [[-0.46, -0.43], [0.46, -0.43], [0.46, 0.43], [-0.46, 0.43]] : Array.from({
      length: 64
    }, (t4, n4) => {
      let r4 = n4 * Math.PI / 32;
      let i4 = item.design === `orbit` ? 0.47 : 0.49;
      return [Math.cos(r4) * i4, Math.sin(r4) * i4];
    });
    let i3 = r3.map(e3 => e3[0] * t3 + e3[1] * n3);
    let a3 = Math.max(...i3);
    let o3 = r3[i3.indexOf(a3)];
    return {
      min: Math.min(...i3),
      max: a3,
      grip: {
        x: o3[0],
        y: o3[1]
      }
    };
  };
  let handlePointerDown = a3 => {
    if (canvasMode || a3.button !== 0 || pointerRef.current || dragLockRef.current !== null) {
      return;
    }
    a3.preventDefault();
    keyboardModeRef.current = false;
    setShowHint(false);
    a3.currentTarget.setPointerCapture(a3.pointerId);
    a3.currentTarget.focus({
      preventScroll: true
    });
    let o3 = boardRef.current.getBoundingClientRect();
    let motion = motionRef.current;
    let l2 = (a3.clientX - o3.left) * size.w / o3.width;
    let u2 = (a3.clientY - o3.top) * size.h / o3.height;
    let d3 = rotateVector(l2 - motion.x * size.w, u2 - motion.y * size.h, -item.rotation);
    motion.phase = `peeling`;
    motion.hold = null;
    motion.line = restingPeelLine();
    motion.targetLine = motion.line;
    motion.angle = Math.PI;
    motion.targetAngle = Math.PI;
    motion.elevation = 0;
    motion.targetElevation = 0;
    motion.tilt = 0;
    motion.targetTilt = 0;
    motion.progress = 0;
    motion.previousProgress = 0;
    motion.contact = false;
    motion.targetLx = 0;
    motion.targetLy = 0;
    motion.radius = (material === `paper` ? 0.043 : material === `foil` ? 0.06 : 0.05) / Math.max(0.5, peel);
    pointerRef.current = {
      id: a3.pointerId,
      pointerType: a3.pointerType,
      startX: motion.x,
      startY: motion.y,
      startPX: l2,
      startPY: u2,
      px: l2,
      py: u2,
      time: performance.now(),
      grip: {
        x: d3.x / getArtWidth(),
        y: d3.y / getArtWidth()
      },
      started: false,
      min: -0.5,
      max: 0.5,
      detached: false
    };
    dragLockRef.current = index;
    onSelect(index);
    setActive(true);
    unlockAudio();
    requestFrame();
  };
  let updateDrag = (t3, n3, a3) => {
    let motion = motionRef.current;
    let s2 = performance.now();
    let c3 = Math.max(8, s2 - a3.time);
    if (a3.detached) {
      motion.hold.x = t3;
      motion.hold.y = n3;
      motion.targetTilt = reduced ? 0 : clamp((t3 - a3.px) / c3 * 2, -4, 4);
      followHold();
    } else {
      let s3 = rotateVector(t3 - a3.startPX, n3 - a3.startPY, -item.rotation);
      let c4 = Math.hypot(s3.x, s3.y);
      if (c4 > 3 || a3.started) {
        if (c4 > 3) {
          motion.bx = -s3.x / c4;
          motion.by = -s3.y / c4;
        }
        let l2 = supportAlong(motion.bx, motion.by);
        a3.min = l2.min;
        a3.max = l2.max;
        a3.grip = l2.grip;
        let u2 = rotateVector(a3.grip.x * getArtWidth(), a3.grip.y * getArtWidth(), item.rotation);
        a3.offsetX = a3.startPX - a3.startX * size.w - u2.x;
        a3.offsetY = a3.startPY - a3.startY * size.h - u2.y;
        let f2 = solvePeel(Math.max(0, c4 - 3) / getArtWidth(), motion.bx, motion.by, getArtAspect(), motion.radius, Math.PI);
        motion.line = motion.targetLine = l2.max - (f2.maxSupport - f2.peelLine);
        motion.progress = clamp((l2.max - motion.line) / (l2.max - l2.min), 0, 1);
        if (!a3.started) {
          a3.started = true;
          if (sound) {
            audioRef.current?.pickup(material, volume * 0.65);
          }
        }
        if (motion.line <= l2.min - 2e-3) {
          a3.detached = true;
          motion.phase = `detached`;
          motion.line = motion.targetLine = l2.min - 3e-3;
          motion.targetAngle = reduced ? 0 : 0.1;
          motion.targetElevation = reduced ? 0.025 : 0.065;
          let e3 = gripOffset(a3.grip);
          motion.hold = {
            grip: a3.grip,
            x: t3,
            y: n3,
            offsetX: t3 - motion.x * size.w - e3.x,
            offsetY: n3 - motion.y * size.h - e3.y,
            min: a3.min,
            max: a3.max
          };
          followHold();
          audioRef.current?.stop();
          if (sound) {
            audioRef.current?.detach(material, volume * 0.85);
          }
        }
      }
    }
    a3.px = t3;
    a3.py = n3;
    a3.time = s2;
  };
  let handlePointerMove = e3 => {
    let drag = pointerRef.current;
    if (!drag || drag.id !== e3.pointerId) {
      return;
    }
    let motion = motionRef.current;
    let a3 = boardRef.current?.getBoundingClientRect();
    if (!a3) {
      return;
    }
    let o3 = (e3.clientX - a3.left) * size.w / a3.width;
    let s2 = (e3.clientY - a3.top) * size.h / a3.height;
    motion.targetLx = clamp((o3 - motion.x * size.w) / artWidth * 2, -1, 1);
    motion.targetLy = clamp((s2 - motion.y * size.h) / artWidth * 2, -1, 1);
    updateDrag(o3, s2, drag);
    requestFrame();
  };
  let release = () => {
    let e3 = pointerRef.current || keyboardRef.current;
    if (!e3) {
      return;
    }
    let motion = motionRef.current;
    pointerRef.current = null;
    keyboardRef.current = null;
    if (dragLockRef.current === index) {
      dragLockRef.current = null;
    }
    setActive(false);
    motion.contact = !!e3.started || !!e3.detached;
    motion.targetTilt = 0;
    motion.targetElevation = 0;
    motion.targetLx = 0;
    motion.targetLy = 0;
    if (e3.detached) {
      let e4 = gripOffset({
        x: 0,
        y: 0
      });
      motion.hold = {
        grip: {
          x: 0,
          y: 0
        },
        x: motion.x * size.w + e4.x,
        y: motion.y * size.h + e4.y,
        offsetX: 0,
        offsetY: 0
      };
      motion.phase = `settling`;
      motion.targetAngle = 0;
    } else {
      motion.phase = `returning`;
      motion.hold = {
        min: e3.min,
        max: e3.max
      };
      motion.targetLine = e3.max + 0.015;
      motion.targetAngle = Math.PI;
    }
    if (e3.id !== undefined && rootRef.current?.hasPointerCapture(e3.id)) {
      rootRef.current.releasePointerCapture(e3.id);
    }
    requestFrame();
  };
  let handlePointerUp = e3 => {
    let drag = pointerRef.current;
    if (!drag || drag.id !== e3.pointerId) {
      return;
    }
    let i3 = boardRef.current?.getBoundingClientRect();
    if (i3 && i3.width && i3.height) {
      updateDrag((e3.clientX - i3.left) * size.w / i3.width, (e3.clientY - i3.top) * size.h / i3.height, drag);
    }
    release();
  };
  let handlersRef = useRef(null);
  handlersRef.current = {
    move: handlePointerMove,
    up: handlePointerUp,
    cancel: cancelInteraction
  };
  useEffect(() => {
    if (canvasMode) {
      return;
    }
    let e3 = e4 => {
      let drag = pointerRef.current;
      if (drag && drag.id === e4.pointerId) {
        if (drag.pointerType === `mouse` && e4.buttons === 0) {
          handlersRef.current?.up(e4);
        } else {
          handlersRef.current?.move(e4);
        }
      }
    };
    let t3 = e4 => {
      if (pointerRef.current?.id === e4.pointerId) {
        handlersRef.current?.up(e4);
      }
    };
    let n3 = e4 => {
      if (pointerRef.current?.id === e4.pointerId) {
        handlersRef.current?.cancel();
      }
    };
    window.addEventListener(`pointermove`, e3, true);
    window.addEventListener(`pointerup`, t3, true);
    window.addEventListener(`pointercancel`, n3, true);
    return () => {
      window.removeEventListener(`pointermove`, e3, true);
      window.removeEventListener(`pointerup`, t3, true);
      window.removeEventListener(`pointercancel`, n3, true);
    };
  }, [canvasMode]);
  let handleKeyDown = e3 => {
    keyboardModeRef.current = true;
    setShowHint(true);
    if (pointerRef.current) {
      if (e3.key === `Escape`) {
        cancelInteraction();
        e3.preventDefault();
      }
    } else if (!(canvasMode || dragLockRef.current !== null && dragLockRef.current !== index)) {
      if (e3.key === ` ` || e3.key === `Enter`) {
        e3.preventDefault();
        if (e3.repeat) {
          return;
        }
        if (keyboardRef.current) {
          release();
          return;
        }
        let motion = motionRef.current;
        let a3 = motion.x * size.w;
        let o3 = motion.y * size.h;
        keyboardRef.current = {
          startX: motion.x,
          startY: motion.y,
          startPX: a3,
          startPY: o3,
          px: a3,
          py: o3,
          time: performance.now(),
          detached: false,
          started: false,
          min: -0.5,
          max: 0.5,
          grip: {
            x: 0,
            y: 0
          }
        };
        dragLockRef.current = index;
        onSelect(index);
        setActive(true);
        unlockAudio();
        motion.phase = `peeling`;
        motion.hold = null;
        motion.line = motion.targetLine = restingPeelLine();
        motion.angle = motion.targetAngle = Math.PI;
        motion.elevation = motion.targetElevation = 0;
        motion.tilt = motion.targetTilt = 0;
        motion.progress = motion.previousProgress = 0;
        motion.radius = (material === `paper` ? 0.043 : material === `foil` ? 0.06 : 0.05) / Math.max(0.5, peel);
        requestFrame();
      }
      if ([`ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown`].includes(e3.key)) {
        e3.preventDefault();
        onSelect(index);
        let n3 = e3.shiftKey ? 22 : 6;
        let i3 = e3.key === `ArrowLeft` ? -n3 : e3.key === `ArrowRight` ? n3 : 0;
        let a3 = e3.key === `ArrowUp` ? -n3 : e3.key === `ArrowDown` ? n3 : 0;
        if (keyboardRef.current) {
          updateDrag(keyboardRef.current.px + i3, keyboardRef.current.py + a3, keyboardRef.current);
        } else {
          placeWithinBoard(motionRef.current.x + i3 / size.w, motionRef.current.y + a3 / size.h);
        }
        requestFrame();
      }
      if (e3.key === `Escape`) {
        cancelInteraction();
        e3.preventDefault();
      }
    }
  };
  let hitClipPath = CLIP_PATHS[item.design] || (item.design === `burst` ? `polygon(${Array.from({
    length: 32
  }, (e3, t3) => {
    let n3 = t3 * Math.PI / 16 - Math.PI / 2;
    let r3 = t3 % 2 ? 38 : 49;
    return `${50 + Math.cos(n3) * r3}% ${50 + Math.sin(n3) * r3}%`;
  }).join(`,`)})` : item.design === `orbit` ? `circle(47% at 50% 50%)` : item.design === `ticket` ? `inset(18% 4% 20% 4%)` : item.design === `seal` ? `inset(4% round 17%)` : item.design === `bubble` ? `polygon(6% 15%, 94% 15%, 94% 80%, 34% 80%, 18% 94%, 20% 80%, 6% 80%)` : `inset(0)`);
  return <div ref={rootRef} role="button" tabIndex={0} aria-label={`${item.image?.alt || item.label}. ${material} sticker. Pull across to peel; keep pulling to detach. Space to lift, arrows to move.`} aria-pressed={active} onFocus={() => setShowHint(keyboardModeRef.current)} onBlur={() => {
    setShowHint(false);
    if (keyboardRef.current) {
      release();
    }
  }} onPointerDown={handlePointerDown} onLostPointerCapture={() => {
    if (pointerRef.current) {
      cancelInteraction();
    }
  }} onKeyDown={handleKeyDown} style={{
    position: `absolute`,
    left: `${motionRef.current.x * 100}%`,
    top: `${motionRef.current.y * 100}%`,
    width: canvasSize,
    height: canvasSize,
    transform: `translate(-50%, -50%)`,
    zIndex: z,
    pointerEvents: `none`,
    touchAction: `none`,
    cursor: active ? `grabbing` : `grab`,
    outline: `none`,
    WebkitTapHighlightColor: `transparent`,
    WebkitUserSelect: `none`,
    userSelect: `none`
  }}><div ref={artRef} style={{
      position: `absolute`,
      inset: 0,
      transform: `rotate(${item.rotation}deg)`,
      filter: ready ? `none` : `drop-shadow(0px 1.2px 1.2px rgba(48,39,25,.22))`,
      willChange: `transform`,
      pointerEvents: `none`
    }}><img alt="" draggable={false} src={artworkUrl} style={{
        position: `absolute`,
        width: `30%`,
        height: `30%`,
        left: `35%`,
        top: `35%`,
        objectFit: `contain`,
        opacity: +!ready
      }} /><canvas key={`${artworkUrl}:shared2d-v1`} ref={canvasRef} aria-hidden="true" style={{
        position: `absolute`,
        inset: 0,
        width: `100%`,
        height: `100%`,
        opacity: +!!ready
      }} /></div><div aria-hidden="true" style={{
      position: `absolute`,
      inset: `35%`,
      pointerEvents: `auto`,
      clipPath: hitClipPath,
      transform: `rotate(${item.rotation}deg)`,
      touchAction: `none`
    }} />{showHint && <span style={{
      position: `absolute`,
      left: `50%`,
      top: `67%`,
      transform: `translateX(-50%)`,
      padding: `5px 8px`,
      borderRadius: 6,
      background: `#413F36`,
      color: `#FFFDF2`,
      fontSize: 10,
      whiteSpace: `nowrap`,
      pointerEvents: `none`
    }}>Space: grab/release · Arrows: pull · Shift: faster</span>}</div>;
}
function ControlIcon({
  kind
}) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{kind === `reset` ? <d><path d="M4 10a8 8 0 1 1 1 7" /><path d="M4 4v6h6" /></d> : <d><path d="M11 5 6 9H3v6h3l5 4Z" />{kind === `sound` ? <d><path d="M15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14" /></d> : <path d="m16 9 5 6m0-6-5 6" />}</d>}</svg>;
}
export function PeelableStickers(props) {
  let {
    stickers = DEFAULT_STICKERS,
    background = `#F1EFE7`,
    dots = `#BDB8AA`,
    showDots = false,
    radius = 24,
    sound = true,
    volume = 0.8,
    peel = 0.95,
    showControls = false,
    font = {},
    style
  } = props;
  let boardRef = useRef(null);
  let audioRef = useRef(null);
  let dragLockRef = useRef(null);
  let [size, setSize] = useState({
    w: 960,
    h: 760
  });
  let [selected, setSelected] = useState(2);
  let [resetKey, setResetKey] = useState(0);
  let [measured, setMeasured] = useState(false);
  let [muted, setMuted] = useState(false);
  let [materials, setMaterials] = useState({});
  let [stackOrder, setStackOrder] = useState([]);
  let reduced = usePrefersReducedMotion();
  let canvasMode = false;
  useIsomorphicLayoutEffect(() => {
    let e3 = boardRef.current;
    if (!e3) {
      return;
    }
    let t3 = (e4, t4) => {
      e4 = Math.round(e4);
      t4 = Math.round(t4);
      if (!(e4 <= 0 || t4 <= 0)) {
        setSize(n4 => Math.abs(n4.w - e4) < 0.1 && Math.abs(n4.h - t4) < 0.1 ? n4 : {
          w: e4,
          h: t4
        });
        setMeasured(true);
      }
    };
    t3(e3.clientWidth, e3.clientHeight);
    let n3 = new ResizeObserver(e4 => {
      let n4 = e4[0]?.contentRect;
      if (n4) {
        t3(n4.width, n4.height);
      }
    });
    n3.observe(e3);
    return () => n3.disconnect();
  }, [stickers.length, size.w < 520]);
  useEffect(() => () => {
    audioRef.current?.dispose();
    audioRef.current = null;
  }, []);
  useEffect(() => {
    if (!sound || muted) {
      audioRef.current?.stop();
    }
  }, [sound, muted]);
  let select = e3 => {
    setSelected(e3);
    setStackOrder(t3 => [...t3.filter(t4 => t4 !== e3), e3]);
  };
  let selectedIndex = Math.max(0, Math.min(selected, stickers.length - 1));
  let selectedItem = stickers[selectedIndex];
  let selectedMaterial = materials[selectedIndex] || selectedItem?.material;
  let isPortraitPhone = size.w < 520 && size.h > size.w * 1.35;
  let isNarrow = size.w < 520;
  let count = Math.min(10, stickers.length);
  let spacerHeight = Math.round((isNarrow ? Math.max(480, Math.ceil(count / 2) * 168 + 60) : Math.max(480, Math.ceil(count / 3) * 220 + 100)) * Math.min(1, size.w / (isNarrow ? 390 : 1e3)));
  let controlButtonStyle = {
    display: `inline-flex`,
    alignItems: `center`,
    justifyContent: `center`,
    gap: 8,
    border: 0,
    background: `transparent`,
    color: `inherit`,
    font: `inherit`,
    cursor: `pointer`,
    height: 36,
    minWidth: 36,
    padding: `0 10px`,
    borderRadius: 18,
    WebkitTapHighlightColor: `transparent`
  };
  return <div ref={boardRef} role="region" aria-label="Peelable Stickers" style={{
    position: `relative`,
    width: 960,
    height: `auto`,
    minWidth: 0,
    overflow: `hidden`,
    isolation: `isolate`,
    background,
    borderRadius: typeof radius == `object` ? `${radius.topLeft || 0}px ${radius.topRight || 0}px ${radius.bottomRight || 0}px ${radius.bottomLeft || 0}px` : radius,
    fontFamily: `Inter, system-ui, sans-serif`,
    fontSize: 11,
    fontWeight: 500,
    color: `#635F55`,
    ...font,
    ...style
  }}><div aria-hidden="true" style={{
      height: spacerHeight,
      width: 1,
      visibility: `hidden`,
      pointerEvents: `none`,
      flexShrink: 0
    }} />{showDots && <div aria-hidden="true" style={{
      position: `absolute`,
      inset: 0,
      backgroundImage: `radial-gradient(circle, ${dots} 0.7px, transparent 0.85px)`,
      backgroundSize: `20px 20px`,
      opacity: 0.56,
      pointerEvents: `none`
    }} />}<div aria-hidden="true" style={{
      position: `absolute`,
      inset: 0,
      background: `radial-gradient(ellipse at 35% 18%, rgba(255,255,255,.36), transparent 75%)`,
      pointerEvents: `none`
    }} />{showControls && <div style={{
      position: `absolute`,
      top: isPortraitPhone ? 16 : 24,
      left: isPortraitPhone ? 20 : 28,
      right: isPortraitPhone ? 16 : 24,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      zIndex: 1e3,
      pointerEvents: `none`
    }}><span style={{
        fontSize: 10,
        letterSpacing: `.08em`,
        textTransform: `uppercase`,
        opacity: 0.66
      }}>Pull to peel. Release to stick.</span><div style={{
        display: `flex`,
        gap: 2,
        pointerEvents: `auto`,
        padding: 3,
        background: `rgba(255,253,245,.8)`,
        border: `1px solid rgba(96,84,65,.09)`,
        borderRadius: 24,
        boxShadow: `0 2px 4px rgba(55,44,26,.035)`
      }}>{sound && <button type="button" style={controlButtonStyle} aria-label={muted ? `Enable sticker sounds` : `Mute sticker sounds`} aria-pressed={!muted} title={muted ? `Sound off` : `Sound on`} onClick={() => {
          setMuted(e3 => !e3);
          if (muted) {
            audioRef.current ||= createSoundEngine();
            audioRef.current.unlock();
          }
        }}><ControlIcon kind={muted ? `mute` : `sound`} /></button>}<button type="button" style={controlButtonStyle} title="Reset arrangement" aria-label="Reset sticker positions and materials" onClick={() => {
          dragLockRef.current = null;
          setResetKey(e3 => e3 + 1);
          setStackOrder([]);
          setMaterials({});
          audioRef.current?.stop();
        }}><ControlIcon kind="reset" /></button></div></div>}{measured && stickers.slice(0, 10).map((e3, t3) => {
      let n3 = {
        ...DEFAULT_STICKERS[t3 % DEFAULT_STICKERS.length],
        ...e3
      };
      if (safeImageUrl(n3.image?.src)) {
        n3.design = `custom`;
      }
      if (isPortraitPhone) {
        n3.x = n3.mobileX ?? n3.x;
        n3.y = n3.mobileY ?? n3.y;
      }
      return <Sticker key={`${t3}:${resetKey}`} item={n3} index={t3} board={boardRef} size={size} material={materials[t3] || n3.material} selected={selected === t3} reset={resetKey} z={stackOrder.includes(t3) ? 20 + stackOrder.indexOf(t3) : t3 + 1} onSelect={select} audio={audioRef} sound={sound && !muted} volume={volume} peel={peel} reduced={reduced} canvasMode={canvasMode} dragLock={dragLockRef} />;
    })}{showControls && selectedItem && <div style={{
      position: `absolute`,
      bottom: isPortraitPhone ? 16 : 24,
      left: `50%`,
      transform: `translateX(-50%)`,
      zIndex: 1e3,
      display: `flex`,
      alignItems: `center`,
      gap: isPortraitPhone ? 4 : 14,
      padding: `5px 6px 5px 16px`,
      background: `rgba(255,253,245,.92)`,
      border: `1px solid rgba(96,84,65,.11)`,
      borderRadius: 30,
      boxShadow: `0 3px 8px rgba(55,44,26,.04)`,
      whiteSpace: `nowrap`
    }}>{!isPortraitPhone && <span style={{
        fontSize: 10,
        opacity: 0.6,
        paddingRight: 8,
        borderRight: `1px solid rgba(96,84,65,.16)`
      }}>Material</span>}<div role="group" aria-label="Selected sticker material" style={{
        display: `flex`,
        gap: 2
      }}>{[`paper`, `vinyl`, `foil`].map(e3 => <button key={e3} type="button" aria-pressed={selectedMaterial === e3} style={{
          ...controlButtonStyle,
          minWidth: isPortraitPhone ? 67 : 74,
          height: 32,
          fontSize: 11,
          background: selectedMaterial === e3 ? `#413F36` : `transparent`,
          color: selectedMaterial === e3 ? `#FFFDF2` : `#777165`,
          transition: reduced ? `none` : `background .15s, color .15s`
        }} onClick={() => {
          setMaterials(t3 => ({
            ...t3,
            [selectedIndex]: e3
          }));
        }}>{e3.charAt(0).toUpperCase() + e3.slice(1)}</button>)}</div></div>}</div>;
}
// Page wrapper: keeps the Framer container class (sized by the extracted CSS) and replaces the
// server-rendered placeholder children with the live board.
// eslint-disable-next-line no-unused-vars
export default function Stickers({ className, children: _placeholder, ...props }) {
  return (
    <div className={className}>
      <PeelableStickers {...GECKO_STICKER_BOARD} {...props} />
    </div>
  )
}
