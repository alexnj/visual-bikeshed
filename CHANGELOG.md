# Change Log

All notable changes to the "visual-bikeshed" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## 0.0.4

### New features
- **Releases**: Every merge now publishes a release of its own, with a new version, its changelog and the `.vsix`, instead of updating `v0.0.3`.
- **Previews**: Each pull request can be built as a preview `.vsix`, once a maintainer approves the run ([#11](https://github.com/alexnj/visual-bikeshed/pull/11)).

### Bug fixes
- **Preview**: The preview no longer takes VS Code's default webview styles, so a spec looks as it does in a browser ([#10](https://github.com/alexnj/visual-bikeshed/pull/10)).

### Other changes
- **Dependencies**: Dependabot keeps the npm packages and the GitHub Actions up to date, and the workflows run with the least access they need ([#12](https://github.com/alexnj/visual-bikeshed/pull/12)).

## 0.0.1 - 0.0.2

- Initial release
