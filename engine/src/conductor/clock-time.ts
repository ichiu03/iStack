/** A time on this Mac's clock: "2:05 PM". */
export const clockTime = (at: string) =>
  new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
