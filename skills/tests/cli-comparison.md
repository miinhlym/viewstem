# Button repair with the consumer skill

This paired run measures a single task. It does not estimate average speed or token savings. Both sessions explicitly selected the project skill. This is separate from testing implicit discovery or a no-skill baseline.

## Reproduction

Use two fresh copies of one external app with Core, DOM and UI installed from the same local 0.1.2 tarballs. Place the previous skill from 27dc3ad and the candidate in their respective `.agents/skills/viewstem/` directories. Start a fresh ephemeral Codex CLI session in each app with user configuration disabled, the default model and medium effort. Allow at most twelve shell commands. Do not install packages or run the app. Start each with this view.json.

```json
{"kind":"View","id":"demo","spec":{"render":{"id":"save","componentRef":"shadcn.Button","inputs":{"text":12}}}}
```

Ask both to read the installed Button click payload and text schema, list CEL size signatures, report the original Core diagnostic with default UI, change only the text to Save, and check again. Use the supplied tooling when available. Allow inline Node scripts. Count completed shell commands, including discovery and editing. Sum UTF-8 bytes of their captured output, excluding tool metadata and final answers.

## Observations

Codex CLI 0.180.0-alpha.5.1, Node 22.23.4, one session per arm. Both reported the project skill path. The SKILL.md SHA-256 hashes were `0174bb8d5801972cc9ead9efd83f89ac404534fd441baf00ae4d1c21a8688bda` and `2458dafa195afe06c66bcfb00e8a2c3ab6c84b06e0b98611ff580c0f0f6d5bb1` respectively. Neither needed a separate tool installation.

| Observation | Previous | Bundled command |
| --- | ---: | ---: |
| Shell commands | 10 | 8 |
| Captured output bytes | 9,068 | 4,023 |
| CEL size signatures | 6 | 6 |
| Validation attempts including final success | 3 | 2 |

Both identified `INVALID_DEFINITION` at `/spec/render/inputs/text`, returned matching Button metadata and produced identical repaired files. The previous session used inline Core code and checked a runtime snapshot. Its first attempt lacked the location. The candidate used the helper for all lookups and static checks. The previous session combined CEL and UI lookup, so their output sizes cannot be separated in that trace. A direct check of the selected data gave the same 372 bytes for click, 43 for the text port and 144 for the six signatures after removing envelope and default fields. Differences in the session totals include distinct verification depth and exploration.

## Additional installation checks

Separate from the two Codex sessions, the command ran against cached npm releases in external apps. On Node 22.23.4 and 24.1.0, Core/UI pairs 0.1.0/0.1.0, 0.1.1/0.1.1 and 0.1.2/0.1.1 returned their installed versions. Each provided the Button text contract and CEL size lookup, rejected the original numeric text at the expected location, accepted Save with `--ui`, and reported an unresolved component without it. This checks the selected static contracts only.
