import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { App } from "./App.tsx";

it("says that there is nothing yet", () => {
  expect(renderToStaticMarkup(<App />)).toContain("<h1>Nothing here yet</h1>");
});
