// Backdrop (studio sweep that follows time of day and weather) and instanced rain/snow particles.
import * as THREE from 'three';

export function makeBackdrop() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uBottom: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color() } },
    vertexShader: /* glsl */`varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */`
      uniform vec3 uTop, uHorizon, uBottom, uSunDir, uSunColor; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        vec3 c = d.y > 0.0 ? mix(uHorizon, uTop, pow(smoothstep(0.0, 0.85, d.y), 0.7)) : mix(uHorizon, uBottom, smoothstep(0.0, 0.35, -d.y));
        float s = max(dot(d, normalize(uSunDir)), 0.0);
        c += uSunColor * (pow(s, 8.0) * 0.18 + pow(s, 64.0) * 0.25) * step(-0.05, uSunDir.y);
        gl_FragColor = vec4(c, 0.0);
      }`,
    side: THREE.BackSide, depthWrite: false, depthTest: true,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), mat);
  m.frustumCulled = false;
  m.renderOrder = -10;
  m.name = 'backdrop';
  return m;
}

// Rain: camera-facing streaks; snow: soft flakes. Both live in a box around the view target and are
// animated entirely in the vertex shader from per-instance seeds (no CPU work per frame).
export function makePrecipitation(maxCount) {
  const quad = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = quad.index; geo.setAttribute('position', quad.attributes.position); geo.setAttribute('uv', quad.attributes.uv);
  const seeds = new Float32Array(maxCount * 4);
  let s = 1234567;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < maxCount * 4; i++) seeds[i] = rnd();
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geo.instanceCount = 0;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(40, 24, 40) },
      uWind: { value: new THREE.Vector2() }, uSnow: { value: 0 }, uColor: { value: new THREE.Color(0.7, 0.75, 0.8) }, uSize: { value: 1 },
    },
    vertexShader: /* glsl */`
      attribute vec4 aSeed; uniform float uTime, uSnow, uSize; uniform vec3 uCenter, uBox; uniform vec2 uWind;
      varying vec2 vUv; varying float vFade;
      void main(){
        vUv = uv;
        float speed = mix(11.0 + aSeed.w * 4.0, 1.1 + aSeed.w * 0.6, uSnow);
        vec3 vel = vec3(uWind.x * mix(0.5, 0.35, uSnow), -speed, uWind.y * mix(0.5, 0.35, uSnow));
        vec3 p = aSeed.xyz * uBox + vel * uTime;
        p.x += uSnow * 0.4 * sin(uTime * (0.8 + aSeed.w) + aSeed.x * 40.0);
        p.z += uSnow * 0.4 * cos(uTime * (0.7 + aSeed.w) + aSeed.z * 40.0);
        vec3 lo = uCenter - uBox * 0.5;
        p = lo + mod(p - lo, uBox);
        vFade = smoothstep(0.0, 0.12, (p.y - lo.y) / uBox.y) * (1.0 - smoothstep(0.85, 1.0, (p.y - lo.y) / uBox.y));
        vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 up = mix(normalize(vel), camU, uSnow);
        vec3 toCam = normalize(cameraPosition - p);
        vec3 right = mix(normalize(cross(up, toCam)), camR, uSnow);
        float w = mix(0.018, 0.07, uSnow) * uSize, h = mix(0.55, 0.07, uSnow) * uSize;
        vec3 wp = p + right * position.x * w + up * position.y * h;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uSnow; varying vec2 vUv; varying float vFade;
      void main(){
        vec2 c = vUv - 0.5;
        float a = mix(smoothstep(0.5, 0.0, abs(c.x)) * smoothstep(0.5, 0.2, abs(c.y)) * 0.45, smoothstep(0.5, 0.15, length(c)) * 0.9, uSnow);
        gl_FragColor = vec4(uColor, a * vFade);
      }`,
    transparent: true, depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.name = 'precipitation';
  mesh.userData.max = maxCount;
  return mesh;
}
