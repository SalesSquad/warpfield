# Incremental Atlas mission compiler — qualification 2026-12-08

Base: 7dcd516a5ccb0cd63a5755bd52e7feaeeffa62a9. Qualified executable source/binary: eeaeb6a161128e7ff1cc3399ba057bd5b8696108. Browser and benchmark scripts at 6c232a10ad47d1c26cea97fb7c7092c19a65b7be. Original WASM SHA256 b529a8e66c8b4cc65785bdf79a7d6af5b5c2a8e2968159db2a532ce50bfc6f5f; new 0ddea43a0b359fb0682dc3c7d6579b18403c24ea2dfecd54afa10547c76836ae (242738 bytes).

## Method

One previous accepted itinerary is cached per installed Atlas instance. Exact root snapshot, digest and common visit+dwell prefix are required. Replay all reused commands and check geometry, trace points and boundary digests before compiling the changed suffix. Full commit replay unchanged; no implicit approval. Logical candidate tick budget retained even when work is reused. Changed root, pack install or initialization prevents reuse; cache rejection retries the original cold route. Stable legacy checkpoint namespace and explicit accepted previous WASM identity preserve old receipt identity after exact replay; append-only checkpoint records are not rewritten. Old software is not promised to read a newly written header.

## Results

Native fixed-prefix comparison: 41 actual Atlas itineraries, 221057 logical candidate ticks, 155079 avoided; median approximately 2.3x. Distinct sequential edit workload compares the original shipped and new WASM binaries, checks all returned route points, arrival boundaries, digest and logical work, plus actual legacy flight execution and replay under the new runtime. 41/41 parity on each host. 221057 logical candidate ticks, 151476 avoided (68.5235%). 12 alternating paired batches, excludes initialization and warm prefix, includes program setup, finalize and preview extraction.

MacBook Pro median 287.925542 -> 136.214375 ms (2.1138x). Raw old samples [311.686458,277.563417,307.813125,289.486,286.365084,449.517708,322.210333,229.662125,227.161166,267.679875,199.658916,299.146917]; new [145.054625,132.033041,142.001083,140.395709,153.224,145.367875,185.333292,120.667042,118.613708,104.082333,102.493208,122.327958].
Mac mini median 523.9378545 -> 238.8334375 ms (2.1937x). Raw old [509.017084,513.703708,544.540459,541.214417,514.775,512.635958,537.209834,535.138208,491.496583,511.738459,533.100709,536.548917]; new [240.687083,239.347167,240.4285,210.685292,239.077125,238.58975,209.095458,237.189167,239.288667,243.058083,205.112708,235.536625]. Both actual old binary executions and new restores end 36f3596972efa2d6.

Rust workspace release tests 62/62; npm 203+110=313/313; focused actual WASM 16/16, typecheck, changed source eslint and production bundle build pass. Joint browser acceptance on real Chrome, ANGLE Apple M5 Pro Metal: repeated preview zero new candidate ticks, 3 reused stops; verified flight digest 36f3596972efa2d6, 207 resident flight ticks, three linked ground calls, arrival and reload verified, duplicate dispatch disabled, competing writer rejected, zero page/console errors. Existing forecast browser regression pass, zero live commands, rendering continued. Preview listener stopped. No GPU frame-time benchmark.

Log SHA256: workspace d0eb8d72d6a3f70844628fb6f80175e185e9321f6fef88a5845e090a6e2390d6; npm 1809abf0017ae7992d7e40f9efa506d6b49e22364d9da2a8ea3308e552c1e38c; Pro actual WASM bench 270322f9dd7e2d1ba87f9df50e40b13803f54e69e7bc541eb3f8181fd3e56e8f; joint browser fb0da4d2093f1dd108b55d93060c8fb5363da91194e8d2f9ed3b79dc73307dae; futures browser e930353344b2fe6ffcaf78cfc5aaf448795999c822b15008b0b78936dbc9b7df.

Negative experiment: reachability pruning (unmerged 9928dc8b55c12004f37935c0a4a2f95a3c0d5804) matched 38 destinations but only 40121 -> 39953 ticks; no latency advantage. Not included. No UpCloud/Linux execution, paid workers, direct upstream GENOME/SAMPO integration or production deployment. Measurements do not establish global path optimality or generalized speedup.
