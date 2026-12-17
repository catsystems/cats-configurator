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

  it("toggles Dark Mode without changing the sidebar or units", async () => {
    const wrapper = mount(
      {
        components: { NavigationPanel, VApp },
        template: "<v-app><NavigationPanel model-value /></v-app>",
      },
      { global: { plugins: [createPinia(), vuetify] } },
    );
    const toggle = wrapper.get('.theme-switch input[role="switch"]');
    expect(toggle.attributes("aria-label")).toBe("Dark Mode");
    const expectTheme = (workspace) => {
      expect(toggle.element.checked).toBe(workspace === "dark");
      expect(wrapper.get(".unit-switch input").element.checked).toBe(false);
      expect(wrapper.get(".v-application").classes()).toContain(
        `v-theme--${workspace}`,
      );
      expect(wrapper.get("#app-navigation").classes()).toContain(
        "v-theme--dark",
      );
    };
    expectTheme("light");

    await toggle.setValue(true);
    expectTheme("dark");
    expect(localStorage.getItem("cats-configurator-theme")).toBe("dark");

    await toggle.setValue(false);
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
