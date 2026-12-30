# Changelog

## Unreleased

## [0.1.0] - 2026-12-30

First public release of WIRELUDE, a local-first modular music workstation for the browser.

Download **Wirelude.html** and open it in Chrome or Edge for the standalone editor. For MCP and the local studio, extract **WIRELUDE-v0.1.0.zip** and run `npm ci`, `npm run build` and `npm start` in the extracted folder.

### Added

- Edit a four-track arrangement or build a patch from 250 module types. Route notes, audio, control signals and delayed feedback.
- Share one revisioned local project across the studio, CLI and MCP clients including Codex and Claude Code. Compare proposals, keep selected changes and undo a batch.
- Record and layer loops, slice local samples, draw automation, switch scenes and edit note sequences. Export stereo WAV, stems and portable HTML.
- Run Python callbacks in the studio. Opt in to local OSC, MIDI clock, Link or VST3 bridges separately.
- Review the [module comparison](docs/parity.md) and [60 focused checks](docs/verification.md).

### Known limits

- This is a pre-1.0 release. Keep backups of projects and samples. The offline HTML player cannot run local model or native bridges.
- The comparison documents behavioral differences. Physical MIDI controllers, multichannel hardware and third-party VSTs have not been verified.

[0.1.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v0.1.0
