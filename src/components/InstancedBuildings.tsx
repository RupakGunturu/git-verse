"use client";

import { useRef, useMemo, useEffect, memo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { CityBuilding } from "@/lib/github";
import type { BuildingColors } from "./CityCanvas";
import { wasAdPointerConsumed } from "./SkyAds";

// ─── Atlas Constants (must match Building3D.tsx) ───────────────
const ATLAS_SIZE = 2048;
const ATLAS_CELL = 8;
const ATLAS_COLS = ATLAS_SIZE / ATLAS_CELL; // 256
const ATLAS_BAND_ROWS = 42;

// ─── Shader ────────────────────────────────────────────────────

const vertexShader = /* glsl */ `
  attribute vec4 aUvFront;
  attribute vec4 aUvSide;
  attribute float aRise;
  attribute vec4 aTint;
  attribute vec4 aShape; // x=shapeType, y=setbackHeight, z=taperAmount, w=cornerNotch

  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec4 vUvFront;
  varying vec4 vUvSide;
  varying vec3 vViewPos;
  varying float vInstanceId;
  varying vec4 vTint;
  varying float vHeightRatio;
  varying float vSetbackMask;

  void main() {
    vUv = uv;
    vNormal = normalize(mat3(instanceMatrix) * normal);
    vWorldNormal = normalize((modelMatrix * vec4(mat3(instanceMatrix) * normal, 0.0)).xyz);
    vUvFront = aUvFront;
    vUvSide = aUvSide;
    vTint = aTint;
    float rawHeight = position.y + 0.5; // 0..1 from base to top
    vHeightRatio = rawHeight;
    vSetbackMask = 0.0;

    vec3 localPos = position;

    // ── Shape deformations (per-instance architectural variety) ──
    float shapeType = aShape.x;
    float setbackH = aShape.y;   // normalized height where setback starts (e.g. 0.7)
    float taper = aShape.z;      // 0..0.3 how much top narrows
    float notch = aShape.w;      // 0..0.15 corner notch depth

    // Setback: narrow the top portion of the building (stepped tower)
    if (rawHeight > setbackH && setbackH > 0.01) {
      float setbackAmount = 0.12 + taper * 0.5;
      float inset = setbackAmount * smoothstep(setbackH, setbackH + 0.04, rawHeight);
      localPos.x *= (1.0 - inset);
      localPos.z *= (1.0 - inset);
      vSetbackMask = inset;
    }

    // Taper: slight narrowing toward the top (pyramid-like)
    if (taper > 0.01) {
      float taperFactor = 1.0 - taper * rawHeight * 0.4;
      localPos.x *= taperFactor;
      localPos.z *= taperFactor;
    }

    // Corner notch: cut corners for L-shape / chamfered look
    if (notch > 0.01 && localPos.x > 0.3 && localPos.z > 0.3) {
      localPos.x -= notch * 0.5;
      localPos.z -= notch * 0.5;
    }

    // Rise animation: modulate Y position by aRise (0 = underground, 1 = full height)
    localPos.y = localPos.y * aRise + (aRise - 1.0) * 0.5;

    vec4 worldPos = modelMatrix * instanceMatrix * vec4(localPos, 1.0);
    vWorldPos = worldPos.xyz;

    vec4 mvPos = viewMatrix * worldPos;
    vViewPos = mvPos.xyz;
    vInstanceId = float(gl_InstanceID);

    gl_Position = projectionMatrix * mvPos;
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform vec3 uRoofColor;
  uniform vec3 uFaceColor;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform float uFocusedId;
  uniform float uFocusedIdB;
  uniform float uDimOpacity;
  uniform float uDimEmissive;
  uniform float uTime;
  uniform vec3 uSunDirection;
  uniform float uDaytime; // 0=night, 1=day (controls lighting model)

  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec4 vUvFront;
  varying vec4 vUvSide;
  varying vec3 vViewPos;
  varying float vInstanceId;
  varying vec4 vTint;
  varying float vHeightRatio;
  varying float vSetbackMask;

  const float PI = 3.14159265359;

  // ─── PBR: GGX Normal Distribution ───
  float distributionGGX(vec3 N, vec3 H, float roughness) {
    float a = roughness * roughness;
    float a2 = a * a;
    float NdotH = max(dot(N, H), 0.0);
    float NdotH2 = NdotH * NdotH;
    float denom = NdotH2 * (a2 - 1.0) + 1.0;
    return a2 / (PI * denom * denom + 0.0001);
  }

  // ─── PBR: Smith Geometry ───
  float geometrySmith(float NdotV, float NdotL, float roughness) {
    float r = roughness + 1.0;
    float k = (r * r) / 8.0;
    float ggx1 = NdotV / (NdotV * (1.0 - k) + k);
    float ggx2 = NdotL / (NdotL * (1.0 - k) + k);
    return ggx1 * ggx2;
  }

  // ─── PBR: Schlick Fresnel ───
  vec3 fresnelSchlick(float cosTheta, vec3 F0) {
    return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
  }

  // ─── Procedural Cityscape Environment Reflection ───
  vec3 envReflection(vec3 dir) {
    float y = dir.y;
    vec3 groundRef = uFogColor * 0.35;
    vec3 skyLow = uFogColor * 0.55 + vec3(0.02, 0.04, 0.06);
    vec3 skyHigh = uFogColor * 0.18 + vec3(0.03, 0.06, 0.10);
    vec3 sky = mix(skyLow, skyHigh, smoothstep(0.0, 0.5, y));
    // Bright horizon band simulating distant buildings/sky
    vec3 horizonGlow = vec3(0.14, 0.12, 0.10) * exp(-6.0 * y * y);
    // Subtle blue-sky zenith contribution
    vec3 zenith = vec3(0.04, 0.07, 0.15) * smoothstep(0.3, 1.0, y);
    return mix(groundRef, sky, smoothstep(-0.1, 0.12, y)) + horizonGlow + zenith;
  }

  void main() {
    // Early discard: skip fragments fully inside fog
    float fogDepth = length(vViewPos);
    if (fogDepth > uFogFar) discard;

    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);

    vec3 absN = abs(normalize(vNormal));
    float isRoof = step(0.5, absN.y);

    // UV params: front/back vs side faces
    bool isFrontBack = absN.z > absN.x;
    vec4 uvParams = isFrontBack ? vUvFront : vUvSide;
    vec2 atlasUv = uvParams.xy + vUv * uvParams.zw;
    vec3 wallSample = texture2D(uAtlas, atlasUv).rgb;

    // ─── Window Detection (luminance-based) ───
    float wallLum = dot(wallSample, vec3(0.299, 0.587, 0.114));
    float faceLum = dot(uFaceColor, vec3(0.299, 0.587, 0.114));
    float isWindow = smoothstep(0.02, 0.10, wallLum - faceLum) * (1.0 - isRoof);

    // ─── Glass Tint: cool blue-green tint on windows (Canary Wharf style) ───
    vec3 glassTint = vec3(0.45, 0.68, 0.82);
    wallSample = mix(wallSample, wallSample * glassTint, isWindow * 0.55);

    // Custom color tint
    if (vTint.a > 0.5) {
      float isFacePixel = step(length(wallSample - uFaceColor), 0.08);
      vec3 blendedTint = mix(uFaceColor, vTint.rgb, 0.5);
      wallSample = mix(wallSample, blendedTint, isFacePixel);
    }

    // ─── Architectural Panel Grooves (curtain-wall mullions) ───
    float floors = max(1.0, uvParams.w * 256.0);
    float windowsPerRow = max(1.0, uvParams.z * 256.0);
    float floorUV = fract(vUv.y * floors);
    float floorEdge = smoothstep(0.0, 0.018, floorUV) * smoothstep(0.0, 0.018, 1.0 - floorUV);
    float panelCount = max(1.0, floor(windowsPerRow / 3.0 + 0.5));
    float panelUV = fract(vUv.x * panelCount);
    float panelEdge = smoothstep(0.0, 0.015, panelUV) * smoothstep(0.0, 0.015, 1.0 - panelUV);
    float grooveDarken = floorEdge * panelEdge;
    // Prominent mullion grid lines (realistic curtain-wall framing)
    float mullionH = 1.0 - smoothstep(0.0, 0.012, abs(floorUV - 0.5) - 0.485);
    float mullionV = 1.0 - smoothstep(0.0, 0.012, abs(panelUV - 0.5) - 0.485);
    float mullion = max(mullionH, mullionV) * isWindow * 0.35;
    grooveDarken *= (1.0 - mullion);

    // ─── Material Properties ───
    vec3 baseColor;
    float roughness;
    float metalness;

    if (isRoof > 0.5) {
      baseColor = uRoofColor * 0.9;
      roughness = 0.65;
      metalness = 0.1;
    } else {
      baseColor = wallSample;
      roughness = mix(0.75, 0.04, isWindow);
      metalness = mix(0.0, 0.72, isWindow);
      baseColor *= mix(grooveDarken, 1.0, isWindow * 0.65);
    }

    // ─── PBR Direct Lighting (Cook-Torrance) ───
    vec3 L = normalize(uSunDirection);
    vec3 H = normalize(V + L);
    float NdotL = max(dot(N, L), 0.0);
    float NdotV = max(dot(N, V), 0.001);
    float HdotV = max(dot(H, V), 0.0);

    vec3 F0 = mix(vec3(0.04), baseColor, metalness);
    vec3 F = fresnelSchlick(HdotV, F0);
    float D = distributionGGX(N, H, roughness);
    float G = geometrySmith(NdotV, NdotL, roughness);
    vec3 specular = (D * G * F) / (4.0 * NdotV * NdotL + 0.001);
    vec3 kD = (vec3(1.0) - F) * (1.0 - metalness);
    vec3 diffuse = kD * baseColor / PI;
    vec3 directLight = (diffuse + specular) * vec3(1.0) * mix(2.8, 3.5, uDaytime) * NdotL;

    // ─── Ambient + Hemisphere ───
    float hemiFactor = dot(N, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5;
    // In daytime, use brighter, more neutral ambient
    vec3 dayAmbient = baseColor * vec3(0.7, 0.72, 0.78) * (0.65 + 0.35 * hemiFactor);
    vec3 nightAmbient = baseColor * uFogColor * 0.7 * (0.55 + 0.45 * hemiFactor);
    vec3 ambient = mix(nightAmbient, dayAmbient, uDaytime);

    // ─── Environment Reflections (Fresnel-weighted, glass-dominant) ───
    vec3 reflectDir = reflect(-V, N);
    vec3 envColor = envReflection(reflectDir);
    // Daytime: brighter, bluer sky reflections on glass
    vec3 dayEnvBoost = vec3(0.5, 0.6, 0.8) * uDaytime * 0.4;
    envColor += dayEnvBoost;
    float fresnelEnv = pow(1.0 - NdotV, 2.5);
    float envStrength = mix(0.06, 0.92, isWindow);
    vec3 envContribution = envColor * envStrength * (fresnelEnv * 0.5 + 0.5);
    // Extra glass reflective sheen at grazing angles (strong curtain-wall look)
    envContribution += envColor * isWindow * fresnelEnv * 0.4;

    // ─── Window Emissive Glow (animated, reduced in daytime) ───
    float flicker = 0.93 + 0.07 * sin(uTime * 0.6 + vInstanceId * 2.1);
    float flicker2 = 0.96 + 0.04 * sin(uTime * 1.1 + vInstanceId * 0.9 + 2.5);
    float nightGlowMult = mix(2.2, 0.3, uDaytime); // Windows barely glow during day
    vec3 windowGlow = wallSample * nightGlowMult * isWindow * flicker * flicker2;

    // ─── Combine ───
    vec3 color = directLight + ambient + envContribution + windowGlow;

    // ─── Ambient Occlusion (base darkening, stronger for realism) ───
    float ao = smoothstep(0.0, 0.15, vHeightRatio);
    ao = ao * 0.45 + 0.55;
    // Contact shadow at building base (ground occlusion)
    float groundAO = smoothstep(0.0, 0.05, vHeightRatio) * 0.3 + 0.7;
    color *= ao * groundAO;

    // ─── Glass Rim Light (strong curtain-wall edge highlight) ───
    float rimLight = pow(1.0 - NdotV, 3.5) * isWindow * 0.22;
    color += vec3(rimLight) * (uFogColor * 2.0 + vec3(0.06, 0.08, 0.12));

    // ─── Setback Ledge Line (visible horizontal line at setback) ───
    if (vSetbackMask > 0.005) {
      float ledge = 1.0 - smoothstep(0.0, 0.02, vSetbackMask);
      color = mix(color, vec3(0.5, 0.52, 0.55), ledge * 0.6 * (1.0 - isRoof));
    }

    // ─── Roof Shading (with procedural rooftop details) ───
    if (isRoof > 0.5) {
      vec3 roofBase = uRoofColor * mix(0.5, 0.85, uDaytime) + ambient * 0.6 + specular * 0.25;

      // Procedural rooftop details based on instanceId:
      // AC unit boxes, antenna base, helipad markings, pipes
      float rid = mod(vInstanceId, 7.0);
      vec2 roofUV = vUv;

      // AC unit cluster (small dark rectangles on roof)
      if (rid < 3.0) {
        float acX = step(0.6, roofUV.x) * step(roofUV.x, 0.85);
        float acZ = step(0.15, roofUV.y) * step(roofUV.y, 0.4);
        float acGrid = step(0.45, fract(roofUV.x * 6.0)) * step(0.45, fract(roofUV.y * 4.0));
        float acUnit = acX * acZ * acGrid;
        roofBase = mix(roofBase, roofBase * 0.55, acUnit * 0.8);
      }

      // Helipad circle (on some buildings)
      if (rid > 4.5 && rid < 6.5) {
        vec2 center = roofUV - 0.5;
        float dist = length(center);
        float circle = smoothstep(0.28, 0.27, dist) - smoothstep(0.26, 0.25, dist);
        float hLine = step(abs(center.x), 0.01) * step(dist, 0.2) + step(abs(center.y), 0.01) * step(dist, 0.2);
        roofBase = mix(roofBase, vec3(0.9, 0.9, 0.2), (circle + hLine * 0.5) * 0.7);
      }

      // Antenna base (small raised section)
      if (rid > 2.5 && rid < 4.5) {
        float antennaX = step(0.42, roofUV.x) * step(roofUV.x, 0.58);
        float antennaZ = step(0.42, roofUV.y) * step(roofUV.y, 0.58);
        roofBase = mix(roofBase, roofBase * 0.4, antennaX * antennaZ);
      }

      // Roof edge trim (parapet)
      float edgeX = smoothstep(0.0, 0.03, roofUV.x) * smoothstep(0.0, 0.03, 1.0 - roofUV.x);
      float edgeZ = smoothstep(0.0, 0.03, roofUV.y) * smoothstep(0.0, 0.03, 1.0 - roofUV.y);
      float parapet = 1.0 - edgeX * edgeZ;
      roofBase = mix(roofBase, roofBase * 1.25, parapet * 0.4);

      color = roofBase;
    }

    // ─── Focus/Dim ───
    float isFocused = step(abs(vInstanceId - uFocusedId), 0.5)
                    + step(abs(vInstanceId - uFocusedIdB), 0.5);
    isFocused = min(isFocused, 1.0);
    float hasFocus = step(0.0, uFocusedId);
    float dimFactor = mix(1.0, mix(uDimOpacity, 1.0, isFocused), hasFocus);
    float emissiveMult = mix(1.0, mix(uDimEmissive, 1.0, isFocused), hasFocus);
    color *= emissiveMult * dimFactor;

    // ─── Screen-Door Dithering ───
    float isUnfocused = hasFocus * (1.0 - isFocused);
    if (isUnfocused > 0.5) {
      int x = int(mod(gl_FragCoord.x, 4.0));
      int y = int(mod(gl_FragCoord.y, 4.0));
      int idx = x + y * 4;
      float bayer;
      if (idx == 0) bayer = 0.0;    else if (idx == 1) bayer = 0.5;
      else if (idx == 2) bayer = 0.125; else if (idx == 3) bayer = 0.625;
      else if (idx == 4) bayer = 0.75;  else if (idx == 5) bayer = 0.25;
      else if (idx == 6) bayer = 0.875; else if (idx == 7) bayer = 0.375;
      else if (idx == 8) bayer = 0.1875; else if (idx == 9) bayer = 0.6875;
      else if (idx == 10) bayer = 0.0625; else if (idx == 11) bayer = 0.5625;
      else if (idx == 12) bayer = 0.9375; else if (idx == 13) bayer = 0.4375;
      else if (idx == 14) bayer = 0.8125; else bayer = 0.3125;
      if (bayer > uDimOpacity) discard;
    }

    // ─── Atmospheric Fog (squared falloff) ───
    float fogFactor = smoothstep(uFogNear, uFogFar, fogDepth);
    fogFactor = fogFactor * fogFactor;
    color = mix(color, uFogColor, fogFactor);

    gl_FragColor = vec4(color, 1.0);
  }
`;

// ─── Pre-allocated temp objects ────────────────────────────────
const _matrix = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);

