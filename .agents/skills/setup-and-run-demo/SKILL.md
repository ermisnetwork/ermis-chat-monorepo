---
name: setup-and-run-demo
description: Install workspace dependencies and launch the Ermis Chat local demo or Uhm Chat dev server inside ermis-chat-monorepo. Use when setting up or running the local web demo app.
---

# Setup and Run Demo (`ermis-chat-monorepo`)

`ermis-chat-monorepo` is a Yarn workspaces monorepo under the `chat` workspace root.

## Steps

1. Run commands from `ermis-chat-monorepo/` (workspace-relative; never hardcode user home paths):
   ```bash
   cd ermis-chat-monorepo
   ```

2. Install dependencies if `node_modules` is missing or lockfiles changed:
   ```bash
   yarn install
   ```

3. Build workspace SDK packages if running after local SDK/React changes:
   ```bash
   npm run build:sdk && npm run build:react
   ```

4. Start the requested app:
   - Chat Demo:
     ```bash
     yarn workspace chat-demo dev
     ```
   - Uhm Chat Web App:
     ```bash
     yarn workspace uhm-chat dev
     ```
   - Docs (Docusaurus):
     ```bash
     yarn docs
     ```

5. Verify the dev server prints a local URL without unresolved workspace dependency errors, and stop the background server cleanly when finished.
