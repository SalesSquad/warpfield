# MicroFusion decorative nebula candidate — 2026-12-10

Existing visual receiver: Warpfield background ShaderMaterial in src/components/warp/engine.ts. Candidate hoists uniform-only nebula center and palette calculations from fragment to vertex stage. Pure decorative rendering: no controls, navigation, authority, simulation, route, model or external effects changed.

Exact base b0abce1e6ef1b2d9dccb7d519bd9b7604d1def7c engine blob 0dc20214a07891592837fedb8fd30013a1e26e51; candidate 78f164c2acabb75dac1a832f40de38ffda24e543 blob d40a19634b75623b7705edb24081cb1ab269a36c. Each physical QA lane fetched both exact source revisions and checked blob identities, extracted only original bgVert/bgFrag GLSL, compiled and linked through actual WebGL, rendered 24 pairs of 320x180 synthetic decorative frames with identical uniforms and RGBA readback. Dedicated temporary task profile and source directory; no personal profile or persistent settings.

- Apple M5 Pro: Chrome ANGLE Metal, MBP process 28659 exit0. 5,529,600 channel comparisons, 3 differed by one 8-bit code, max delta 1.
- Apple M6: Chrome ANGLE Metal, Mini process 30865 exit0. Same count, 3 differed by one code, max delta 1. Air offline.
- Timing measured but not qualified: Mini EXT_disjoint_timer_query process 30929, only 2/6 old samples and 0/6 candidate samples valid; 10 invalid. MBP process 29062 100-draw batch wall timings mostly zero, insufficient resolution or deferred work. No speedup claim.
- UpCloud CI01 exact candidate, task-local cached Node22.22.0 with offline locked 436 packages; actual npm run typecheck passed, job f7bdffa1f6a20932. Prettier fails on one original unrelated multiline import; baseline and candidate formatter diff identical, observed job 3274f3eb139f8ee0 exit0 (comparison command).
- Full existing product preview and actual frame-time performance unqualified. Candidate held, no merge or deployment. Keep original renderer default until valid timing and original applicable owner checks. This is not a generic MicroFusion runtime or physical-system capability.
