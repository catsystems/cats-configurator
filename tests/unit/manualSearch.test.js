import { describe, expect, it, vi } from "vitest";
import { createManualSearch } from "@/modules/manualSearch.js";

function reader(html) {
  const article = document.createElement("article");
  article.innerHTML = html;
  return { article, ...createManualSearch(article) };
}

describe("manual search", () => {
  it("previews repeated matches in their own section without moving the highlight", () => {
    const { article, find, preview, show } = reader(
      "<h1>Field manual</h1><p>Flight log</p><h2>Reading<br>logs</h2>" +
        "<p>Open\n the <strong>FLI<em>GHT</em></strong>&nbsp; LOG, then the flight log.</p>" +
        "<h5>Export a flight log</h5><p>Flight log format</p>",
    );
    expect(preview(0)).toBeNull();
    expect(find("flight log")).toBe(5);
    const active = show(1);
    const highlighted = article.innerHTML;
    expect(preview(0).section).toBe("Field manual");
    expect(preview(1)).toEqual({
      section: "Reading logs",
      before: "Open the ",
      match: "FLIGHT LOG",
      after: ", then the flight log.",
    });
    expect(preview(2)).toEqual({
      section: "Reading logs",
      before: "Open the FLIGHT LOG, then the ",
      match: "flight log",
      after: ".",
    });
    expect(preview(3).section).toBe("Export a flight log");
    expect(preview(4).section).toBe("Export a flight log");
    expect(preview(5)).toBeNull();
    expect(article.querySelector("mark")).toBe(active);
    expect(article.innerHTML).toBe(highlighted);
    find("");
    expect(preview(1)).toBeNull();
  });

  it("adds ellipses only on clipped sides and keeps mathematical symbols whole", () => {
    const left = "𝑅" + "a".repeat(39);
    const right = "b".repeat(59) + "𝑅";
    const { find, preview } = reader(
      `<p>${left}Target${right}</p><p>x${left}Target${right}x</p>`,
    );
    expect(find("target")).toBe(2);
    expect(preview(0)).toEqual({
      section: "",
      before: left,
      match: "Target",
      after: right,
    });
    expect(preview(1)).toEqual({
      section: "",
      before: "…" + left,
      match: "Target",
      after: right + "…",
    });
  });

  it("trims partial words from the edges of previews", () => {
    const { find, preview } = reader(
      "<p>Previous " +
        "word ".repeat(7) +
        "target" +
        " word".repeat(11) +
        " following</p>",
    );
    expect(find("target")).toBe(1);
    expect(preview(0).before).toBe("…" + "word ".repeat(7));
    expect(preview(0).after).toBe(" word".repeat(11) + "…");
  });

  it("visits each occurrence in reading order, including repeats inside a nested paragraph", () => {
    const { article, find, show } = reader(
      "<h2>Data</h2><ul><li><p>DATA, data, Data</p></li></ul><aside>data</aside>",
    );
    const original = article.innerHTML;
    const paragraph = article.querySelector("p");
    const text = paragraph.firstChild;
    expect(find("data")).toBe(5);
    expect(show(0).parentElement).toBe(article.firstChild);
    expect(show(2).previousSibling.data).toBe("DATA, ");
    expect(show(3).previousSibling.data).toBe("DATA, data, ");
    expect(show(4).parentElement).toBe(article.lastChild);
    expect(show(1).textContent).toBe("DATA");
    expect(article.querySelectorAll("mark.manual-match")).toHaveLength(1);
    expect(find("")).toBe(0);
    expect(show(0)).toBeNull();
    expect(article.innerHTML).toBe(original);
    expect(paragraph.childNodes).toHaveLength(1);
    expect(paragraph.firstChild).toBe(text);
  });

  it("matches across inline elements and line breaks while preserving links and whitespace", () => {
    const { article, find, show } = reader(
      '<p>Read the <strong>fl<span>ight</span></strong>\n  <a href="#logs"><em>log</em></a><br>list&nbsp;now.</p>',
    );
    const original = article.innerHTML;
    const anchor = article.querySelector("a");
    const click = vi.fn((event) => event.preventDefault());
    anchor.addEventListener("click", click);
    expect(find("  FLIGHT    log list now ")).toBe(1);
    const first = show(0);
    const marks = [...article.querySelectorAll("mark.manual-match")];
    expect(first).toBe(marks[0]);
    expect(marks.map((mark) => mark.textContent)).toEqual([
      "fl",
      "ight",
      "\n  ",
      "log",
      "list\u00a0now",
    ]);
    article.querySelector("a em mark").click();
    expect(click).toHaveBeenCalledOnce();
    expect(find("missing")).toBe(0);
    expect(article.innerHTML).toBe(original);
    expect(article.querySelector("a")).toBe(anchor);
    anchor.click();
    expect(click).toHaveBeenCalledTimes(2);
  });

  it("treats punctuation and markup as literal text and keeps blocks separate", () => {
    const { article, find, show } = reader(
      "<p>ABC</p><p>DEF</p><table><tbody><tr><td>ABC</td><td>DEF</td></tr></tbody></table><pre>.*+?^$()[]{}|\\ &lt;img&gt;</pre>",
    );
    expect(find("abcdef")).toBe(0);
    expect(find("abc def")).toBe(0);
    const literal = ".*+?^$()[]{}|\\ <img>";
    expect(find(literal)).toBe(1);
    expect(show(0).textContent).toBe(literal);
    expect(article.querySelector("img")).toBeNull();
    expect(find("   ")).toBe(0);
    expect(article.querySelector("mark")).toBeNull();
  });

  it("keeps MathML intact and restores the same formula on the next jump", () => {
    const { article, find, show } = reader(
      "<p>A <math><mo>→</mo></math> B</p><p>A → B</p>",
    );
    const math = article.querySelector("math");
    const original = math.outerHTML;
    expect(find("a → b")).toBe(2);
    expect(show(0).textContent).toBe("A ");
    expect(article.querySelector("mark.manual-match > math")).toBe(math);
    expect(math.outerHTML).toBe(original);
    expect(show(1).textContent).toBe("A → B");
    expect(article.querySelector("p > math")).toBe(math);
    expect(show(2)).toBeNull();
    expect(article.querySelector("mark")).toBeNull();
  });
});
