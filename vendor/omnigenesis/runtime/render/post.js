// Post pipeline (WebGL2): scene -> HDR target (half float, MSAA on medium/high, depth texture)
//   -> half-res CoC + colour -> tilt-shift bokeh gather (depth-based, miniature focus band)
//   -> emissive-only bloom (mask in HDR alpha) down/up chain
//   -> composite: DoF mix, bloom, exposure, AgX-style filmic curve, gentle grade, vignette, dither,
//      FXAA-lite on the low tier, sRGB encode.
import * as THREE from 'three';

const VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function pass(frag, uniforms, defines = {}) {
  return new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: frag, uniforms, defines, depthTest: false, depthWrite: false });
}

const DEPTH_FN = /* glsl */`
uniform sampler2D tDepth; uniform float uNear, uFar;
float linDepth(vec2 uv){ float z = texture2D(tDepth, uv).x * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
uniform float uFocus, uFocusRange, uMaxCoc, uTilt;
float coc(vec2 uv){
  float d = linDepth(uv);
  float c = (d - uFocus) / (uFocus * uFocusRange);       // signed, >0 behind focus
  c = sign(c) * smoothstep(0.0, 1.0, abs(c));
  float tilt = smoothstep(0.3, 0.78, abs(uv.y - 0.5)) * uTilt; // miniature band across the frame
  return clamp(max(abs(c), tilt), 0.0, 1.0) * uMaxCoc;
}`;

