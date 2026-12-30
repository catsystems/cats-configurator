import { flushPromises, mount } from "@vue/test-utils";
import { mdiOpenInNew } from "@mdi/js";
import { createPinia, setActivePinia } from "pinia";
import { isProxy, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VApp } from "vuetify/components";
import App from "@/App.vue";
import router from "@/router/index.js";
import Config from "@/views/Config.vue";
import Home from "@/views/Home.vue";
import AppBar from "@/components/AppBar.vue";
import CommunityLinks from "@/components/CommunityLinks.vue";
import LinkPreview from "@/components/LinkPreview.vue";
import EditEventActionDialog from "@/components/EditEventActionDialog.vue";
import AppFooter from "@/components/Footer.vue";
import FlightLogWorkspace from "@/components/FlightLogWorkspace.vue";
import NavigationPanel from "@/components/NavigationPanel.vue";
import Profiles from "@/views/Profiles.vue";
import Preflight from "@/views/Preflight.vue";
import Logs from "@/views/Logs.vue";
import Timers from "@/views/Timers.vue";
import Cli from "@/views/Cli.vue";
import Snackbar from "@/components/Snackbar.vue";
import UnitSwitch from "@/components/UnitSwitch.vue";
import vuetify from "@/plugins/vuetify.js";
import { useAppStore } from "@/store/index.js";

const onDragDropEvent = vi.hoisted(() => vi.fn(async () => () => {}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onDragDropEvent }),
}));

