// The pictures of a game (web/assets/<game>/<name>.svg) as textures.
import { Texture } from "../vendor/pixi.js";

/** Halves the saturation in place: card pictures stay quieter than the resource colours. */
function mute(context, width, height) {
  const image = context.getImageData(0, 0, width, height);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    const grey = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    for (let c = i; c < i + 3; c++) data[c] = (data[c] + grey) / 2;
  }
  context.putImageData(image, 0, 0);
}

/** The files only have a viewBox, so they get a pixel size before the browser rasterises them. */
async function rasterise(url, width, muted) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const source = await response.text();
  const box = /viewBox="\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)/.exec(source);
  const height = box ? Math.round((width * Number(box[2])) / Number(box[1])) : width;
  const sized = source.replace(/<svg\b[^>]*>/, (tag) =>
    tag.replace(/\s(width|height)="[^"]*"/g, "").replace("<svg", `<svg width="${width}" height="${height}"`),
  );
  const address = URL.createObjectURL(new Blob([sized], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, width, height);
    if (muted) mute(context, width, height);
    return Texture.from(canvas, true);
  } finally {
    URL.revokeObjectURL(address);
  }
}

/** Twice the largest size a card or a token is shown at on a desktop screen. */
const WIDTHS = { card: 320, token: 200 };

export function createPictures(game) {
  const loaded = new Map();
  const pending = new Map();

  const load = (name, kind) => {
    let job = pending.get(name);
    if (!job) {
      job = rasterise(`/assets/${game}/${name}.svg`, WIDTHS[kind], kind === "card").then(
        (texture) => loaded.set(name, texture),
        (error) => {
          console.error(error); // the plain shape is drawn instead
          pending.delete(name);
        },
      );
      pending.set(name, job);
    }
    return job;
  };

  return {
    /** Loads what `table` may show. */
    async prepare(table) {
      const jobs = Object.values(table.symbols).flatMap((s) => (s.art ? [load(s.art, "token")] : []));
      for (const card of table.cards.values()) if (card.art) jobs.push(load(card.art, "card"));
      const hidden = table.players.flatMap((p) => [...p.hands.flatMap((h) => h.cards), ...p.awards.flatMap((a) => a.cards)]);
      for (const card of hidden) if (card.art) jobs.push(load(card.art, "card"));
      for (const row of table.rows) if (row.deck?.art) jobs.push(load(row.deck.art, "card"));
      await Promise.all(jobs);
    },
    get: (name) => (name ? loaded.get(name) : undefined),
    destroy() {
      for (const texture of loaded.values()) texture.destroy(true);
      loaded.clear();
      pending.clear();
    },
  };
}
