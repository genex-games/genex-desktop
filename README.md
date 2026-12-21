<p align="center">
  <a href="https://genex.games">
    <picture>
      <source srcset=".github/logo-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset=".github/logo-light.svg" media="(prefers-color-scheme: light)">
      <img src=".github/logo-light.svg" alt="Genex" width="320">
    </picture>
  </a>
</p>
<p align="center"><b>English</b> · <a href="README.ru.md">Русский</a> · <a href="README.es.md">Español</a> · <a href="README.pt-BR.md">Português</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.zh-Hans.md">简体中文</a></p>
<p align="center">Open-source desktop app for AI-native game dev.<br>Agents set up the engine, build your game and play-test it by themselves.</p>
<p align="center">
  <a href="https://github.com/genex-games/genex-desktop/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/genex-games/genex-desktop?style=flat-square" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/genex-games/genex-desktop?style=flat-square" /></a>
  <a href="https://github.com/genex-games/genex-desktop/actions/workflows/check.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/genex-games/genex-desktop/check.yml?branch=dev&style=flat-square&label=build" /></a>
</p>

<p align="center"><img src=".github/banner.png" alt="Genex, a desktop app for game dev with AI: Unreal Engine, Unity, Godot, Roblox and Three.js, with built-in game dev tools" width="100%"></p>

---

### Download

| Platform | Download |
| --- | --- |
| macOS (Apple Silicon) | [`Genex.dmg`](https://github.com/genex-games/genex-desktop/releases/latest/download/Genex.dmg) |
| Linux (x64) | `.deb`, `.rpm` or `.zip` from the [latest release](https://github.com/genex-games/genex-desktop/releases/latest). The `.deb` and `.rpm` add the Genex package repository, so your system's updates (Software Updater, `apt`, `dnf`) bring every later version. On Arch and Omarchy use the `.zip`: [three steps](#arch-and-omarchy) |
| Windows (x64), preview | [`Genex-Setup.exe`](https://github.com/genex-games/genex-desktop/releases/latest/download/Genex-Setup.exe). Not signed yet: if Windows warns, choose More info, then Run anyway |

Genex is early: expect rough edges, and tell us about them in
[issues](https://github.com/genex-games/genex-desktop/issues).

#### Arch and Omarchy

The `.zip` is a portable folder with its own installer. No root is needed for Genex itself:

```sh
sudo pacman -S bubblewrap socat ripgrep npm   # the agents' sandbox, and npm for web games
unzip Genex-linux-x64.zip -d ~/.local/opt
~/.local/opt/Genex-linux-x64/install.sh   # launcher entry, icon and a `genex` command
```

`install.sh --remove` takes the launcher entry away. The folder does not update itself: Genex
tells you when a new version is out, and you replace the folder with the new download.

On a tiling desktop (Omarchy's Hyprland, sway, i3) give Genex a workspace of its own: its window
needs 1080 × 680, and a narrower tile cuts its right side off. Beside other windows, make it a
floating window instead.

There is also a community package on the AUR, `genex-desktop-bin`, kept by a volunteer:
`yay -S genex-desktop-bin`. It can lag a release behind.

### What it does

→ Build in Unreal Engine, Unity, Godot, Roblox Studio or Three.js\
→ Any AI: Claude Code, Codex (ChatGPT), Antigravity, Cursor, Grok, OpenCode and OpenRouter\
→ Or local models: Ollama, LM Studio, llama.cpp\
→ Multi-agent: mix models across the main agent, workers and reviewers\
→ Built-in game dev tools: Blender, Tripo, Meshy, Uthana, ElevenLabs, fal ([Genex Tools](#genex-tools))\
→ Server-authoritative multiplayer in one prompt\
→ Publish to Web, Mac, Windows and Linux

### Genex Tools

The best AI tools for game assets behind one CLI and one MCP server. Your coding agent calls one
tool, and Genex routes the job to the right model:

| Asset | Tools |
| --- | --- |
| 3D models | Tripo, Meshy |
| Rigged characters | Meshy |
| Animation | Uthana |
| Sound effects, music and voice | ElevenLabs |
| Images, textures and video | GPT Image, Gemini, MiniMax, fal |
| Local 3D editing | Blender |

One account and one credit balance. Genex Tools are built into the app and work from Claude Code,
Codex or any MCP client:

- CLI: `npx @genex-ai/cli-demo`
- MCP server: `https://mcp.genex.games/mcp`

More at [genex.games/tools](https://genex.games/tools).

> [!TIP]
> Have a tool your games need? [Build a plugin](#build-a-plugin) and put it in the Genex
> Marketplace for everyone.

### Contributing

You need macOS on Apple Silicon, Git and Node 24.

```bash
git clone https://github.com/genex-games/genex-desktop.git
cd genex-desktop
nvm install && nvm use   # Node 24, from .nvmrc
npm ci
npm run studio:dev -- start --profile first-run --fixture app-basics
```

The fixture runs the app with scripted models and sample games, so it needs no account. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request; coding agents start at
[AGENTS.md](AGENTS.md).

### Build a plugin

Plugins give Genex's agents new tools: an asset generator, an engine bridge, a service your
game talks to. The Blender and Genex tools that ship with the app are plugins too. From a Genex
checkout:

```bash
npm run plugin:new -- my-plugin --out ~/studio-plugins   # scaffold it from the example
npm run plugin:doctor -- ~/studio-plugins/my-plugin      # check it the way Genex will
```

1. **Try it**: in the app, **Plugins → Add → Load local plugin…** and pick the folder.
2. **Share it**: push it to a public GitHub repository and publish a release for each version.
   Anyone can install it from there with **Plugins → Add → Install from GitHub…**.
3. **List it**: open a pull request to
   [genex-plugins](https://github.com/genex-games/genex-plugins/blob/main/CONTRIBUTING.md). A
   maintainer reviews it, and it appears in every Genex app's Marketplace.

The [plugin guide](docs/PLUGIN_GUIDE.md) covers tools, panels, settings and accounts.

### Documentation

- [Product overview](docs/agent/context.md): what the app does, with a page per feature
- [Developer field guide](docs/STUDIO-DEVELOPER-FIELD-GUIDE.md): run commands and where data lives
- [Release operations](docs/release-operations.md): packaging, signing and publishing a release

### Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by
[SignPath Foundation](https://signpath.org/).

Windows builds are signed only when GitHub Actions builds them from this repository's source,
and a maintainer approves each release before it is signed.
Until that signing is in place, Windows builds ship unsigned as a preview; every release lists
each file's SHA-256 in `SHA256SUMS`.

- Committers and reviewers: [members of genex-games](https://github.com/orgs/genex-games/people)
- Approvers: [owners of genex-games](https://github.com/orgs/genex-games/people?query=role%3Aowner)

Privacy: what Genex stores and sends is in its [privacy policy](PRIVACY.md); connected providers,
plugins and services have their own policies.

---

[Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Code signing policy](#code-signing-policy) ·
[MIT license](LICENSE), copyright `genex.games` · [Third-party notices](THIRD-PARTY-NOTICES.md)
