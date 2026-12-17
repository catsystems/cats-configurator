import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { VApp, VIcon } from "vuetify/components";
import { describe, expect, it, vi } from "vitest";
import NavigationPanel from "@/components/NavigationPanel.vue";
import vuetify from "@/plugins/vuetify.js";

describe("Configurator appearance", () => {
  it.each([
    ["light", "#f59b1a", "#9a4d00", "#b42318"],
    ["dark", "#ffa726", "#ffa726", "#ff766d"],
  ])(
    "uses the CATS website colors in %s mode",
    (mode, primary, accent, error) => {
      expect(vuetify.theme.themes.value[mode].colors).toMatchObject({
        primary,
        "on-primary": "#17120a",
        "accent-text": accent,
        error,
      });
    },
  );

  it("offers Light and Dark and keeps the sidebar dark in both", async () => {
    const wrapper = mount(
      {
        components: { NavigationPanel, VApp },
        template: "<v-app><NavigationPanel model-value /></v-app>",
      },
      { global: { plugins: [createPinia(), vuetify] } },
    );
    const select = wrapper.getComponent({ name: "VSelect" });
    const expectTheme = (workspace) => {
      expect(select.props("modelValue")).toBe(workspace);
      expect(wrapper.get(".v-application").classes()).toContain(
        `v-theme--${workspace}`,
      );
      expect(wrapper.get("#app-navigation").classes()).toContain(
        "v-theme--dark",
      );
    };
    expect(select.props("items")).toMatchObject([
      { title: "Light", value: "light" },
      { title: "Dark", value: "dark" },
    ]);
    expectTheme("light");

    await select.setValue("dark");
    expectTheme("dark");
    expect(localStorage.getItem("cats-configurator-theme")).toBe("dark");

    await select.setValue("light");
    expectTheme("light");
    expect(localStorage.getItem("cats-configurator-theme")).toBe("light");
    wrapper.unmount();
  });

  it.each(["mdi-weather-sunny", "mdi-weather-night", "$dropdown"])(
    "renders %s as an inline SVG",
    (icon) => {
      const wrapper = mount(VIcon, {
        props: { icon },
        global: { plugins: [vuetify] },
      });
      expect(wrapper.get("svg path").attributes("d")).toMatch(/^M/);
      wrapper.unmount();
    },
  );

  it.each([
    ["light", "light"],
    ["dark", "dark"],
    ["classic", "light"],
    ["dark-header", "light"],
    ["system", "light"],
    ["unknown", "light"],
  ])(
    "restores the saved %s preference as %s before mounting",
    async (preference, workspace) => {
      localStorage.setItem("cats-configurator-theme", preference);
      vi.resetModules();
      const { default: restored, themePreference } =
        await import("@/plugins/vuetify.js");
      expect(themePreference.value).toBe(workspace);
      expect(localStorage.getItem("cats-configurator-theme")).toBe(workspace);
      expect(restored.theme.isSystem.value).toBe(false);
      expect(restored.theme.name.value).toBe(workspace);
      restored.unmount();
      localStorage.removeItem("cats-configurator-theme");
    },
  );
});
