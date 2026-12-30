#!/bin/bash
# Qualify existing legacy test commands in an isolated Ubuntu environment.
# Invoke with bash. No root, install hooks, shared writable cache or test discovery.
set -euo pipefail
umask 077
fail() { echo "overlay held: $1" >&2; exit 78; }
[[ $# -ge 3 && $2 == -- ]] || fail usage
profile=$1
shift 2
case "$profile" in numpy|imaging) ;; *) fail profile ;; esac
[[ $(id -u) != 0 && $(dpkg --print-architecture) == amd64 ]] || fail host
grep -qx 'VERSION_CODENAME=noble' /etc/os-release || fail release
[[ $(/usr/bin/python3 -I -B -c 'import sys; print(sys.version_info[:2])') == '(3, 12)' ]] || fail abi
work=$(mktemp -d /tmp/conductor-overlay.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
(
  cd "$work"
  cat > sha256 <<'LOCK'
1b0ef0ad0893ff77bf7d5ab75723771788e16137ea1efde557dbac7b7b83a758  libblas3_3.12.0-3build1.1_amd64.deb
97476f3e8e20729471d7593b80b7fc5f080fe574325e738373ff9a1e66f10189  libgfortran5_14.2.0-4ubuntu2~24.04.2_amd64.deb
05ced5049d4fd393e0ae6dc71211e7c07ed0c85e8099649d679cf4b5a1aed59b  liblapack3_3.12.0-3build1.1_amd64.deb
480e35b664e381dc6bb9627b728e138ae13acd3ebb9dffd220fb8806709e69f1  python3-numpy_1%3a1.26.4+ds-6ubuntu1_amd64.deb
LOCK
  if [[ $profile == imaging ]]; then
    cat >> sha256 <<'LOCK'
2413ea0f6670d6610ee7c2f550551d69fa341f4b9c78e20eb397f0d1bbe914cb  libgraphite2-3_1.3.14-2ubuntu0.24.04.1_amd64.deb
352f50b949965e8f7c3de8e68bd4b2145f593ea5c64bb304bed8b8fdd8d77ad5  libharfbuzz0b_8.3.0-2ubuntu0.1_amd64.deb
94bfa8908323a469292bd68ccae984414e8f5f1dc28cacbe952b7cbce36c6865  libimagequant0_2.18.0-1build1_amd64.deb
f48368ce55ac35c4723a158c74f2c48f4398570d6f3207874e3a14e1cdada71d  liblcms2-2_2.14-2ubuntu0.1_amd64.deb
494ae4b87ff5f79d1f52dd93b16c58774a50763e5b3f31cff4fe94f30f814462  libopenjp2-7_2.5.0-2ubuntu0.6_amd64.deb
6817de16981bbc8bf5346cf55516fc53d8f1ac851ab76b2bfd84b4a2190c3302  libraqm0_0.10.1-1build1_amd64.deb
15e98f127e1fdbf0889cf4b2f5604b60a6da0b988f20bf34731c9a2307d490d6  libwebpdemux2_1.3.2-0.4build3_amd64.deb
0dd0f2de0fbbda7239209332ddfe512f4383d0489dd3f9fb25398f58c1621724  libwebpmux3_1.3.2-0.4build3_amd64.deb
1c37df51bbcac9da783d709fbba4278fb4e9ef045fc97df361729dbc92620b9c  python3-pil_10.2.0-1ubuntu1.5_amd64.deb
LOCK
  fi
  packages=()
  while read -r hash file; do
    package=${file%%_*}
    version=${file#*_}
    version=${version%_amd64.deb}
    packages+=("$package=${version//%3a/:}")
  done < sha256
  timeout 45s apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=8 download "${packages[@]}" > fetch.log
  sha256sum --strict --check --quiet sha256
  while read -r hash file; do
    dpkg-deb -x "$file" image
  done < sha256
)
lib=$work/image/usr/lib
export PYTHONNOUSERSITE=1 PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH=$lib/python3/dist-packages
export LD_LIBRARY_PATH=$lib/x86_64-linux-gnu/blas:$lib/x86_64-linux-gnu/lapack:$lib/x86_64-linux-gnu
/usr/bin/python3 -B -P -c 'import numpy as n; assert n.__version__=="1.26.4" and n.allclose(n.linalg.solve([[1.,2.],[2.,1.]],[5.,4.]),[1.,2.])'
if [[ $profile == imaging ]]; then
  /usr/bin/python3 -B -P -c 'from PIL import Image; assert Image.__version__=="10.2.0" and Image.new("RGB",(2,2)).size==(2,2)'
fi
printf 'overlay=%s lock=%s\n' "$profile" "$(sha256sum "$work/sha256" | cut -d' ' -f1)"
"$@"