export class Post {
  constructor(renderer) {
    this.r = renderer;
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene(); this.scene.add(this.quad);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.settings = { exposure: 1.0, bloom: 0.9, dof: true, maxCoc: 9, focusRange: 0.55, tilt: 0.36, vignette: 0.32, fxaa: false, bloomLevels: 5, taps: 24, samples: 4 };
    this.targets = null;
    const common = { tDepth: { value: null }, uNear: { value: 0.1 }, uFar: { value: 1000 }, uFocus: { value: 30 }, uFocusRange: { value: 0.2 }, uMaxCoc: { value: 8 }, uTilt: { value: 0.5 } };
    this.common = common;
    this.mDown = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tColor; uniform vec2 uTexel; ${DEPTH_FN}
      void main(){
        vec4 a = texture2D(tColor, vUv + uTexel * vec2(-0.5, -0.5)), b = texture2D(tColor, vUv + uTexel * vec2(0.5, -0.5));
        vec4 c = texture2D(tColor, vUv + uTexel * vec2(-0.5, 0.5)), d = texture2D(tColor, vUv + uTexel * vec2(0.5, 0.5));
        vec3 col = (a.rgb + b.rgb + c.rgb + d.rgb) * 0.25;
        gl_FragColor = vec4(col, coc(vUv));
      }`, { tColor: { value: null }, uTexel: { value: new THREE.Vector2() }, ...common });
    this.mBokeh = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tHalf; uniform vec2 uTexel; uniform float uMaxCocU;
      void main(){
        vec4 center = texture2D(tHalf, vUv);
        float cc = center.a;
        vec3 acc = center.rgb; float wsum = 1.0;
        const float GA = 2.39996323;
        for (int i = 1; i < TAPS; i++) {
          float r = sqrt(float(i) / float(TAPS)) * uMaxCocU;
          float th = float(i) * GA;
          vec2 o = vec2(cos(th), sin(th)) * r;
          vec4 s = texture2D(tHalf, vUv + o * uTexel);
          float w = smoothstep(r - 1.0, r + 0.5, min(s.a, cc + 1.5)); // scatter-as-gather; no background bleed into sharp pixels
          acc += s.rgb * w; wsum += w;
        }
        gl_FragColor = vec4(acc / wsum, cc);
      }`, { tHalf: { value: null }, uTexel: { value: new THREE.Vector2() }, uMaxCocU: { value: 8 } }, { TAPS: 24 });
    this.mBloomPre = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tColor; uniform vec2 uTexel;
      void main(){
        vec3 c = vec3(0.0);
        for (int x = -1; x <= 1; x += 2) for (int y = -1; y <= 1; y += 2) { vec4 s = texture2D(tColor, vUv + uTexel * vec2(x, y)); c += s.rgb * s.a; }
        c *= 0.25;
        gl_FragColor = vec4(min(c, vec3(40.0)), 1.0);
      }`, { tColor: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.mBloomDown = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel;
      void main(){
        vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
        c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb;
        c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
        gl_FragColor = vec4(c / 8.0, 1.0);
      }`, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.mBloomUp = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tSrc; uniform sampler2D tPrev; uniform vec2 uTexel; uniform float uMix;
      void main(){
        vec3 c = vec3(0.0);
        c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 0.0)).rgb * 2.0 + texture2D(tSrc, vUv + uTexel * vec2(1.0, 0.0)).rgb * 2.0;
        c += texture2D(tSrc, vUv + uTexel * vec2(0.0, -1.0)).rgb * 2.0 + texture2D(tSrc, vUv + uTexel * vec2(0.0, 1.0)).rgb * 2.0;
        c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb;
        c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
        gl_FragColor = vec4(c / 12.0 + texture2D(tPrev, vUv).rgb * uMix, 1.0);
      }`, { tSrc: { value: null }, tPrev: { value: null }, uTexel: { value: new THREE.Vector2() }, uMix: { value: 1 } });
    this.mComp = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tColor; uniform sampler2D tDof; uniform sampler2D tBloom;
      uniform float uExposure, uBloom, uVignette, uDofOn, uTime; uniform vec2 uTexel; uniform vec3 uGrade; ${DEPTH_FN}
      vec3 agx(vec3 c){
        const mat3 inM = mat3(0.856627153315983, 0.137318972929847, 0.11189821299995, 0.0951212405381588, 0.761241990602591, 0.0767994186031903, 0.0482516061458583, 0.101439036467562, 0.811302368396859);
        const mat3 outM = mat3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826, -0.11060664309660323, 1.157823702216272, -0.11060664309660294, -0.016493938717834573, -0.016493938717834257, 1.2519364065950405);
        c = inM * max(c, vec3(1e-10));
        c = clamp(log2(c), -12.47393, 4.026069);
        c = (c + 12.47393) / 16.5;
        vec3 x2 = c * c, x4 = x2 * x2;
        c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + 0.4298 * x2 + 0.1191 * c - 0.00232;
        // punchy look: a little saturation and contrast back
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = l + (c - l) * 1.4;
        c = c + (c - 0.5) * 0.22 * (1.0 - abs(c - 0.5) * 2.0); // gentle S-curve contrast
        c = outM * c;
        return clamp(pow(max(c, 0.0), vec3(2.2)), 0.0, 1.0);
      }
      vec3 tone(vec3 c){ return agx(c * uExposure); }
      vec3 srgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
      float luma(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
      vec3 sceneAt(vec2 uv){
        vec3 sharp = texture2D(tColor, uv).rgb;
        if (uDofOn > 0.5) {
          vec4 b = texture2D(tDof, uv);
          float c = coc(uv) / max(uMaxCoc, 1e-3);
          sharp = mix(sharp, b.rgb, smoothstep(0.08, 0.45, c));
        }
        return sharp;
      }
      void main(){
        vec3 col = sceneAt(vUv);
        col += texture2D(tBloom, vUv).rgb * uBloom;
        vec3 ldr = tone(col);
        #ifdef FXAA
        {
          vec3 n = tone(sceneAt(vUv + vec2(0.0, uTexel.y))), s = tone(sceneAt(vUv - vec2(0.0, uTexel.y)));
          vec3 e = tone(sceneAt(vUv + vec2(uTexel.x, 0.0))), w = tone(sceneAt(vUv - vec2(uTexel.x, 0.0)));
          float lc = luma(ldr), ln = luma(n), ls = luma(s), le = luma(e), lw = luma(w);
          float range = max(max(max(ln, ls), max(le, lw)), lc) - min(min(min(ln, ls), min(le, lw)), lc);
          float k = smoothstep(0.06, 0.22, range);
          ldr = mix(ldr, (n + s + e + w + ldr * 2.0) / 6.0, k * 0.65);
        }
        #endif
        ldr *= uGrade;
        vec2 q = vUv - 0.5;
        ldr *= 1.0 - uVignette * smoothstep(0.25, 0.95, dot(q, q) * 2.2);
        vec3 o = srgb(clamp(ldr, 0.0, 1.0));
        float n = fract(sin(dot(gl_FragCoord.xy + uTime, vec2(12.9898, 78.233))) * 43758.5453);
        o += (n - 0.5) / 255.0;
        gl_FragColor = vec4(o, 1.0);
      }`, { tColor: { value: null }, tDof: { value: null }, tBloom: { value: null }, uExposure: { value: 1 }, uBloom: { value: 0.8 }, uVignette: { value: 0.3 }, uDofOn: { value: 1 }, uTime: { value: 0 }, uTexel: { value: new THREE.Vector2() }, uGrade: { value: new THREE.Vector3(1, 1, 1) }, ...common });
  }
  configure(tier) {
    const T = {
      low: { samples: 0, fxaa: true, taps: 12, bloomLevels: 3, maxCoc: 4 },
      medium: { samples: 4, fxaa: false, taps: 18, bloomLevels: 4, maxCoc: 5 },
      high: { samples: 4, fxaa: false, taps: 28, bloomLevels: 5, maxCoc: 6 },
    }[tier];
    Object.assign(this.settings, T);
    this.mBokeh.defines.TAPS = T.taps; this.mBokeh.needsUpdate = true;
    if (T.fxaa) this.mComp.defines.FXAA = ''; else delete this.mComp.defines.FXAA;
    this.mComp.needsUpdate = true;
    this.dispose();
  }
  dispose() {
    if (!this.targets) return;
    // w/h are dimensions, not GPU resources; release the explicit target set.
    const { hdr, half, dof, bloom, bloomUp } = this.targets;
    for (const t of [hdr, half, dof, ...bloom, ...bloomUp]) t.dispose();
    this.targets = null;
  }
  ensure(w, h) {
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    this.dispose();
    const mk = (W, H, opts = {}) => new THREE.WebGLRenderTarget(Math.max(1, W), Math.max(1, H), { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, ...opts });
    const depthTexture = new THREE.DepthTexture(w, h);
    depthTexture.type = THREE.UnsignedIntType;
    const hdr = mk(w, h, { depthBuffer: true, depthTexture, samples: this.settings.samples });
    const hw = Math.ceil(w / 2), hh = Math.ceil(h / 2);
    const bloom = [];
    for (let i = 0; i < this.settings.bloomLevels; i++) bloom.push(mk(Math.ceil(w / (4 << i)), Math.ceil(h / (4 << i))));
    const bloomUp = bloom.map((t) => mk(t.width, t.height));
    this.targets = { w, h, hdr, half: mk(hw, hh), dof: mk(hw, hh), bloom, bloomUp };
  }
  draw(mat, target) { this.quad.material = mat; this.r.setRenderTarget(target); this.r.render(this.scene, this.cam); }
  render(scene, camera, { focus, time, grade, exposure, bloom }) {
    const r = this.r;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    this.ensure(size.x, size.y);
    const T = this.targets, S = this.settings;
    r.setRenderTarget(T.hdr);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.render(scene, camera);
    const c = this.common;
    c.tDepth.value = T.hdr.depthTexture; c.uNear.value = camera.near; c.uFar.value = camera.far;
    c.uFocus.value = focus; c.uFocusRange.value = S.focusRange; const cocScale = Math.min(2.2, Math.max(0.7, Math.min(T.w, T.h * 1.6) / 1200)); S.cocPx = S.maxCoc * cocScale; c.uMaxCoc.value = S.dof ? S.cocPx : 0; c.uTilt.value = S.tilt * Math.min(1, Math.max(0.45, T.w / T.h / 1.3)); // gentler band on portrait screens
    if (S.dof) {
      this.mDown.uniforms.tColor.value = T.hdr.texture; this.mDown.uniforms.uTexel.value.set(1 / T.w, 1 / T.h);
      this.draw(this.mDown, T.half);
      this.mBokeh.uniforms.tHalf.value = T.half.texture; this.mBokeh.uniforms.uTexel.value.set(1 / T.half.width, 1 / T.half.height);
      this.mBokeh.uniforms.uMaxCocU.value = S.cocPx;
      this.draw(this.mBokeh, T.dof);
    }
    // bloom
    this.mBloomPre.uniforms.tColor.value = T.hdr.texture; this.mBloomPre.uniforms.uTexel.value.set(1 / T.w, 1 / T.h);
    this.draw(this.mBloomPre, T.bloom[0]);
    for (let i = 1; i < T.bloom.length; i++) {
      this.mBloomDown.uniforms.tSrc.value = T.bloom[i - 1].texture; this.mBloomDown.uniforms.uTexel.value.set(1 / T.bloom[i - 1].width, 1 / T.bloom[i - 1].height);
      this.draw(this.mBloomDown, T.bloom[i]);
    }
    let prev = T.bloom[T.bloom.length - 1];
    for (let i = T.bloom.length - 2; i >= 0; i--) {
      this.mBloomUp.uniforms.tSrc.value = prev.texture; this.mBloomUp.uniforms.tPrev.value = T.bloom[i].texture;
      this.mBloomUp.uniforms.uTexel.value.set(1 / prev.width, 1 / prev.height); this.mBloomUp.uniforms.uMix.value = 1;
      this.draw(this.mBloomUp, T.bloomUp[i]);
      prev = T.bloomUp[i];
    }
    const m = this.mComp.uniforms;
    m.tColor.value = T.hdr.texture; m.tDof.value = T.dof.texture; m.tBloom.value = prev.texture;
    m.uExposure.value = exposure ?? S.exposure; m.uBloom.value = (bloom ?? S.bloom) * 0.5; m.uVignette.value = S.vignette; m.uDofOn.value = S.dof ? 1 : 0;
    m.uTime.value = time % 100; m.uTexel.value.set(1 / T.w, 1 / T.h);
    if (grade) m.uGrade.value.copy(grade);
    this.draw(this.mComp, null);
  }
}
