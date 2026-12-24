import { $, connect } from "./cards.js";

connect({
  onState: ({ mode, model }) => {
    $("mode").textContent = mode === "live" ? "Live" : `Local test, no real calls · ${model}`;
  },
});
