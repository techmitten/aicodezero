# testing/

- `testing/agentEval.mjs` is not a test: it runs the Agent on scripted tasks against live Pollinations and spends Pollen (`POLLINATIONS_AGENT_KEY`; its header comment has the options). Use it to compare a change to the Agent's prompt, tools or model with a baseline (`--root` loads another checkout).
- `testing/*.mjs` and the six excluded UI tests (`testGuidedTour`, `testImportEnvironmentUI`, `testOutputTokenSettingsUI`, `testBuildStepSettingUI`, `testProviderModelsUI`, `testResponsiveLayout`) use Playwright Chromium and are run directly, e.g. `node testing/testReactPreview.mjs`. The UI tests need a running dev server; the header comment of each file gives its exact command and URL variable.
