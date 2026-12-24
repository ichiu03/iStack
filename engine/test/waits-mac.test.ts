// A ticket that says what it needs the Mac for names no ticket by that, so nothing holds it up.
import { expect, it } from "vitest";
import { macNeed } from "../src/conductor/route.ts";
import type { TicketStore } from "../src/conductor/store.ts";
import { ticketsNamed } from "../src/conductor/waits.ts";

const read = (text: string) =>
  ticketsNamed(`### Waits for\n${text}\n\n### Risk\nlow\n`, "owner/repo");

it.each([
  ["alone, as the ticket form says it", "needs the Mac: Xcode"],
  ["with a phone's version", "needs the Mac: a phone (iOS 26.1)"],
  ["in brackets", "Needs the Mac (Xcode, a simulator)."],
])("is read as only that: %s", (_name, text) => {
  expect(read(text)).toEqual({ numbers: [], unread: null });
});

it("covers its own words only: any others that may name a ticket are still asked about", () => {
  const unread = [
    "needs the Mac: Xcode",
    "needs the Mac: Xcode. Then the new sign-in page",
    "needs the Mac: Xcode\nthe new sign-in page",
    "needs the Mac: what issue 12 builds",
    "needs the Mac: what owner/other#12 builds",
  ].map((text) => read(text).unread !== null);
  expect(unread).toEqual([false, true, true, true, true]);
  expect(read("#12, needs the Mac: the app of #13; #14").numbers).toEqual([12, 13, 14]);
});

it("doesn't pass over what the Mac's need says the ticket waits for", () => {
  const unread = [
    "needs the Mac: Xcode, once the sign-in page is merged",
    "needs the Mac: a phone, after the new sign-in page",
    "needs a Mac (when the other ticket is done)",
    "needs my Mac: Xcode, a phone and its cable",
  ].map((text) => read(text).unread !== null);
  expect(unread).toEqual([true, true, true, false]);
});

it.each(["the", "a", "my", "your", "this"])("needs the Mac when it says: needs %s Mac", (whose) => {
  const text = `### Waits for\nneeds ${whose} Mac: Xcode\n`;
  const store = { body: () => ({ text }) } as unknown as TicketStore;
  expect(macNeed(store, { repo: "owner/repo", number: 1 })).toEqual({ why: "Xcode" });
  expect(read(`needs ${whose} Mac: Xcode`)).toEqual({ numbers: [], unread: null });
});
