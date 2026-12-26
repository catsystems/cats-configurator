import { useAppStore } from "@/store";

// Typst emits a complete web page. Only the article belongs in the app.
// Parse in a template so images, scripts and other resources remain inert.
const htmlTags = new Set(
  "div h1 h2 h3 h4 h5 p dl dt dd strong br a em figure img figcaption span table thead th tbody tr td ol li aside ul code pre".split(
    " ",
  ),
);
const mathTags = new Set(
  "math mo mfrac mi msup mn mrow mtable mtr mtd msub mspace mover msubsup mtext".split(
    " ",
  ),
);
const mathAttrs = new Set(
  "lspace rspace stretchy display width accent form".split(" "),
);
const classes = new Set(
  "manual-title glossary manual-figure manual-table responsive-split fsm-transitions notice note warning figure-stack manual-subfigure manual-screen-outline cases".split(
    " ",
  ),
);
const raw = "https://raw.githubusercontent.com/catsystems/cats-embedded/main/";

function invalid() {
  throw new Error("This edition of the manual is incomplete or incompatible.");
}

function configureLink(link, href, anchors) {
  if (href?.startsWith("#")) {
    anchors.push(href.slice(1));
    link.setAttribute("href", href);
  } else if (href?.startsWith("https://")) {
    // Never let the webview navigate. The host enforces the destination list.
    link.setAttribute("href", "#");
    link.dataset.externalUrl = href;
    link.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      try {
        await window.cats.app.openExternal(href);
      } catch (error) {
        useAppStore().showErrorSnackbar(error.message);
      }
    });
  } else invalid();
}

export function parseManual(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const article = template.content.querySelector("article.manual-article");
  if (!article || template.content.querySelector("script")) invalid();
  const images = new Map();
  const ids = new Set();
  const anchors = [];
  for (const node of [article, ...article.querySelectorAll("*")]) {
    const tag = node.localName;
    const math = node.namespaceURI === "http://www.w3.org/1998/Math/MathML";
    if (node !== article && !(math ? mathTags : htmlTags).has(tag)) invalid();
    if (!math && node.namespaceURI !== "http://www.w3.org/1999/xhtml")
      invalid();
    const src = node.getAttribute("src");
    const href = node.getAttribute("href");
    const allowed = [...node.classList].filter((name) => classes.has(name));
    for (const attr of [...node.attributes]) {
      if (attr.name === "id") {
        if (
          !/^(loc|sec|fig|tab)-[a-zA-Z0-9-]+$/.test(node.id) ||
          ids.has(node.id)
        )
          invalid();
        ids.add(node.id);
      } else if (
        !(math && mathAttrs.has(attr.name)) &&
        !(tag === "img" && attr.name === "alt") &&
        !(tag === "ol" && attr.name === "start")
      )
        node.removeAttributeNode(attr);
    }
    if (allowed.length) node.classList.add(...allowed);
    if (tag === "a") configureLink(node, href, anchors);
    if (tag === "img") {
      if (!src?.startsWith(raw + "docs/images/")) invalid();
      const path = decodeURIComponent(src.slice(raw.length));
      images.set(node, path);
    }
  }
  const edition = article
    .querySelector(".manual-title p")
    ?.textContent.replace(/^Last updated:\s*/i, "")
    .trim();
  if (
    !edition ||
    !article.querySelector(".manual-title h1") ||
    !article.querySelector("h2") ||
    !images.size ||
    images.size > 150 ||
    anchors.some((target) => !ids.has(target))
  )
    invalid();
  return { article, edition, images };
}
