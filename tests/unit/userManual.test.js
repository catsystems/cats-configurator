import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import UserManual from "@/components/UserManual.vue";
import { checkManualUpdate, loadManual } from "@/modules/userManual.js";
import vuetify from "@/plugins/vuetify.js";

vi.mock("@/modules/userManual.js", () => ({
  loadManual: vi.fn(),
  checkManualUpdate: vi.fn(),
}));

function edition() {
  const article = document.createElement("article");
  article.innerHTML = `
    <h2 id="loc-13">CATS Vega</h2>
    <h4 id="loc-21">Connection to Your Computer</h4>
    <p>Read about <a href="#sec-data">flight data</a>.</p>
    <h3 id="loc-27">Flight data</h3><span id="sec-data"></span>
    <p>Open a saved flight log.</p>
    <img alt="Log list" src="blob:log-list">
    <audio controls src="blob:sample"></audio>
  `;
  return {
    article,
    revision: "one",
    edition: "18 September 2026",
    release: vi.fn(),
  };
}

describe("offline manual reader", () => {
  let manual, reader;
  beforeEach(() => {
    manual = edition();
    loadManual.mockResolvedValue(manual);
    Element.prototype.scrollIntoView = vi.fn();
  });
  async function open(section = "") {
    reader = mount(UserManual, {
      props: { section },
      attachTo: document.body,
      global: {
        plugins: [vuetify],
        stubs: {
          VVirtualScroll: {
            props: ["items"],
            template: '<slot v-for="item in items" :key="item" :item="item" />',
          },
          VDialog: {
            props: ["modelValue"],
            template: '<div v-if="modelValue" role="dialog"><slot /></div>',
          },
          VMenu: {
            props: ["modelValue"],
            emits: ["update:modelValue"],
            template: `<slot name="activator" :props="{ onClick: () => $emit('update:modelValue', true) }" />
              <slot v-if="modelValue" />`,
          },
        },
      },
    });
    await flushPromises();
  }
  afterEach(() => {
    reader?.unmount();
    reader = null;
    delete Element.prototype.scrollIntoView;
    vi.clearAllMocks();
  });

  it("shows the manual as a page, focuses the deep link and keeps navigation local", async () => {
    await open("loc-21");
    expect(reader.find('[role="dialog"]').exists()).toBe(false);
    const heading = reader.get("#loc-21").element;
    expect(document.activeElement).toBe(heading);
    expect(heading.scrollIntoView).toHaveBeenCalled();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    reader.get('a[href="#sec-data"]').element.dispatchEvent(click);
    await flushPromises();
    expect(click.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(reader.get("#loc-27").element);
    await reader.get('[aria-label="Contents"]').trigger("click");
    const topics = reader.findAll(".manual-contents button");
    expect(topics.map((topic) => topic.text())).toEqual([
      "CATS Vega",
      "Connection to Your Computer",
      "Flight data",
    ]);
    await topics[0].trigger("click");
    expect(document.activeElement).toBe(reader.get("#loc-13").element);
    expect(
      reader.get(".manual-contents-toggle").attributes("aria-expanded"),
    ).toBe("true");
    await topics[2].trigger("click");
    expect(document.activeElement).toBe(reader.get("#loc-27").element);
    expect(reader.get(".manual-contents").isVisible()).toBe(true);
    expect(checkManualUpdate).not.toHaveBeenCalled();
  });

  it("jumps in document order and wraps in both directions without a sidebar", async () => {
    await open();
    const field = reader.get(".manual-search input");
    const previous = reader.get('[aria-label="Previous match"]');
    const next = reader.get('[aria-label="Next match"]');
    expect(previous.element.disabled).toBe(true);
    field.element.focus();
    await field.setValue("FLIGHT DATA");
    await flushPromises();
    expect(reader.get(".manual-count").text()).toBe("1 of 2");
    expect(reader.find("nav").exists()).toBe(false);
    expect(reader.get(".manual-preview .match-section").text()).toBe(
      "Connection to Your Computer",
    );
    expect(reader.get(".manual-preview .match-context").text()).toBe(
      "Read about flight data.",
    );
    expect(reader.get("a mark").text()).toBe("flight data");
    expect(document.activeElement).toBe(field.element);
    await next.trigger("click");
    expect(reader.get("#loc-27 mark").text()).toBe("Flight data");
    expect(reader.get(".manual-preview .match-section").text()).toBe(
      "Flight data",
    );
    expect(reader.get(".manual-count").text()).toBe("2 of 2");
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({
      block: "center",
      inline: "nearest",
    });
    await next.trigger("click");
    expect(reader.get(".manual-count").text()).toBe("1 of 2");
    await previous.trigger("click");
    expect(reader.get(".manual-count").text()).toBe("2 of 2");
    expect(field.element.value).toBe("FLIGHT DATA");
    await field.setValue("  SAVED   flight ");
    expect(reader.get(".manual-count").text()).toBe("1 of 1");
    expect(reader.get(".manual-match").text()).toBe("saved flight");
    expect(reader.get(".manual-preview mark").text()).toBe("saved flight");
    expect(reader.find('[aria-label="All matches"]').exists()).toBe(false);
    expect(next.element.disabled).toBe(true);
    await field.setValue("not-found");
    expect(reader.get(".manual-count").text()).toBe("No matches");
    expect(reader.find(".manual-preview").exists()).toBe(false);
    expect(reader.find("mark").exists()).toBe(false);
    expect(previous.element.disabled).toBe(true);
    await field.trigger("keydown", { key: "Escape" });
    expect(field.element.value).toBe("");
    expect(reader.get(".manual-count").text()).toBe("");
  });

  it("previews other matches and jumps directly to the selected passage", async () => {
    await open();
    const field = reader.get(".manual-search input");
    await field.setValue("flight");
    await reader.get('[aria-label="All matches"]').trigger("click");
    const options = reader.findAll(".match-option");
    expect(options).toHaveLength(3);
    expect(options[0].attributes("aria-current")).toBe("true");
    expect(options[2].text()).toContain("Open a saved flight log.");
    await options[2].trigger("click");
    expect(reader.find(".manual-results").exists()).toBe(false);
    expect(reader.get(".manual-count").text()).toBe("3 of 3");
    expect(reader.get(".manual-preview .match-context").text()).toBe(
      "Open a saved flight log.",
    );
    expect(reader.get(".manual-match").element.parentElement.textContent).toBe(
      "Open a saved flight log.",
    );
    expect(document.activeElement).toBe(field.element);
    await field.setValue("data");
    expect(reader.get(".manual-preview mark").text()).toBe("data");
    await field.trigger("keydown", { key: "Escape" });
    expect(reader.find(".manual-preview").exists()).toBe(false);
  });

  it("handles find shortcuts, composition and clearing the active result", async () => {
    await open();
    const field = reader.get(".manual-search input");
    const count = () => reader.get(".manual-count").text();
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "f",
        metaKey: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(field.element);
    await field.setValue("flight");
    await field.trigger("keydown", { key: "Enter", isComposing: true });
    expect(count()).toBe("1 of 3");
    await field.trigger("keydown", { key: "Enter" });
    expect(count()).toBe("2 of 3");
    await field.trigger("keydown", { key: "Enter", shiftKey: true });
    expect(count()).toBe("1 of 3");
    await field.trigger("keydown", { key: "ArrowUp" });
    expect(count()).toBe("3 of 3");
    await field.trigger("keydown", { key: "ArrowDown" });
    expect(count()).toBe("1 of 3");
    await field.trigger("keydown", { key: "Escape" });
    expect(reader.find("mark").exists()).toBe(false);
    expect(document.activeElement).toBe(field.element);
    await reader.get('[aria-label="Contents"]').trigger("click");
    await field.setValue("flight");
    expect(reader.find(".manual-contents").exists()).toBe(true);
    await field.trigger("keydown", { key: "Escape" });
    expect(field.element.value).toBe("");
    expect(reader.find(".manual-contents").exists()).toBe(true);
    await field.trigger("keydown", { key: "Escape" });
    expect(reader.find(".manual-contents").exists()).toBe(false);
  });

  it("enlarges local images and frees the active edition when closed", async () => {
    await open();
    expect(reader.get("audio").attributes("src")).toBe("blob:sample");
    await reader.get(".manual-image").trigger("click");
    expect(reader.get(".manual-zoom img").attributes("src")).toBe(
      "blob:log-list",
    );
    await reader.get('[aria-label="Close image"]').trigger("click");
    expect(reader.find(".manual-zoom").exists()).toBe(false);
    reader.unmount();
    reader = null;
    expect(manual.release).toHaveBeenCalledOnce();
  });

  it("leaves the open edition intact on update failure and after a successful download", async () => {
    checkManualUpdate
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({ updated: true, revision: "two" });
    await open();
    await reader.get('[aria-label="Manual updates"]').trigger("click");
    expect(reader.text()).toContain("Saved on this device");
    expect(reader.text()).not.toMatch(/images ·|audio clips/);
    const button = reader
      .findAll("button")
      .find((b) => b.text() === "Check for updates");
    await button.trigger("click");
    await flushPromises();
    expect(reader.text()).toContain("Your saved manual is still available.");
    await button.trigger("click");
    await flushPromises();
    expect(reader.text()).toContain("Reopen the manual");
    expect(reader.get("article").element).toBe(manual.article);
    expect(manual.release).not.toHaveBeenCalled();
  });

  it("discards a stale load that completes after a reopen", async () => {
    const pending = Promise.withResolvers();
    const stale = edition();
    loadManual.mockReturnValueOnce(pending.promise);
    await open();
    reader.unmount();
    await open();
    pending.resolve(stale);
    await flushPromises();
    expect(stale.release).toHaveBeenCalledOnce();
    expect(reader.get("article").element).toBe(manual.article);
  });
});
