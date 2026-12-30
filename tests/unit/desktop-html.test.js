// @vitest-environment node
import { createRequire } from "node:module";
import { expect, it } from "vitest";

// The Tauri driver doesn't exercise WebdriverIO's BiDi getHTML() path.
const fromWebdriverIO = createRequire(import.meta.resolve("webdriverio"));
const { load } = fromWebdriverIO("cheerio");

it("supports WebdriverIO's shadow DOM selectors and HTML serialization", () => {
  const $ = load(
    '<main><x-host data-wdio-shadow-id="1"></x-host><aside>skip</aside></main>',
  );
  const host = $('[data-wdio-shadow-id="1"]');
  host.append(
    '<template shadowrootmode="open"><span>A &amp; B</span></template>',
  );
  host.removeAttr("data-wdio-shadow-id");
  $("aside").remove();

  expect($("body").html()).toBe(
    '<main><x-host><template shadowrootmode="open"><span>A &amp; B</span></template></x-host></main>',
  );
});
