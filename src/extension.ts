import { initialize, type ActivationContext } from "@ableton-extensions/sdk";

export function activate(context: ActivationContext): void {
  const api = initialize(context, "1.0.0");

  api.commands.registerCommand("teststuff.ping", () => {
    console.log("Test extension is running!");
  });

  void api.ui.registerContextMenuAction(
    "ClipSlot",
    "Test Extension Action",
    "teststuff.ping",
  );
}
