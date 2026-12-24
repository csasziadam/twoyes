import { $, connect, showVoice, voiceButtons } from "./cards.js";

const rows = new Map();

/** One row for each language: the voice that its calls start with. */
function updateVoices(voices) {
  for (const { id, name, voice } of voices) {
    let row = rows.get(id);
    if (!row) {
      row = $("call").content.querySelector(".voice").cloneNode(true);
      row.querySelector("legend").textContent = name;
      voiceButtons(row, `/voices/${id}`);
      rows.set(id, row);
      $("voices").append(row);
    }
    showVoice(row, voice);
  }
}

connect({
  onState: ({ mode, model, voices }) => {
    $("mode").textContent = mode === "live" ? "Live" : `Local test, no real calls · ${model}`;
    updateVoices(voices);
  },
});
