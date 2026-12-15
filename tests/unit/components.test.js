import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { isProxy, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VApp } from "vuetify/components";
import Config from "@/views/Config.vue";
import AppBar from "@/components/AppBar.vue";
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

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onDragDropEvent: async () => () => {} }),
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

  it("opens the sidebar Flights link through the native host and reports failures", async () => {
    window.cats = {
      app: { openExternal: vi.fn().mockResolvedValue(undefined) },
    };
    const wrapper = mount(NavigationPanel, {
      global: {
        plugins: [pinia, vuetify],
        stubs: {
          VNavigationDrawer: { template: "<aside><slot /></aside>" },
          UnitSwitch: true,
        },
      },
    });
    const link = wrapper.get("a.flights-link");
    expect(link.attributes("href")).toBe("https://catsystems.io/flights");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.element.dispatchEvent(click);
    await flushPromises();
    expect(click.defaultPrevented).toBe(true);
    expect(window.cats.app.openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://catsystems.io/flights",
    );

    window.cats.app.openExternal.mockRejectedValue(
      new Error("Browser could not be opened"),
    );
    await link.trigger("click");
    await flushPromises();
    expect(useAppStore().snackbar.isVisible).toBe(true);
    expect(useAppStore().snackbar.message).toBe("Browser could not be opened");
    wrapper.unmount();
  });

  it("toggles the shared unit system through UnitSwitch", async () => {
    const wrapper = mount(UnitSwitch, {
      global: { plugins: [pinia, vuetify] },
    });
    const store = useAppStore();

    wrapper.vm.useImperialUnitsState = true;
    await nextTick();
    expect(store.useImperialUnits).toBe(true);
    expect(wrapper.findComponent({ name: "VSwitch" }).classes()).toContain(
      "unit-switch--active",
    );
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
