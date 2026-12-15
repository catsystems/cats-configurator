import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import ManualContents from "@/components/ManualContents.vue";

describe("manual contents divider", () => {
  let wrapper;
  const open = (stacked = false) => {
    wrapper = mount(ManualContents, {
      attachTo: document.body,
      props: { chapters: [], stacked },
    });
    return wrapper.get('[role="separator"]');
  };

  afterEach(() => {
    wrapper.unmount();
    localStorage.removeItem("manual-contents-width");
    localStorage.removeItem("manual-contents-height");
  });

  it("resizes the contents with the pointer, bounds the width and remembers it after reopening", async () => {
    const divider = open();
    const el = divider.element;
    el.parentElement.getBoundingClientRect = () => ({
      width: 1000,
      height: 500,
    });
    el.setPointerCapture = vi.fn();
    const pointer = async (type, clientX, pointerId = 1) => {
      el.dispatchEvent(
        new PointerEvent(type, {
          pointerId,
          clientX,
          isPrimary: true,
          button: 0,
        }),
      );
      await nextTick();
    };
    await pointer("pointerdown", 320);
    expect(el.setPointerCapture).toHaveBeenCalledWith(1);
    await pointer("pointermove", 400, 2);
    expect(divider.attributes("aria-valuenow")).toBe("32");
    await pointer("pointermove", 900);
    expect(divider.attributes("aria-valuenow")).toBe("55");
    await pointer("pointermove", 385);
    await pointer("lostpointercapture", 385);
    await pointer("pointermove", 200);
    expect(wrapper.get("nav").element.style.flexBasis).toBe("39%");
    wrapper.unmount();
    expect(open().attributes("aria-valuenow")).toBe("39");
  });

  it("supports arrow keys, Home, End and double click, with separate heights on narrow screens", async () => {
    const divider = open();
    const key = (key) => divider.trigger("keydown", { key });
    const size = () => divider.attributes("aria-valuenow");
    expect(divider.attributes("aria-orientation")).toBe("vertical");
    await key("ArrowRight");
    expect(size()).toBe("34");
    await wrapper.setProps({ stacked: true });
    expect(divider.attributes("aria-orientation")).toBe("horizontal");
    expect(size()).toBe("32");
    await key("ArrowUp");
    expect(size()).toBe("30");
    await key("Home");
    expect(size()).toBe(divider.attributes("aria-valuemin"));
    await key("End");
    expect(size()).toBe(divider.attributes("aria-valuemax"));
    await wrapper.setProps({ stacked: false });
    expect(size()).toBe("34");
    await divider.trigger("dblclick");
    expect(size()).toBe("32");
  });

  it("can still resize with storage unavailable", async () => {
    const unavailable = () => {
      throw new Error("storage unavailable");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(unavailable);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(unavailable);
    const divider = open();
    await divider.trigger("keydown", { key: "ArrowLeft" });
    expect(divider.attributes("aria-valuenow")).toBe("30");
  });
});
