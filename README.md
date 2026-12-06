# Visual Bikeshed

<img src="https://github.com/user-attachments/assets/98224412-08da-4b9a-8c29-4d6f467e780f" width=150 height=150 align=left>

Visual Studio Code extension for [Bikeshed](https://github.com/speced/bikeshed) that strives to provide a better and integrated authoring experience for spec authors, including a side-by-side preview and language features like autocompletion.

This plugin is currently in Beta and under active development. There may be bugs. Please file an issue. Pull requests are always welcome!

## Features

- Bikeshed side-by-side preview within Visual Studio Code. Bring up Visual Studio Code [Command Palette](https://code.visualstudio.com/docs/getstarted/userinterface#_command-palette) (⇧⌘P on Macs) and select `Open Bikeshed Preview` while editing a Bikeshed file.
- Compilation on your machine with a [local Bikeshed install](https://speced.github.io/bikeshed/#installing), found without a setting, or else through the [W3C Spec Generator](https://www.w3.org/publications/spec-generator/).
- IntelliSense / autocompletion support for W3C webref definitions and definitions within the document.

## Requirements

- Local Bikeshed installation if you want faster and local compilation (preferred method): `pipx install bikeshed` (or `uv tool install bikeshed`), which needs Python 3.12 or later. See [Bikeshed installation steps](https://speced.github.io/bikeshed/#installing).
  - The extension finds Bikeshed on your `PATH`, or where pipx and uv install it (`~/.local/bin`), and then compiles each spec on your machine, with no network. A spec's includes and local images are found from its own folder.
  - A new install has to download Bikeshed's data once: the extension offers to, or run `Update Bikeshed's Data` from the Command Palette (or `bikeshed update` in a terminal). Run it again now and then, to refresh the data.
  - Without Bikeshed, the preview compiles through the W3C Spec Generator.

## Extension Settings

This extension contributes the following settings:

- `visualBikeshed.autoUpdate`: Automatically update the preview when the document changes.
- `visualBikeshed.compilerOption`: How the preview compiles a spec: `Auto` (the default) uses a local Bikeshed when it finds one, and the processor URL otherwise; `URL` always uses the processor URL; `Shell` always uses the local Bikeshed.
- `visualBikeshed.commandPath`: The Bikeshed command, for local compilation. Left as `bikeshed`, it's looked for on the `PATH`, then in `~/.local/bin`.
- `visualBikeshed.processorUrl`: URL of the Bikeshed processor (defaults to `https://www.w3.org/publications/spec-generator/`).

## Known Issues

- W3C WebRef index is a work in progress.

## Release Notes

Each version's changes are in [CHANGELOG.md](CHANGELOG.md), and on its [release](https://github.com/alexnj/visual-bikeshed/releases), with its `.vsix`.

Every merge to `main` is released as a new version. A pull request has to carry a version above the last one released: unless it sets its own, it gets the next patch, with its changelog, as a commit added when it's approved.

## For more information

- [Bikeshed Documentation](https://speced.github.io/bikeshed)
- [WebRef repository](https://github.com/w3c/webref)
