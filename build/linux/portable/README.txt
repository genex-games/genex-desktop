Genex __VERSION__ for Linux (x64), portable folder
https://github.com/genex-games/genex-desktop

Start it
  ./genex

Add it to your app launcher (no root; works for you alone)
  1. Move this folder where it should live, for example ~/.local/opt/Genex
  2. ./install.sh
  Take it away again with ./install.sh --remove

What it needs
  Genex runs its agents in a sandbox made of three programs. npm, the last
  name below, is optional: without it Genex builds web games with its own
  Node.js and npm.
    Ubuntu, Debian   sudo apt install bubblewrap socat ripgrep npm
    Fedora           sudo dnf install bubblewrap socat ripgrep npm
    Arch, Omarchy    sudo pacman -S bubblewrap socat ripgrep npm

Updates
  This folder does not update itself. Genex tells you when a new version is
  out; download it and replace the folder. On Ubuntu, Debian and Fedora the
  .deb and .rpm from the same page update with your system instead.

Tiling desktops (Omarchy's Hyprland, sway, i3)
  Give Genex a workspace of its own. Its window needs 1080 x 680, and a
  narrower tile cuts its right side off. Beside other windows, make it a
  floating window instead.
