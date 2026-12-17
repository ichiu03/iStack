// The shell's section links: each scrolls to its section and moves focus to the section's heading,
// and the link of the section in view is marked as the current one. The page's URL never changes:
// the window shows only index.html (main.ts refuses navigation, and the e2e tests check the URL).

const nav = document.querySelector(".tabs") as HTMLElement;
const links = [...nav.querySelectorAll("a")];
const sectionOf = (link: HTMLAnchorElement) =>
  document.getElementById(link.hash.slice(1)) as HTMLElement;

function mark(current: HTMLAnchorElement): void {
  for (const link of links) {
    if (link === current) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}

/** The last section whose top has scrolled up to the links; the last one at the page's end. */
function inView(): HTMLAnchorElement {
  const page = document.documentElement;
  const atEnd = window.scrollY + window.innerHeight >= page.scrollHeight - 2;
  const line = nav.getBoundingClientRect().bottom + 24;
  const above = links.filter((link) => sectionOf(link).getBoundingClientRect().top <= line);
  return (atEnd ? links.at(-1) : above.at(-1)) ?? (links[0] as HTMLAnchorElement);
}

for (const link of links) {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    const section = sectionOf(link);
    section.scrollIntoView({ block: "start" }); // smooth unless Reduce Motion (style.css)
    section.querySelector("h2")?.focus({ preventScroll: true });
    mark(link);
  });
}

window.addEventListener("scroll", () => mark(inView()), { passive: true });
