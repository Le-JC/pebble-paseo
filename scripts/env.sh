# Puts pebble-tool, a Python for it, and (without root) the emulator's libraries on the path.
export PATH="$HOME/.local/bin:$PATH"
if ! command -v python3 >/dev/null; then
  for dir in "${XDG_DATA_HOME:-$HOME/.local/share}"/uv/python/cpython-3.13*/bin; do PATH="$dir:$PATH"; done
fi
libs="${PEBBLE_EMULATOR_LIBS:-${XDG_DATA_HOME:-$HOME/.local/share}/pebble-emulator-libs}/usr/lib/x86_64-linux-gnu"
if [ -d "$libs" ]; then export LD_LIBRARY_PATH="$libs:$libs/pulseaudio${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; fi
