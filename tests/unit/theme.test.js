import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { nextTick } from "vue";
import { VApp, VIcon } from "vuetify/components";
import { describe, expect, it, vi } from "vitest";
import NavigationPanel from "@/components/NavigationPanel.vue";
import vuetify from "@/plugins/vuetify.js";

const darkMode = vi.hoisted(() => {
  const media = new EventTarget();
  media.matches = true;
  const matchMedia = window.matchMedia;
  window.matchMedia = (query) =>
    query === "(prefers-color-scheme: dark)" ? media : matchMedia(query);
  return media;
});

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

  it("follows the system or applies the selected workspace and sidebar themes", async () => {
    const wrapper = mount(
      {
        components: { NavigationPanel, VApp },
        template: "<v-app><NavigationPanel model-value /></v-app>",
      },
      { global: { plugins: [createPinia(), vuetify] } },
    );
    const select = wrapper.getComponent({ name: "VSelect" });
    const expectTheme = (workspace, sidebar = workspace) => {
      expect(wrapper.get(".v-application").classes()).toContain(
        `v-theme--${workspace}`,
      );
      expect(wrapper.get("#app-navigation").classes()).toContain(
        `v-theme--${sidebar}`,
      );
    };
    expect(select.props("items").map((item) => item.value)).toEqual([
      "system",
      "light",
      "dark",
      "classic",
    ]);
    expect(select.props("modelValue")).toBe("system");
    expectTheme("dark");

    darkMode.matches = false;
    darkMode.dispatchEvent(new Event("change"));
    await nextTick();
    expectTheme("light");

    await select.setValue("light");
    darkMode.matches = true;
    darkMode.dispatchEvent(new Event("change"));
    await nextTick();
    expectTheme("light");
    expect(localStorage.getItem("cats-configurator-theme")).toBe("light");

    await select.setValue("classic");
    expectTheme("light", "dark");
    expect(select.props("modelValue")).toBe("classic");
    expect(localStorage.getItem("cats-configurator-theme")).toBe("classic");

    await select.setValue("dark");
    expectTheme("dark");
    expect(localStorage.getItem("cats-configurator-theme")).toBe("dark");

    await select.setValue("system");
    expectTheme("dark");
    expect(vuetify.theme.isSystem.value).toBe(true);
    expect(localStorage.getItem("cats-configurator-theme")).toBe("system");
    wrapper.unmount();
  });

  it.each(["mdi-monitor", "mdi-dock-left", "$dropdown"])(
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
  ])(
    "loads the saved %s preference before mounting",
    async (preference, workspace) => {
      localStorage.setItem("cats-configurator-theme", preference);
      vi.resetModules();
      const { default: restored, themePreference } =
        await import("@/plugins/vuetify.js");
      expect(themePreference.value).toBe(preference);
      expect(restored.theme.isSystem.value).toBe(false);
      expect(restored.theme.name.value).toBe(workspace);
      restored.unmount();
      localStorage.removeItem("cats-configurator-theme");
    },
  );
});
