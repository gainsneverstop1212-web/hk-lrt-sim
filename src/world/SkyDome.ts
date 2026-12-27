import * as THREE from 'three';

export interface SkyLook {
  zenith: number;
  horizon: number;
  cloudLit: number;
  cloudShade: number;
  /** 0 = clear, 1 = fully covered */
  cover: number;
  sunGlow: number;
  sunGlowStrength: number;
  stars: number;
}

const vertexShader = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    vec4 p = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.0);
    gl_Position = p.xyww;
  }
`;

const fragmentShader = /* glsl */ `
  varying vec3 vDir;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uCloudLit;
  uniform vec3 uCloudShade;
  uniform vec3 uGlow;
  uniform vec3 uSunDir;
  uniform float uGlowStrength;
  uniform float uCover;
  uniform float uStars;
  uniform float uTime;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 d = normalize(vDir);
    float h = max(d.y, 0.0);
    float sun = max(dot(d, uSunDir), 0.0);

    vec3 col = mix(uHorizon, uZenith, pow(smoothstep(0.0, 0.62, h), 0.62));
    col += uGlow * uGlowStrength * (pow(sun, 7.0) * 0.32 + pow(sun, 90.0) * 0.7);
    col += uGlow * uGlowStrength * smoothstep(0.99965, 0.9999, sun) * 9.0 * (1.0 - uCover);

    if (uStars > 0.0) {
      vec2 sp = d.xz / (h + 0.35) * 130.0;
      float s = step(0.9955, hash(floor(sp))) * smoothstep(0.42, 0.0, length(fract(sp) - 0.5));
      col += s * uStars * smoothstep(0.08, 0.4, h);
    }

    // Cloud layer on a flat plane overhead
    float fade = smoothstep(0.015, 0.2, d.y);
    if (fade > 0.0) {
      vec2 cp = d.xz / (d.y + 0.09) * 0.85 + uTime * 0.0035;
      float n = fbm(cp * 1.25 + fbm(cp * 0.55) * 0.9);
      float edge = mix(0.66, 0.1, uCover);
      float cloud = smoothstep(edge, edge + mix(0.26, 0.42, uCover), n);
      float thick = smoothstep(edge + 0.08, edge + 0.5, fbm(cp * 1.25 + uSunDir.xz * 0.22 + 0.7));
      vec3 cc = mix(uCloudLit, uCloudShade, thick * 0.75 + uCover * 0.2);
      cc += uGlow * uGlowStrength * pow(sun, 10.0) * 0.3 * (1.0 - thick);
      col = mix(col, cc, cloud * fade * mix(0.86, 1.0, uCover));
    }

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Sky with moving clouds. It also lights the scene, as the source of the reflection map. */
export class SkyDome {
  public readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly scene: THREE.Scene;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly bakeScene = new THREE.Scene();
  private envTarget: THREE.WebGLRenderTarget | null = null;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    this.scene = scene;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    const mat = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uCloudLit: { value: new THREE.Color() },
        uCloudShade: { value: new THREE.Color() },
        uGlow: { value: new THREE.Color() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uGlowStrength: { value: 1 },
        uCover: { value: 0.3 },
        uStars: { value: 0 },
        uTime: { value: 0 },
      },
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), mat);
    this.mesh.name = 'SkyDome';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    scene.add(this.mesh);
  }

  public setLook(look: SkyLook, sunDir: THREE.Vector3): void {
    const u = this.mesh.material.uniforms;
    u.uZenith.value.setHex(look.zenith);
    u.uHorizon.value.setHex(look.horizon);
    u.uCloudLit.value.setHex(look.cloudLit);
    u.uCloudShade.value.setHex(look.cloudShade);
    u.uGlow.value.setHex(look.sunGlow);
    u.uGlowStrength.value = look.sunGlowStrength;
    u.uCover.value = look.cover;
    u.uStars.value = look.stars;
    u.uSunDir.value.copy(sunDir).normalize();

    this.bakeScene.add(this.mesh);
    const next = this.pmrem.fromScene(this.bakeScene, 0, 0.1, 100);
    this.scene.add(this.mesh);
    this.envTarget?.dispose();
    this.envTarget = next;
    this.scene.environment = next.texture;
  }

  public update(dt: number): void {
    this.mesh.material.uniforms.uTime.value += dt;
  }

  public dispose(): void {
    this.scene.remove(this.mesh);
    this.scene.environment = null;
    this.envTarget?.dispose();
    this.pmrem.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