// ─── Types ─────────────────────────────────────────────────────

interface InstancedBuildingsProps {
  buildings: CityBuilding[];
  colors: BuildingColors;
  atlasTexture: THREE.CanvasTexture;
  focusedBuilding?: string | null;
  focusedBuildingB?: string | null;
  introMode?: boolean;
  onBuildingClick?: (building: CityBuilding) => void;
  dimOpacity?: number;
  dimEmissive?: number;
  holdRise?: boolean;
  daytime?: number;
}

// Rise animation tracking
interface RiseState {
  startTime: number;
  idx: number;
}

const RISE_DURATION = 0.85; // seconds
const MAX_RISE_TOTAL = 4; // cap total stagger to 4s regardless of building count

// Module-level flag so the rise animation only plays once per session,
// surviving component remounts caused by Next.js navigation.
let hasPlayedRiseGlobal = false;

export default memo(function InstancedBuildings({
  buildings,
  colors,
  atlasTexture,
  focusedBuilding,
  focusedBuildingB,
  introMode,
  onBuildingClick,
  dimOpacity,
  dimEmissive,
  holdRise,
  daytime,
}: InstancedBuildingsProps) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const count = buildings.length;

  // Lookup for login -> index (lowercased)
  const loginToIdx = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < buildings.length; i++) {
      map.set(buildings[i].login.toLowerCase(), i);
    }
    return map;
  }, [buildings]);

  // Shared geometry (unit box with subdivisions for shape deformation)
  const geo = useMemo(() => new THREE.BoxGeometry(1, 1, 1, 2, 4, 2), []);

  // Shader material (created once, uniforms updated reactively)
  const material = useMemo(() => {
    return new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: atlasTexture },
        uRoofColor: { value: new THREE.Color(colors.roof) },
        uFaceColor: { value: new THREE.Color(colors.face) },
        uFogColor: { value: new THREE.Color("#0a1428") },
        uFogNear: { value: 500 },
        uFogFar: { value: 3500 },
        uFocusedId: { value: -1.0 },
        uFocusedIdB: { value: -1.0 },
        uDimOpacity: { value: 0.6 },
        uDimEmissive: { value: 0.5 },
        uTime: { value: 0.0 },
        uSunDirection: { value: new THREE.Vector3(0.4, 0.7, -0.3).normalize() },
        uDaytime: { value: 0.0 },
      },
      vertexShader,
      fragmentShader,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update theme-dependent uniforms without recreating the material
  useEffect(() => {
    material.uniforms.uAtlas.value = atlasTexture;
    material.uniforms.uRoofColor.value.set(colors.roof);
    material.uniforms.uFaceColor.value.set(colors.face);
    material.needsUpdate = true;
  }, [material, atlasTexture, colors.roof, colors.face]);

  // Per-instance attribute buffers
  const { uvFrontData, uvSideData, riseData, tintData, shapeData } = useMemo(() => {
    const uvF = new Float32Array(count * 4);
    const uvS = new Float32Array(count * 4);
    const rise = new Float32Array(count);
    const tint = new Float32Array(count * 4);
    const shape = new Float32Array(count * 4);
    const _c = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const b = buildings[i];
      const seed = b.login.split("").reduce((a, c) => a + c.charCodeAt(0), 0) * 137;

      const bandIndex = Math.min(5, Math.max(0, Math.round(b.litPercentage * 5)));
      const bandRowOffset = bandIndex * ATLAS_BAND_ROWS;

      // Front face UV
      const frontColStart = Math.abs(seed % Math.max(1, ATLAS_COLS - b.windowsPerFloor));
      uvF[i * 4 + 0] = frontColStart / ATLAS_COLS;
      uvF[i * 4 + 1] = bandRowOffset / ATLAS_COLS;
      uvF[i * 4 + 2] = b.windowsPerFloor / ATLAS_COLS;
      uvF[i * 4 + 3] = b.floors / ATLAS_COLS;

      // Side face UV (different column start for variety)
      const sideColStart = Math.abs((seed + 7919) % Math.max(1, ATLAS_COLS - b.sideWindowsPerFloor));
      uvS[i * 4 + 0] = sideColStart / ATLAS_COLS;
      uvS[i * 4 + 1] = bandRowOffset / ATLAS_COLS;
      uvS[i * 4 + 2] = b.sideWindowsPerFloor / ATLAS_COLS;
      uvS[i * 4 + 3] = b.floors / ATLAS_COLS;

      // Rise starts at 0 (will animate to 1)
      rise[i] = 0;

      // Custom color tint (rgb = color, a = flag)
      if (b.custom_color) {
        _c.set(b.custom_color);
        tint[i * 4 + 0] = _c.r;
        tint[i * 4 + 1] = _c.g;
        tint[i * 4 + 2] = _c.b;
        tint[i * 4 + 3] = 1.0;
      } else {
        tint[i * 4 + 0] = 0;
        tint[i * 4 + 1] = 0;
        tint[i * 4 + 2] = 0;
        tint[i * 4 + 3] = 0;
      }

      // Per-instance shape variety:
      // x = shapeType (unused, reserved), y = setbackHeight, z = taperAmount, w = cornerNotch
      const shapeSeed = seed * 31;
      const heightNorm = Math.min(1, b.height / 600);

      // Tall buildings get setbacks more often (like real skyscrapers)
      const hasSetback = heightNorm > 0.3 && ((shapeSeed % 3) !== 0);
      const setbackH = hasSetback ? 0.55 + (shapeSeed % 17) / 17 * 0.3 : 0; // setback at 55-85% height

      // Taper: slight narrowing at top (more common for tall buildings)
      const hasTaper = ((shapeSeed % 5) < 2) && heightNorm > 0.2;
      const taperAmt = hasTaper ? 0.05 + (shapeSeed % 13) / 13 * 0.2 : 0;

      // Corner notch: L-shape cut (rare, adds visual variety)
      const hasNotch = ((shapeSeed % 7) === 0) && heightNorm > 0.15;
      const notchAmt = hasNotch ? 0.05 + (shapeSeed % 11) / 11 * 0.1 : 0;

      shape[i * 4 + 0] = 0; // shapeType (reserved)
      shape[i * 4 + 1] = setbackH;
      shape[i * 4 + 2] = taperAmt;
      shape[i * 4 + 3] = notchAmt;
    }

    return { uvFrontData: uvF, uvSideData: uvS, riseData: rise, tintData: tint, shapeData: shape };
  }, [buildings, count]);

  // Rise animation state
  const risingRef = useRef<RiseState[]>([]);
  const riseInitialized = useRef(false);
  // hasPlayedRise uses the module-level flag (hasPlayedRiseGlobal) so the
  // animation survives component remounts from Next.js navigation.
  const holdRiseRef = useRef(holdRise);
  holdRiseRef.current = holdRise;

  // Initialize instances
  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;

    // Set instance matrices
    for (let i = 0; i < count; i++) {
      const b = buildings[i];
      _position.set(b.position[0], b.height / 2, b.position[2]);
      _scale.set(b.width, b.height, b.depth);
      _matrix.compose(_position, _quaternion, _scale);
      mesh.setMatrixAt(i, _matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;

    // Force a bounding sphere that covers the entire city so raycaster coarse test always passes.
    // computeBoundingSphere() may not work correctly for InstancedMesh in all Three.js versions.
    let maxDist = 0;
    let maxHeight = 0;
    for (let i = 0; i < count; i++) {
      const b = buildings[i];
      const d = Math.sqrt(b.position[0] * b.position[0] + b.position[2] * b.position[2]);
      if (d > maxDist) maxDist = d;
      if (b.height > maxHeight) maxHeight = b.height;
    }
    const radius = Math.sqrt(maxDist * maxDist + maxHeight * maxHeight) + 100;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, maxHeight / 2, 0), radius);
    mesh.boundingBox = null; // let Three.js recompute if needed

    // Set per-instance attributes
    const uvFrontAttr = new THREE.InstancedBufferAttribute(uvFrontData, 4);
    const uvSideAttr = new THREE.InstancedBufferAttribute(uvSideData, 4);
    const riseAttr = new THREE.InstancedBufferAttribute(riseData, 1);
    riseAttr.setUsage(THREE.DynamicDrawUsage);
    const tintAttr = new THREE.InstancedBufferAttribute(tintData, 4);
    const shapeAttr = new THREE.InstancedBufferAttribute(shapeData, 4);

    mesh.geometry.setAttribute("aUvFront", uvFrontAttr);
    mesh.geometry.setAttribute("aUvSide", uvSideAttr);
    mesh.geometry.setAttribute("aRise", riseAttr);
    mesh.geometry.setAttribute("aTint", tintAttr);
    mesh.geometry.setAttribute("aShape", shapeAttr);

    if (hasPlayedRiseGlobal) {
      // Skip rise animation on return visits / subsequent updates
      // Show all buildings at full height immediately
      for (let i = 0; i < count; i++) riseData[i] = 1;
      riseAttr.needsUpdate = true;
      riseInitialized.current = true;
      risingRef.current = [];
    } else {
      // First mount this session: play the staggered rise animation
      hasPlayedRiseGlobal = true;
      riseInitialized.current = false;
      risingRef.current = [];
    }

    mesh.count = count;
  }, [buildings, count, uvFrontData, uvSideData, riseData, tintData, shapeData]);

  // Sync fog uniforms (only when values actually change, e.g. theme switch)
  const lastFogNear = useRef(0);
  const lastFogFar = useRef(0);
  const lastDaytime = useRef(-1);
  useFrame(({ scene, clock }) => {
    if (!material.uniforms) return;
    material.uniforms.uTime.value = clock.elapsedTime;

    // Update daytime uniform
    const dt = daytime ?? 0;
    if (dt !== lastDaytime.current) {
      material.uniforms.uDaytime.value = dt;
      lastDaytime.current = dt;
    }

    const fog = scene.fog as THREE.Fog | null;
    if (!fog) return;
    if (fog.near !== lastFogNear.current || fog.far !== lastFogFar.current) {
      material.uniforms.uFogColor.value.copy(fog.color);
      material.uniforms.uFogNear.value = fog.near;
      material.uniforms.uFogFar.value = fog.far;
      lastFogNear.current = fog.near;
      lastFogFar.current = fog.far;
    }
  });

  // Update focus uniforms
  useEffect(() => {
    if (!material.uniforms) return;
    const idA = focusedBuilding ? loginToIdx.get(focusedBuilding.toLowerCase()) : undefined;
    const idB = focusedBuildingB ? loginToIdx.get(focusedBuildingB.toLowerCase()) : undefined;
    material.uniforms.uFocusedId.value = idA !== undefined ? idA : -1.0;
    material.uniforms.uFocusedIdB.value = idB !== undefined ? idB : -1.0;
  }, [focusedBuilding, focusedBuildingB, loginToIdx, material]);

  // Rise animation + staggered init
  useFrame(({ clock }) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    // Hold rise animation until loading screen is done
    if (holdRiseRef.current) return;

    // Initialize rise animation queue (staggered)
    const now = clock.elapsedTime;
    if (!riseInitialized.current) {
      riseInitialized.current = true;
      const staggerDelay = Math.min(0.003, MAX_RISE_TOTAL / Math.max(1, count));
      const queue: RiseState[] = [];
      for (let i = 0; i < count; i++) {
        queue.push({
          startTime: now + i * staggerDelay,
          idx: i,
        });
      }
      risingRef.current = queue;
    }

    // Early exit if nothing is rising (avoids array allocation per frame)
    const rising = risingRef.current;
    if (rising.length === 0) return;

    const riseAttr = mesh.geometry.getAttribute("aRise") as THREE.InstancedBufferAttribute;
    if (!riseAttr) return;
    const arr = riseAttr.array as Float32Array;

    // Process rising buildings
    let anyChanged = false;
    const nextRising: RiseState[] = [];

    for (let r = 0; r < rising.length; r++) {
      const state = rising[r];
      const elapsed = now - state.startTime;
      if (elapsed < 0) {
        // Not started yet - keep this and all remaining in queue
        for (let j = r; j < rising.length; j++) {
          nextRising.push(rising[j]);
        }
        break;
      }
      const progress = Math.min(1, elapsed / RISE_DURATION);
      // Ease-out cubic
      const t = 1 - Math.pow(1 - progress, 3);
      arr[state.idx] = t;
      anyChanged = true;

      if (progress < 1) {
        nextRising.push(state);
      }
    }

    risingRef.current = nextRising;

    if (anyChanged) {
      riseAttr.needsUpdate = true;
    }
  });

  // ─── Click / Hover interaction (manual raycast, bypasses R3F events) ──

  const { gl, camera } = useThree();
  const raycasterRef = useRef(new THREE.Raycaster());
  const pointerNDC = useRef(new THREE.Vector2());

  // Stable refs so listeners always access latest values
  const buildingsRef = useRef(buildings);
  buildingsRef.current = buildings;
  const onClickRef = useRef(onBuildingClick);
  onClickRef.current = onBuildingClick;
  const introRef = useRef(introMode);
  introRef.current = introMode;

  // Tap state: captured on pointerdown, resolved on pointerup
  const tapRef = useRef<{ time: number; id: number; x: number; y: number } | null>(null);

  useEffect(() => {
    const canvas = gl.domElement;

    const screenToNDC = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      pointerNDC.current.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNDC.current.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    };

    const raycastInstance = (clientX: number, clientY: number): number | null => {
      const mesh = meshRef.current;
      if (!mesh) return null;
      screenToNDC(clientX, clientY);
      raycasterRef.current.setFromCamera(pointerNDC.current, camera);
      const hits: THREE.Intersection[] = [];
      mesh.raycast(raycasterRef.current, hits);
      if (hits.length > 0) {
        hits.sort((a, b) => a.distance - b.distance);
        if (hits[0].instanceId !== undefined) return hits[0].instanceId;
      }
      return null;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (introRef.current) return;
      if (wasAdPointerConsumed()) return;
      if ((window as any).__spireClicked) return;
      const id = raycastInstance(e.clientX, e.clientY);
      if (id !== null && id < buildingsRef.current.length) {
        tapRef.current = { time: performance.now(), id, x: e.clientX, y: e.clientY };
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const tap = tapRef.current;
      if (!tap) return;
      tapRef.current = null;

      const elapsed = performance.now() - tap.time;
      if (elapsed > 400) return;

      const dx = e.clientX - tap.x;
      const dy = e.clientY - tap.y;
      if (dx * dx + dy * dy > 625) return;

      if (tap.id < buildingsRef.current.length) {
        onClickRef.current?.(buildingsRef.current[tap.id]);
      }
    };

    // Hover raycast for cursor:pointer — skip on touch devices (no cursor)
    const isTouch = "ontouchstart" in window || navigator.maxTouchPoints > 0;
    let lastMoveTime = 0;
    const onPointerMove = isTouch ? null : (e: PointerEvent) => {
      if (introRef.current) {
        document.body.style.cursor = "auto";
        return;
      }
      if ((window as any).__spireCursor) return;
      // Throttle hover raycast to ~8Hz
      const now = performance.now();
      if (now - lastMoveTime < 125) return;
      lastMoveTime = now;
      const id = raycastInstance(e.clientX, e.clientY);
      document.body.style.cursor = id !== null ? "pointer" : "auto";
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    if (onPointerMove) canvas.addEventListener("pointermove", onPointerMove);

    return () => {
      canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      if (onPointerMove) canvas.removeEventListener("pointermove", onPointerMove);
      document.body.style.cursor = "auto";
    };
  }, [gl, camera]);

  // Cleanup
  useEffect(() => {
    return () => {
      geo.dispose();
      material.dispose();
    };
  }, [geo, material]);

  if (count === 0) return null;

  return (
    <instancedMesh
      ref={meshRef}
      args={[geo, material, count]}
      frustumCulled={false}
    />
  );
});