describe("renderer state components", () => {
  let pinia;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    globalThis.__APP_VERSION__ = "2.0.0";
    window.cats = {};
  });

  it("keeps Tab and Shift+Tab in the form when the desktop sidebar is visible", () => {
    const wrapper = mount(
      {
        components: { NavigationPanel, VApp },
        template:
          '<v-app><NavigationPanel model-value /><input id="field" /></v-app>',
      },
      { attachTo: document.body, global: { plugins: [pinia, vuetify] } },
    );
    const field = wrapper.get("#field").element;
    for (const shiftKey of [false, true]) {
      field.focus();
      const tab = new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      field.dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(false);
    }
    wrapper.unmount();
  });

  it("keeps Flight Logs in navigation and puts CATS Flights under Community & Support", async () => {
    await router.push("/");
    window.cats = {
      app: { openExternal: vi.fn().mockResolvedValue(undefined) },
    };
    const wrapper = mount(NavigationPanel, {
      props: { items: [{ title: "Flight Logs", link: "/flight-logs" }] },
      global: {
        plugins: [pinia, vuetify, router],
        stubs: {
          VNavigationDrawer: { template: "<aside><slot /></aside>" },
          UnitSwitch: true,
        },
      },
    });
    expect(wrapper.get('a[href="#/flight-logs"]').text()).toBe("Flight Logs");
    const flights = 'a[href="https://catsystems.io/flights"]';
    expect(wrapper.find(flights).exists()).toBe(false);
    await wrapper.get(".community-toggle").trigger("click");
    const link = wrapper.get(`#community-links ${flights}`);
    expect(link.text()).toBe("CATS Flights");
    await link.trigger("click");
    expect(window.cats.app.openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://catsystems.io/flights",
    );

    expect(router.currentRoute.value.path).toBe("/");
    wrapper.unmount();
  });

  it("links a detected Ground Station directly to firmware from Home", async () => {
    await router.push("/");
    const wrapper = mount(Home, {
      global: {
        plugins: [pinia, vuetify, router],
        stubs: { FlightLogWorkspace: true },
      },
    });
    const store = useAppStore();
    store.setSerialPorts([{ vendorId: "239A", productId: "80AB" }]);
    await nextTick();
    expect(wrapper.text()).toContain("Ground Station detected via USB");
    expect(wrapper.get(".home-card a").attributes("href")).toBe("#/firmware");
    store.setSerialPorts([]);
    await nextTick();
    expect(wrapper.text()).not.toContain("Ground Station detected");
    wrapper.unmount();
  });

  it("opens the manual and connection guide locally from Home", async () => {
    await router.push("/");
    const wrapper = mount(Home, {
      global: {
        plugins: [pinia, vuetify, router],
        stubs: { FlightLogWorkspace: true },
      },
    });
    const guide = wrapper.get(".home-card a");
    expect(guide.attributes("href")).toBe("#/manual?section=loc-21");
    await guide.trigger("click");
    await vi.waitFor(() =>
      expect(router.currentRoute.value.path).toBe("/manual"),
    );
    expect(router.currentRoute.value.query.section).toBe("loc-21");
    const manual = wrapper.get(".home-manual");
    expect(manual.attributes("href")).toBe("#/manual");
    expect(manual.text()).toBe("User Manual");
    await manual.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe("/manual");
    expect(
      wrapper.findAll(".community-links a").map((link) => link.text()),
    ).toEqual([
      "CATS Flights",
      "Join Discord",
      "View on GitHub",
      "Report an Issue",
      "Contact Us",
      "info@catsystems.io",
    ]);
    wrapper.unmount();
  });

  it("guards the sidebar manual like other routes while keeping support available", async () => {
    await router.push("/");
    const store = useAppStore();
    store.changedTab = "config";
    const wrapper = mount(NavigationPanel, {
      global: {
        plugins: [pinia, vuetify, router],
        stubs: {
          VNavigationDrawer: { template: "<aside><slot /></aside>" },
          UnitSwitch: true,
        },
      },
    });
    const manual = wrapper.get("a.open-manual");
    expect(manual.attributes("href")).toBe("#/manual");
    expect(manual.attributes("tabindex")).toBe("-1");
    await manual.trigger("click");
    await manual.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("enter-page")).toBeUndefined();
    expect(store.changedTab).toBe("config");
    store.changedTab = null;
    store.setFirmwareSnapshot({ busy: true });
    await nextTick();
    expect(manual.attributes("aria-disabled")).toBe("true");
    const toggle = wrapper.get(".community-toggle");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find(".community-links").exists()).toBe(false);
    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(wrapper.findAll(".community-links a")).toHaveLength(6);
    expect(wrapper.get('a[href="https://catsystems.io/contact"]').text()).toBe(
      "Contact Us",
    );
    await toggle.trigger("click");
    expect(wrapper.find(".community-links").exists()).toBe(false);

    store.setFirmwareSnapshot({ busy: false });
    await nextTick();
    expect(manual.attributes("tabindex")).toBe("0");
    await manual.trigger("keydown", { key: "Enter" });
    await manual.trigger("click");
    expect(wrapper.emitted("enter-page")).toEqual([["/manual"], ["/manual"]]);
    await router.push("/manual?section=loc-21");
    expect(manual.attributes("aria-current")).toBe("page");
    wrapper.unmount();
  });

  async function mountAppOnManual() {
    const listen = () => () => {};
    const onActive = vi.fn(listen);
    const onDisconnected = vi.fn(listen);
    window.cats = {
      app: { onAlert: listen, usbAccessStatus: async () => null },
      board: {
        onActive,
        onStaticData: listen,
        onConfig: listen,
        onConfigSaved: listen,
      },
      firmware: { onState: listen, current: async () => null },
      serial: { onDisconnected, onError: listen, list: async () => [] },
      flightLog: { clearOnboard: vi.fn() },
    };
    await router.push("/manual?section=loc-21");
    const push = vi.spyOn(router, "push");
    const wrapper = mount(App, {
      attachTo: document.body,
      global: {
        plugins: [pinia, vuetify, router],
        stubs: {
          AppFooter: true,
          Snackbar: true,
          UserManual: {
            props: ["section"],
            template:
              '<div class="user-manual"><input :value="section" /></div>',
          },
        },
      },
    });
    const [connected] = onActive.mock.calls[0];
    const [disconnected] = onDisconnected.mock.calls[0];
    return { wrapper, push, connected, disconnected };
  }

  it("keeps the reader open when a board connects and disconnects", async () => {
    const { wrapper, push, connected, disconnected } = await mountAppOnManual();
    connected(true);
    expect(useAppStore().active).toBe(true);
    connected(false);
    disconnected();
    await flushPromises();
    expect(useAppStore().active).toBe(false);
    expect(push).not.toHaveBeenCalled();
    expect(router.currentRoute.value.fullPath).toBe("/manual?section=loc-21");
    wrapper.unmount();
  });

  it("hands focus to a delayed control only once even if WebKit skips blur", async () => {
    const { wrapper } = await mountAppOnManual();
    const page = wrapper.get("main").element;
    const field = wrapper.get(".user-manual input").element;
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      field.disabled = true;
      field.getClientRects = () => [new DOMRect(0, 0, 100, 20)];
      page.addEventListener(
        "blur",
        (event) => event.stopImmediatePropagation(),
        {
          once: true,
        },
      );
      await wrapper.vm.enterPage("/manual");
      expect(document.activeElement).toBe(page);
      field.disabled = false;
      await flushPromises();
      expect(document.activeElement).toBe(field);

      const heading = document.createElement("h2");
      page.append(heading);
      heading.tabIndex = -1;
      heading.focus();
      await flushPromises();
      expect(document.activeElement).toBe(heading);
    } finally {
      scroll.mockRestore();
      wrapper.unmount();
    }
  });

  it("lets the reader consume Escape before returning focus to the active manual link", async () => {
    const { wrapper } = await mountAppOnManual();
    const field = wrapper.get(".user-manual input");
    expect(field.element.value).toBe("loc-21");
    field.element.focus();
    field.element.addEventListener(
      "keydown",
      (event) => event.preventDefault(),
      {
        once: true,
      },
    );
    await field.trigger("keydown", { key: "Escape" });
    await new Promise(requestAnimationFrame);
    expect(document.activeElement).toBe(field.element);
    await field.trigger("keydown", { key: "Escape" });
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(wrapper.get(".open-manual").element),
    );
    wrapper.unmount();
  });

  it("previews support destinations on hover and keyboard focus without opening them", async () => {
    const openExternal = vi.fn();
    window.cats.app = { openExternal };
    const wrapper = mount(
      {
        components: { CommunityLinks, LinkPreview },
        template:
          '<CommunityLinks /><a href="#/manual">Manual</a><LinkPreview />',
      },
      { attachTo: document.body, global: { plugins: [pinia, vuetify] } },
    );
    const preview = () => wrapper.find(".link-preview");
    try {
      expect(preview().exists()).toBe(false);
      for (const link of wrapper.findAll(".community-links a")) {
        await link.trigger("pointerenter");
        expect(preview().text()).toBe(link.attributes("href"));
        await link.get("svg").trigger("pointerleave");
        expect(preview().text()).toBe(link.attributes("href"));
        await link.trigger("pointerleave");
        expect(preview().exists()).toBe(false);
      }
      const mail = wrapper.get(".support-email a");
      mail.element.focus();
      await nextTick();
      expect(preview().text()).toBe("mailto:info@catsystems.io");
      wrapper.get(".support-email button").element.focus();
      await nextTick();
      expect(preview().exists()).toBe(false);
      await wrapper.get('a[href="#/manual"]').trigger("pointerenter");
      expect(preview().exists()).toBe(false);
      expect(openExternal).not.toHaveBeenCalled();
    } finally {
      wrapper.unmount();
    }
  });

  it("clears the preview when navigation removes a hovered link without pointerleave", async () => {
    const wrapper = mount(
      {
        components: { LinkPreview },
        props: { home: Boolean },
        template:
          '<main v-if="home"><a href="https://github.com/catsystems">GitHub</a></main><LinkPreview />',
      },
      { attachTo: document.body, props: { home: true } },
    );
    try {
      await wrapper.get("a").trigger("pointerenter");
      expect(wrapper.get(".link-preview").text()).toBe(
        "https://github.com/catsystems",
      );
      await wrapper.setProps({ home: false });
      await nextTick();
      expect(wrapper.find(".link-preview").exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it("opens community links through the host and reports browser errors", async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    window.cats.app = { openExternal };
    const wrapper = mount(CommunityLinks, {
      global: { plugins: [pinia, vuetify] },
    });
    for (const link of wrapper.findAll('a[target="_blank"]')) {
      expect(link.attributes("aria-label")).toBe(
        `${link.text()} (opens in browser)`,
      );
      const icons = link.findAll("svg path");
      expect(icons).toHaveLength(2);
      expect(icons[0].attributes("d")).toMatch(/^M/);
      expect(icons[1].attributes("d")).toBe(mdiOpenInNew);
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      link.element.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      expect(openExternal).toHaveBeenLastCalledWith(link.attributes("href"));
    }
    expect(openExternal.mock.calls.flat()).toEqual([
      "https://catsystems.io/flights",
      "https://discord.gg/r7ErmSNvsy",
      "https://github.com/catsystems",
      "https://github.com/catsystems/cats-configurator/issues",
      "https://catsystems.io/contact",
    ]);
    openExternal.mockRejectedValueOnce(new Error("Browser unavailable"));
    await wrapper.get("a").trigger("click");
    await flushPromises();
    expect(useAppStore().snackbar.message).toBe("Browser unavailable");
    wrapper.unmount();
  });

  it("opens the support address in the mail app and keeps copying separate", async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    window.cats.app = { openExternal };
    const wrapper = mount(CommunityLinks, {
      global: { plugins: [pinia, vuetify] },
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      const link = wrapper.get(".support-email a");
      expect(link.text()).toBe("info@catsystems.io");
      expect(link.attributes("href")).toBe("mailto:info@catsystems.io");
      expect(link.attributes("aria-label")).toBe(
        "info@catsystems.io (opens in mail app)",
      );
      await wrapper.get(".support-email button").trigger("click");
      expect(openExternal).not.toHaveBeenCalled();
      expect(writeText).toHaveBeenCalledWith("info@catsystems.io");
      expect(useAppStore().snackbar.color).toBe("success");
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      link.element.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      expect(openExternal).toHaveBeenCalledExactlyOnceWith(
        "mailto:info@catsystems.io",
      );
      expect(writeText).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      wrapper.unmount();
    }
  });

  it("toggles the shared unit system through UnitSwitch", async () => {
    const wrapper = mount(UnitSwitch, {
      global: { plugins: [pinia, vuetify] },
    });
    const store = useAppStore();

    const toggle = wrapper.get('input[role="switch"]');
    expect(toggle.attributes("aria-label")).toBe("Use Imperial Units");
    await toggle.setValue(true);
    expect(store.useImperialUnits).toBe(true);
    expect(toggle.element.checked).toBe(true);
    wrapper.unmount();
  });

  it("renders and dismisses store-backed snackbar messages", async () => {
    const store = useAppStore();
    const wrapper = mount(Snackbar, {
      global: { plugins: [pinia, vuetify] },
    });

    store.showErrorSnackbar("Connection failed");
    await nextTick();
    expect(document.body.textContent).toContain("Connection failed");

    wrapper.vm.handleSnackbarInput(false);
    expect(store.snackbar.isVisible).toBe(false);
    wrapper.unmount();
  });

  it("shows the app and connected firmware versions in the footer", async () => {
    window.cats.app = {
      checkUpdate: vi.fn().mockResolvedValue(null),
      onUpdateProgress: () => () => {},
    };
    const wrapper = mount(AppFooter, {
      global: {
        plugins: [pinia, vuetify],
        stubs: {
          VFooter: { template: "<footer><slot /></footer>" },
        },
      },
    });
    const store = useAppStore();

    expect(wrapper.text()).toContain("App version: 2.0.0");
    expect(wrapper.text()).toContain("Disconnected");
    store.setActiveState(true);
    store.setStaticData({
      key: "version",
      value: [
        "Board: CATS Vega",
        "Code version: 3.1.0",
        "Telemetry Code version: 1.2.3",
        "Bundled Telemetry Code version: 1.2.3",
      ],
    });
    await nextTick();
    expect(wrapper.text()).toContain("Connected");
    expect(wrapper.text()).toContain("Code version: 3.1.0");
    expect(wrapper.text()).toContain("Telemetry Code version: 1.2.3");
    expect(wrapper.text()).not.toContain("Bundled Telemetry");
    expect(store.static.version).toContain(
      "Bundled Telemetry Code version: 1.2.3",
    );
    expect(wrapper.text()).not.toContain("Preview");
    wrapper.unmount();
  });

  it("disposes Vega polling and serial subscriptions with the app bar", () => {
    const unsubscribe = vi.fn();
    const clearInterval = vi
      .spyOn(window, "clearInterval")
      .mockImplementation(() => {});

    AppBar.beforeUnmount.call({
      portScanTimer: 42,
      subscriptions: [unsubscribe, unsubscribe],
    });

    expect(clearInterval).toHaveBeenCalledWith(42);
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    "can set imperial units to %s before the first board response",
    async (imperial) => {
      window.cats = {
        board: { getConfigs: vi.fn(), getInfo: vi.fn() },
        serial: { onDisconnected: () => () => {} },
      };
      const store = useAppStore();
      store.useImperialUnits = !imperial;
      const wrapper = mount(Config, { global: { plugins: [pinia, vuetify] } });
      try {
        store.toggleUnitSystem();
        await nextTick();
        store.setConfig({
          key: "main_altitude",
          value: 200,
          type: "NUMBER",
          allowedRange: [10, 65535],
        });
        await nextTick();
        const altitude = () =>
          wrapper.get('input[type="number"]').element.value;
        expect(altitude()).toBe(imperial ? "656" : "200");
        store.toggleUnitSystem();
        await nextTick();
        expect(altitude()).toBe(imperial ? "200" : "656");
        expect(store.changedTab).toBeNull();
      } finally {
        wrapper.unmount();
      }
    },
  );

  it("renders reactive configuration data without cloning Pinia proxies", async () => {
    const unsubscribe = vi.fn();
    window.cats = {
      board: {
        getConfigs: vi.fn(),
        getInfo: vi.fn(),
        getLogInfo: vi.fn(),
      },
      serial: {
        onDisconnected: vi.fn(() => unsubscribe),
      },
    };

    const wrapper = mount(Config, {
      global: { plugins: [pinia, vuetify] },
    });
    const store = useAppStore();
    store.setConfig({
      key: "main_altitude",
      value: 200,
      type: "NUMBER",
      allowedRange: [10, 65535],
    });
    await nextTick();
    await nextTick();

    expect(wrapper.text()).toContain("General");
    expect(wrapper.text()).toContain("Main Altitude");
    expect(wrapper.text()).toContain("Reset Config");
    expect(wrapper.text()).not.toContain("Reset Settings");
    expect(wrapper.get('input[type="number"]').element.value).toBe("200");
    wrapper.unmount();
  });

  it("hides flight estimates reported in invalid or testing states", async () => {
    const unsubscribe = vi.fn();
    window.cats = {
      board: {
        getConfigs: vi.fn(),
        getInfo: vi.fn(),
        getLogInfo: vi.fn(),
      },
      serial: {
        onDisconnected: vi.fn(() => unsubscribe),
      },
    };

    const wrapper = mount(Config, {
      global: { plugins: [pinia, vuetify] },
    });
    const store = useAppStore();
    store.setStaticData({
      key: "status",
      value: [
        "System time: 22991 ticks",
        "State: INVALID",
        "Voltage: 0.43V",
        "h: 9259.75m, v: -766316443749893141430272.00m/s, a: 2.01m/s^2",
      ],
    });
    await nextTick();

    expect(wrapper.text()).toContain("State: INVALID");
    expect(wrapper.text()).not.toContain("9259.75m");

    store.setStaticData({
      key: "status",
      value: [
        "System time: 22995 ticks",
        "State: TESTING",
        "Voltage: 0.43V",
        "h: 8000.00m, v: -999999.00m/s, a: 2.01m/s^2",
      ],
    });
    await nextTick();

    expect(wrapper.text()).toContain("State: TESTING");
    expect(wrapper.text()).not.toContain("8000.00m");

    store.setStaticData({
      key: "status",
      value: [
        "System time: 23000 ticks",
        "State: READY",
        "Voltage: 0.43V",
        "h: 1.25m, v: 0.50m/s, a: 0.01m/s^2",
      ],
    });
    await nextTick();

    expect(wrapper.text()).toContain("h: 1.25m");
    wrapper.unmount();
  });

  it("keeps status polling at 250 ms and pauses it only during an app update", async () => {
    vi.useFakeTimers();
    let disconnected;
    window.cats = {
      board: {
        getConfigs: vi.fn(),
        getInfo: vi.fn(),
      },
      serial: {
        onDisconnected: vi.fn((callback) => {
          disconnected = callback;
          return vi.fn();
        }),
      },
    };
    const wrapper = mount(Config, {
      global: { plugins: [pinia, vuetify] },
    });
    try {
      const store = useAppStore();
      expect(window.cats.board.getInfo).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(window.cats.board.getInfo).toHaveBeenCalledTimes(5);
      store.appUpdating = true;
      await vi.advanceTimersByTimeAsync(1000);
      expect(window.cats.board.getInfo).toHaveBeenCalledTimes(5);
      store.appUpdating = false;
      await vi.advanceTimersByTimeAsync(250);
      expect(window.cats.board.getInfo).toHaveBeenCalledTimes(6);
      disconnected();
      await vi.advanceTimersByTimeAsync(1000);
      expect(window.cats.board.getInfo).toHaveBeenCalledTimes(6);
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });

  it("saves timer values after editing reactive form data", async () => {
    window.cats = {
      board: {
        applyConfig: vi.fn().mockResolvedValue({ ok: true, results: [] }),
        getConfigs: vi.fn().mockResolvedValue(),
      },
    };
    const context = {
      $refs: {
        form: { validate: vi.fn().mockResolvedValue({ valid: true }) },
      },
      data: reactive({
        timer1_active: { value: true },
        timer1_start: { value: "LIFTOFF" },
        timer1_duration: { value: 1000 },
        timer1_trigger: { value: "APOGEE" },
      }),
      timerKeys: ["timer1"],
      saveLoading: false,
      showErrorSnackbar: vi.fn(),
    };

    await Timers.methods.onSave.call(context);

    expect(window.cats.board.applyConfig).toHaveBeenCalledWith([
      { key: "timer1_start", value: "LIFTOFF" },
      { key: "timer1_duration", value: 1000 },
      { key: "timer1_trigger", value: "APOGEE" },
    ]);
    expect(context.showErrorSnackbar).not.toHaveBeenCalled();
    expect(context.saveLoading).toBe(false);
  });

  it("navigates and selects from connected-session CLI history", async () => {
    const unsubscribe = vi.fn();
    window.cats = {
      serial: {
        send: vi.fn().mockResolvedValue([]),
        onData: vi.fn(() => unsubscribe),
      },
    };
    const wrapper = mount(Cli, {
      attachTo: document.body,
      global: { plugins: [pinia, vuetify] },
    });
    const input = wrapper.get("input");
    expect(input.attributes("placeholder")).toBe(
      "Write your command here (↑: previous, Ctrl+R: history)",
    );

    await input.setValue("status");
    await input.trigger("keydown", { key: "Enter" });
    await input.setValue("get timer4_duration");
    await input.trigger("keydown", { key: "Enter" });

    expect(window.cats.serial.send).toHaveBeenNthCalledWith(1, "status");
    expect(window.cats.serial.send).toHaveBeenNthCalledWith(
      2,
      "get timer4_duration",
    );
    expect(wrapper.vm.cmd).toBe("");

    await input.trigger("keydown", { key: "ArrowUp" });
    expect(wrapper.vm.cmd).toBe("get timer4_duration");
    await input.trigger("keydown", { key: "ArrowUp" });
    expect(wrapper.vm.cmd).toBe("status");
    await input.trigger("keydown", { key: "ArrowDown" });
    expect(wrapper.vm.cmd).toBe("get timer4_duration");
    await input.trigger("keydown", { key: "ArrowDown" });
    expect(wrapper.vm.cmd).toBe("");

    await input.trigger("keydown", { key: "r", ctrlKey: true });
    await nextTick();
    await nextTick();
    expect(wrapper.vm.historyOpen).toBe(true);
    expect(document.body.textContent).toContain("Command history");
    expect(document.body.textContent).toContain("get timer4_duration");

    const historyDialog = document.querySelector(".history-dialog");
    historyDialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    await nextTick();
    historyDialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await nextTick();
    expect(wrapper.vm.cmd).toBe("status");
    expect(wrapper.vm.historyOpen).toBe(false);

    wrapper.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("preserves the firmware's full recording mask while showing known data", async () => {
    window.cats = {
      board: {
        getLogInfo: vi.fn(),
        getConfigs: vi.fn(),
      },
    };
    const wrapper = mount(Logs, {
      global: { plugins: [pinia, vuetify] },
    });
    const store = useAppStore();
    store.setLog({ key: "rec_speed", value: "100Hz" });
    store.setLog({ key: "rec_elements", value: 4294967295 });
    store.setStaticData({
      key: "rec_info",
      value: [
        "Space:",
        "  Total: 1024 KB",
        "   Used: 256 KB (25.00%)",
        "   Free: 768 KB (75.00%)",
      ],
    });
    await nextTick();
    await nextTick();

    expect(wrapper.vm.recElements).toHaveLength(10);
    expect(wrapper.vm.logElements.every(({ description }) => description)).toBe(
      true,
    );
    expect(
      wrapper.vm.logElements.find(({ name }) => name === "Flight Info")
        .description,
    ).toBe("Estimated altitude, velocity, and acceleration.");
    const tooltip = wrapper.findAllComponents({ name: "VTooltip" })[0];
    expect(tooltip.props("offset")).toBe("2");
    expect(tooltip.props("contentClass")).toBe("logging-element-tooltip");
    expect(wrapper.vm.rec_elements).toBe(4294967295);
    expect(wrapper.text()).toContain("Free space: 75.00%");
    expect(wrapper.text()).not.toContain("Estimated logging time: Unavailable");
    expect(store.changedTab).toBeNull();
    wrapper.unmount();
  });

  it("renders event action labels instead of object serialization", async () => {
    const wrapper = mount(EditEventActionDialog, {
      props: {
        event: { filled: false },
        value: { index: 7, value: 2 },
        saveFunction: vi.fn(),
        closeFunction: vi.fn(),
      },
      global: { plugins: [vuetify] },
    });
    await nextTick();

    const selects = wrapper.findAllComponents({ name: "VSelect" });
    expect(selects).toHaveLength(2);
    expect(selects[1].props("itemTitle")).toBe("text");
    expect(selects[1].props("itemValue")).toBe("value");
    expect(wrapper.text()).toContain("LOG");
    expect(wrapper.text()).not.toContain("[object Object]");
    wrapper.unmount();
  });

  it("renders profile differences and reports per-field apply results", async () => {
    const profile = {
      source: { boardModel: "CATS Vega", firmwareVersion: "3.0.2" },
      schemaVersion: 1,
      createdAt: "2026-08-12T08:00:00.000Z",
    };
    const changedRow = {
      key: "main_altitude",
      section: "Configuration",
      label: "Main Altitude",
      boardValue: 200,
      profileValue: 300,
      status: "changed",
    };
    const timerRows = [
      {
        key: "timer1_start",
        section: "Timers",
        label: "Timer 1 Start",
        boardValue: "LIFTOFF",
        profileValue: "CALIBRATE",
        status: "changed",
      },
      {
        key: "timer1_duration",
        section: "Timers",
        label: "Timer 1 Duration",
        boardValue: 1000,
        profileValue: 0,
        status: "changed",
      },
      {
        key: "timer1_trigger",
        section: "Timers",
        label: "Timer 1 Trigger",
        boardValue: "APOGEE",
        profileValue: "CALIBRATE",
        status: "changed",
      },
    ];
    window.cats = {
      board: {
        applyConfig: vi.fn().mockImplementation(async (entries) => ({
          ok: true,
          results: entries.map(({ key, value }) => ({
            key,
            actual: value,
            status: "verified",
          })),
        })),
        reset: vi.fn().mockResolvedValue({ ok: true, saved: true }),
      },
      profiles: {
        current: vi.fn().mockResolvedValue({
          profile,
          rows: [
            {
              ...changedRow,
              profileValue: 200,
              status: "same",
            },
          ],
          compatibility: {
            warnings: [],
            canApply: true,
            changedCount: 0,
          },
        }),
        open: vi.fn().mockResolvedValue({
          canceled: false,
          profile,
          rows: [changedRow, ...timerRows],
          compatibility: {
            warnings: [],
            canApply: true,
            changedCount: 4,
          },
        }),
        apply: vi.fn().mockImplementation(async (appliedProfile) => {
          expect(isProxy(appliedProfile)).toBe(false);
          return {
            ok: true,
            rows: [{ ...changedRow, boardValue: 300, status: "same" }],
            compatibility: {
              warnings: [],
              canApply: true,
              changedCount: 0,
            },
            results: [{ key: "main_altitude", status: "verified" }],
          };
        }),
      },
    };
    const wrapper = mount(Profiles, {
      global: { plugins: [pinia, vuetify] },
    });

    await vi.waitFor(() =>
      expect(window.cats.profiles.current).toHaveBeenCalled(),
    );
    await nextTick();
    expect(wrapper.text()).toContain("Current board value");
    expect(wrapper.text()).toContain("200 m");

    await wrapper.vm.openProfile();
    await nextTick();
    expect(wrapper.text()).toContain("Main Altitude");
    expect(wrapper.text()).toContain("2 profile entries differ from the board");
    expect(wrapper.text()).toContain("Apply Profile to Board");
    expect(wrapper.text()).toContain("Reset Config");
    expect(wrapper.text()).not.toContain("Reset Settings");
    expect(wrapper.findAll("thead th").map((header) => header.text())).toEqual([
      "Section",
      "Setting",
      "Profile",
      "",
      "Board",
      "Difference",
      "Apply result",
      "Action",
    ]);
    expect(
      wrapper.findAll('[aria-label="Profile value will replace board value"]'),
    ).toHaveLength(2);
    const timerRow = wrapper.vm.comparisonRows.find(
      ({ key }) => key === "timer1",
    );
    expect(timerRow.fields).toHaveLength(3);
    expect(wrapper.text()).toContain("LIFTOFF → APOGEE · 1000 ms");
    expect(wrapper.text()).toContain("Disabled");
    expect(wrapper.text()).not.toContain("CALIBRATE → CALIBRATE");

    const store = useAppStore();
    store.toggleUnitSystem();
    await nextTick();
    expect(wrapper.text()).toContain("656 ft");
    expect(wrapper.text()).toContain("984 ft");

    await wrapper.vm.applyProfileRow(timerRow);
    expect(window.cats.board.applyConfig).toHaveBeenCalledWith([
      { key: "timer1_start", value: "CALIBRATE" },
      { key: "timer1_duration", value: 0 },
      { key: "timer1_trigger", value: "CALIBRATE" },
    ]);
    expect(wrapper.vm.changedEntryCount).toBe(1);

    wrapper.vm.viewMode = "board";
    await nextTick();
    expect(wrapper.text()).toContain("Current board value");
    wrapper.vm.viewMode = "comparison";
    await nextTick();

    await wrapper.vm.applyProfile();
    await nextTick();
    expect(window.cats.profiles.apply).toHaveBeenCalledWith(profile);
    expect(wrapper.text()).toContain("verified");
    expect(useAppStore().snackbar.message).toBe(
      "Profile applied and verified.",
    );
    expect(window.cats.profiles.current).toHaveBeenCalledTimes(3);

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await wrapper.vm.resetConfig();
    expect(window.cats.board.reset).toHaveBeenCalledOnce();
    expect(wrapper.vm.viewMode).toBe("board");
    expect(wrapper.vm.profile).toBeNull();
    expect(window.cats.profiles.current).toHaveBeenCalledTimes(4);
    expect(useAppStore().snackbar.message).toBe(
      "Configuration reset to default values.",
    );
    confirm.mockRestore();
    wrapper.unmount();

    const cachedWrapper = mount(Profiles, {
      global: { plugins: [pinia, vuetify] },
    });
    await nextTick();
    expect(window.cats.profiles.current).toHaveBeenCalledTimes(4);
    expect(cachedWrapper.text()).toContain("Current board value");
    cachedWrapper.unmount();
  });

  it("renders and reuses a cached guided preflight report", async () => {
    window.cats = {
      preflight: {
        run: vi.fn().mockResolvedValue({
          status: "WARNING",
          generatedAt: "2026-08-12T08:00:00.000Z",
          board: { model: "CATS Vega", firmwareVersion: "3.0.2" },
          summary: { warningCount: 1, readyCount: 1 },
          checks: [
            {
              id: "testing-mode",
              category: "Board mode",
              status: "warning",
              title: "Testing mode is enabled",
              detail: "Disable testing mode before flight.",
            },
          ],
          timeline: [
            {
              id: "ev_liftoff",
              kind: "event",
              title: "Liftoff",
              detail: "Flight event: LIFTOFF",
              settings: ["Liftoff detection: 35 m/s²"],
              actions: ["Recorder: LOG"],
            },
            {
              id: "timer1",
              kind: "timer",
              title: "Timer 1",
              detail: "LIFTOFF + 1000 ms → APOGEE",
              settings: [],
              actions: ["Trigger event: APOGEE"],
            },
          ],
        }),
      },
    };
    const wrapper = mount(Preflight, {
      global: { plugins: [pinia, vuetify] },
    });

    await vi.waitFor(() =>
      expect(window.cats.preflight.run).toHaveBeenCalled(),
    );
    await nextTick();
    expect(wrapper.text()).toContain("WARNING");
    expect(wrapper.text()).toContain("Preflight Check");
    expect(wrapper.text()).toContain("Testing mode is enabled");
    expect(wrapper.text()).toContain("Event & Timer Simulator");
    expect(wrapper.text()).toContain("Flight Event Sequence");
    expect(wrapper.text()).toContain("Timer Chains");
    expect(wrapper.text()).toContain("Liftoff detection: 35 m/s²");
    expect(wrapper.text()).toContain("Recorder: LOG");
    expect(wrapper.text()).toContain("LIFTOFF + 1000 ms → APOGEE");
    expect(wrapper.text()).not.toContain("Checks performed");

    useAppStore().toggleUnitSystem();
    await nextTick();
    expect(wrapper.text()).toContain("Liftoff detection: 115 ft/s²");
    expect(wrapper.text()).not.toContain("Liftoff detection: 35 m/s²");
    wrapper.unmount();

    const cachedWrapper = mount(Preflight, {
      global: { plugins: [pinia, vuetify] },
    });
    await nextTick();
    expect(window.cats.preflight.run).toHaveBeenCalledOnce();
    expect(cachedWrapper.text()).toContain("WARNING");
    cachedWrapper.unmount();
  });

  it("disposes a pending log drop listener when navigating away from Home", async () => {
    const registration = Promise.withResolvers();
    const unsubscribe = vi.fn();
    onDragDropEvent.mockReturnValueOnce(registration.promise);
    window.cats.flightLog = {
      current: vi.fn(),
      load: vi.fn(),
      onOnboardChanged: () => () => {},
      onHandoffState: () => () => {},
    };
    const wrapper = mount(FlightLogWorkspace, {
      global: { plugins: [pinia, vuetify] },
    });
    const [drop] = onDragDropEvent.mock.lastCall;
    wrapper.unmount();
    drop({ payload: { type: "drop", paths: ["later.cfl"] } });
    registration.resolve(unsubscribe);
    await flushPromises();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(window.cats.flightLog.load).not.toHaveBeenCalled();
    expect(window.cats.flightLog.current).not.toHaveBeenCalled();
  });

  it("marks both local and onboard Open in Flights buttons as external", async () => {
    useAppStore().setActiveState(true);
    window.cats.flightLog = {
      current: async () => null,
      onOnboardChanged: () => () => {},
      onHandoffState: () => () => {},
      discoverOnboard: async () => ({
        status: "ready",
        logs: [{ id: "onboard", name: "onboard.cfl", size: 1024 }],
      }),
    };
    const wrapper = mount(FlightLogWorkspace, {
      global: { plugins: [pinia, vuetify], stubs: { PlotLayoutEditor: true } },
    });
    await flushPromises();
    await wrapper.setData({
      session: { id: "local", name: "local.cfl", flightLog: {} },
    });
    const actions = wrapper
      .findAll("button")
      .filter((button) => button.text() === "Open in Flights");
    expect(actions).toHaveLength(2);
    for (const button of actions) {
      expect(button.get("svg path").attributes("d")).toBe(mdiOpenInNew);
    }
    wrapper.unmount();
  });

  it("waits for the onboard read before offering handoff actions", async () => {
    const read = Promise.withResolvers();
    window.cats.flightLog = {
      current: async () => null,
      onOnboardChanged: () => () => {},
      onHandoffState: () => () => {},
      openInFlights: () => read.promise,
      cancelFlightsHandoff: vi.fn(),
    };
    const wrapper = mount(FlightLogWorkspace, {
      global: {
        plugins: [pinia, vuetify],
        stubs: {
          VDialog: {
            props: ["modelValue"],
            template: '<aside v-if="modelValue"><slot /></aside>',
          },
        },
      },
    });
    const opening = wrapper.vm.openOnboardInFlights({ id: "onboard" });
    await nextTick();
    expect(wrapper.get("aside").text()).toContain("Reading the onboard");
    expect(wrapper.find("aside button").exists()).toBe(false);

    read.resolve();
    await opening;
    await nextTick();
    expect(wrapper.get("aside").text()).toContain("Save and open manually");
    const cancel = wrapper.get("aside button");
    expect(cancel.text()).toBe("Cancel");
    await cancel.trigger("click");
    await flushPromises();
    expect(window.cats.flightLog.cancelFlightsHandoff).toHaveBeenCalledOnce();
    expect(wrapper.find("aside").exists()).toBe(false);
    wrapper.unmount();
  });

  it("saves and hands off an onboard file without replacing the local plots", async () => {
    const source = { logId: "onboard" };
    const session = { id: "local" };
    const context = {
      ...FlightLogWorkspace.methods,
      session,
      showSuccessSnackbar: vi.fn(),
    };
    const flightLog = {
      saveOriginal: vi.fn().mockResolvedValue("copy.cfl"),
      openInFlights: vi
        .fn()
        .mockRejectedValue(new Error("Browser unavailable")),
      cancelFlightsHandoff: vi.fn(),
    };
    window.cats = { flightLog, app: { openExternal: vi.fn() } };
    await context.saveOnboard({ id: source.logId });
    expect(flightLog.saveOriginal).toHaveBeenCalledWith(source);
    await context.openOnboardInFlights({ id: source.logId });
    expect(flightLog.openInFlights).toHaveBeenCalledWith(source);
    expect(context.handoffState.status).toBe("failed");
    expect(context.readingHandoff).toBe(false);
    await context.saveAndOpenManually();
    expect(flightLog.saveOriginal).toHaveBeenNthCalledWith(2, source);
    expect(window.cats.app.openExternal).toHaveBeenCalledOnce();
    expect(context.session).toBe(session);
  });

  it("keeps the plot on picker cancellation and clears it on a failed read", async () => {
    window.cats.flightLog = {
      chooseLocal: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error("File is empty")),
    };
    const plotViewer = { destroy: vi.fn() };
    const session = { id: "previous" };
    const context = { ...FlightLogWorkspace.methods, plotViewer, session };
    await context.chooseLocalFlightLog();
    expect(context.session).toBe(session);
    expect(context.plotViewer).toBe(plotViewer);
    expect(plotViewer.destroy).not.toHaveBeenCalled();

    await context.chooseLocalFlightLog();
    expect(context.session).toBeNull();
    expect(context.plotViewer).toBeNull();
    expect(plotViewer.destroy).toHaveBeenCalledOnce();
    expect(context.errorString).toBe("File is empty");
    expect(context.fileLoading).toBe(false);
  });

  it("clears the previous flight-log session when a dropped file fails", async () => {
    const destroy = vi.fn();
    window.cats = {
      flightLog: {
        load: vi.fn().mockRejectedValue(new Error("File is empty")),
      },
    };
    const context = {
      session: { id: "previous" },
      plotViewer: { destroy },
      clearSession: FlightLogWorkspace.methods.clearSession,
      fileLoading: false,
      errorString: "",
    };

    await FlightLogWorkspace.methods.loadFlightLogPath.call(
      context,
      "C:/logs/broken.cfl",
    );

    expect(context.session).toBeNull();
    expect(context.plotViewer).toBeNull();
    expect(context.errorString).toBe("File is empty");
    expect(destroy).toHaveBeenCalledOnce();
    expect(context.fileLoading).toBe(false);
  });
});
