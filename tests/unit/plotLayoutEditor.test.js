import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import PlotLayoutEditor from "@/components/PlotLayoutEditor.vue";
import vuetify from "@/plugins/vuetify.js";
import { createDefaultUserPlotDefinitions } from "@/modules/flightPlotModel.js";
import { loadPlotLayout, savePlotLayout } from "@/modules/plotLayout.js";

function mountEditor(modelValue) {
  const wrapper = mount(PlotLayoutEditor, {
    global: { plugins: [vuetify] },
    props: {
      modelValue,
      flightLog: { flightInfo: [{}] },
      "onUpdate:modelValue": (plots) => wrapper.setProps({ modelValue: plots }),
    },
    slots: { default: "Reset zoom" },
  });
  return wrapper;
}

function click(wrapper, label) {
  return wrapper
    .findAll("button")
    .find((btn) => btn.text() === label)
    .trigger("click");
}

describe("plot layout", () => {
  afterEach(() => window.localStorage.clear());

  it("edits titles and signal selections without modifying the original layout", async () => {
    const original = createDefaultUserPlotDefinitions();
    const wrapper = mountEditor(original);
    expect(wrapper.text()).toContain("Reset zoom");
    expect(wrapper.find("input").exists()).toBe(false);
    await click(wrapper, "Customize plots");

    const title = wrapper.get('input[maxlength="80"]');
    await title.setValue("Ascent");
    await title.trigger("change");
    const select = wrapper.getComponent({ name: "VSelect" });
    const option = (id) =>
      select.props("items").find((item) => item.value === id);
    expect(option("estimated-altitude").props.disabled).toBe(false);
    expect(option("filtered-altitude").props.disabled).toBe(false);
    expect(option("barometer-pressure").props.disabled).toBe(true);
    expect(option("barometer-pressure").props.subtitle).toBe("Not recorded");
    await select.setValue(["estimated-altitude"]);
    expect(option("barometer-pressure").props.disabled).toBe(false);
    expect(loadPlotLayout()[0]).toMatchObject({
      title: "Ascent",
      signalIds: ["estimated-altitude"],
    });
    expect(original).toEqual(createDefaultUserPlotDefinitions());
    wrapper.unmount();
  });

  it("keeps the title focused when Enter confirms text composition", async () => {
    const wrapper = mountEditor(createDefaultUserPlotDefinitions());
    await click(wrapper, "Customize plots");
    const title = wrapper.get('input[maxlength="80"]');
    const blur = vi.spyOn(title.element, "blur");
    await title.trigger("keydown", { key: "Enter", isComposing: true });
    await title.trigger("keydown", { key: "Enter", keyCode: 229 });
    expect(blur).not.toHaveBeenCalled();
    await title.trigger("keydown", { key: "Enter" });
    expect(blur).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("keeps an empty layout recoverable and can restore the defaults", async () => {
    const wrapper = mountEditor([]);
    await click(wrapper, "Add plot");
    expect(loadPlotLayout()).toHaveLength(1);
    await wrapper.get('[aria-label="Remove plot 1"]').trigger("click");
    expect(loadPlotLayout()).toEqual([]);
    expect(wrapper.text()).toContain("No plots selected");
    await click(wrapper, "Reset plots");
    expect(loadPlotLayout()).toEqual(createDefaultUserPlotDefinitions());
    wrapper.unmount();
  });

  it("falls back to fresh defaults for unknown signals, extra scales or duplicate plots", () => {
    const defaults = createDefaultUserPlotDefinitions();
    const plot = defaults[0];
    for (const invalid of [
      [{ ...plot, signalIds: ["unknown"] }],
      [{ ...plot, signalIds: ["estimated-altitude", "estimated-altitude"] }],
      [{ ...plot, signalIds: [...plot.signalIds, "battery-voltage"] }],
      [plot, plot],
    ]) {
      savePlotLayout(invalid);
      expect(loadPlotLayout()).toEqual(defaults);
    }
  });

  it("keeps edits active if saving is unavailable", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    const wrapper = mountEditor([]);
    await click(wrapper, "Add plot");
    expect(wrapper.props("modelValue")).toHaveLength(1);
    expect(wrapper.get('[role="status"]').text()).toContain(
      "couldn't be saved",
    );
    wrapper.unmount();
  });
});
