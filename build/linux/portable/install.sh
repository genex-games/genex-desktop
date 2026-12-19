#!/bin/sh
# Adds Genex from this folder to your app launcher, for you alone and without root:
# a launcher entry, the icon and a `genex` command. `./install.sh --remove` takes them away.
# Run it again after moving the folder. The app itself stays in this folder.
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
data=${XDG_DATA_HOME:-$HOME/.local/share}
bin=$HOME/.local/bin
entry=$data/applications/genex.desktop
icon=$data/icons/hicolor/512x512/apps/genex.png
command=$bin/genex

refresh() {
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$data/applications" >/dev/null 2>&1 || true
  fi
}

if [ "${1:-}" = "--remove" ]; then
  rm -f "$entry" "$icon"
  # Only our own link: a `genex` someone else put there stays.
  if [ -L "$command" ] && [ "$(readlink "$command")" = "$here/genex" ]; then rm -f "$command"; fi
  refresh
  echo "Genex is out of your app launcher. This folder is untouched."
  exit 0
fi

if [ ! -x "$here/genex" ]; then
  echo "install.sh must stay in the Genex folder, beside the genex program." >&2
  exit 1
fi

mkdir -p "$data/applications" "$(dirname "$icon")" "$bin"
cp "$here/genex.png" "$icon"
ln -sf "$here/genex" "$command"
# The path is quoted for the desktop entry: a folder with a space in its name still starts.
quoted=$(printf '%s' "$here/genex" | sed 's/[\\"`$]/\\&/g')
cat > "$entry" <<ENTRY
[Desktop Entry]
Type=Application
Name=Genex
GenericName=Game studio
Comment=Self-improving AI game studio
Exec="$quoted" %U
Icon=genex
Terminal=false
StartupWMClass=Genex
Categories=Development;Game;
MimeType=x-scheme-handler/genex;
ENTRY
refresh

echo "Genex is in your app launcher."
case ":$PATH:" in
  *":$bin:"*) echo "From a terminal: genex" ;;
  *) echo "From a terminal: $command (add $bin to PATH for a plain 'genex')" ;;
esac
missing=""
for tool in bwrap socat rg; do
  command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
done
if [ -n "$missing" ]; then
  echo "Genex also needs bubblewrap, socat and ripgrep (not found:$missing). See README.txt."
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "Web games build with npm, which is not installed. See README.txt."
fi
