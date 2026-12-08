// Independent browser-side reader for the v1 export and v2 immutable-part manifest.
export function readAtlasCheckpoint() {
  const key = Object.keys(localStorage).find((k) => k.startsWith("warpfield.atlas.experience.v1."));
  if (!key) return null;
  const root = JSON.parse(localStorage.getItem(key));
  if (root.schema !== "warpfield.atlas.checkpoint/v2") return root;
  const read = (id) => {
    const raw = localStorage.getItem("warpfield.atlas.parts.v2." + key + "." + id);
    if (raw === null) throw Error("Missing browser checkpoint part");
    return JSON.parse(raw);
  };
  return {
    ...root.flight,
    receipts: root.receipts.map(read),
    ...(root.resident
      ? { residentTimeline: { ...root.resident, events: root.events.map(read) } }
      : {}),
  };
}
export function readAtlasManifest() {
  const key = Object.keys(localStorage).find((k) => k.startsWith("warpfield.atlas.experience.v1."));
  return key ? { key, root: JSON.parse(localStorage.getItem(key)) } : null;
}
