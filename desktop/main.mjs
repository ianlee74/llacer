// Electron's entry point. The app itself is TypeScript, which Electron's Node 24 runs directly
// (like `llacer serve`), so this only hands over to it, and says so if that fails: without this,
// a missing file would leave an invisible process running.
import { app, dialog } from "electron";

try {
  await import("./src/main.ts");
} catch (err) {
  await app.whenReady();
  dialog.showErrorBox("llacer couldn't start", String(err?.stack ?? err));
  app.exit(1);
}
