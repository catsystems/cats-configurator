import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App.vue";
import FirmwareUpdates from "@/views/FirmwareUpdates.vue";
import AppBar from "@/components/AppBar.vue";
import RadioUpdateGuide from "@/components/RadioUpdateGuide.vue";
import { useAppStore } from "@/store";
import vuetify from "@/plugins/vuetify";

const snapshot = () => ({
  revision: 0,
  busy: false,
  cancellable: false,
  stage: "idle",
  message: "Ready",
  releasesChecked: true,
  platformSupported: true,
  devices: [
    {
      id: "gs-1",
      target: "ground-station",
      label: "Ground Station (COM4)",
      version: "1.2.1",
      versionSource: "serial",
    },
  ],
  available: [
    {
      id: 42,
      target: "ground-station",
      version: "1.2.2",
      notes: "<script>not executable</script>",
    },
  ],
  telemetryVersion: "9.8.7",
});

describe("firmware updates", () => {
  it("does not let an older command response unlock a newer device operation", () => {
    setActivePinia(createPinia());
    const store = useAppStore();
    store.setFirmwareSnapshot({ revision: 5, busy: true, stage: "copying" });
    store.setFirmwareSnapshot({ revision: 4, busy: false, stage: "idle" });
    expect(store.firmwareBusy).toBe(true);
    expect(store.firmware.stage).toBe("copying");
  });
  let pinia;
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    window.cats = {
      firmware: {
        current: vi.fn(async () => snapshot()),
        check: vi.fn(async () => snapshot()),
        start: vi.fn(async () => ({
          ...snapshot(),
          busy: true,
          cancellable: true,
          stage: "downloading",
        })),
        retry: vi.fn(async () => snapshot()),
        cancel: vi.fn(async () => snapshot()),
      },
    };
  });
  async function render() {
    const wrapper = mount(FirmwareUpdates, {
      global: { plugins: [pinia, vuetify] },
    });
    await flushPromises();
    return wrapper;
  }

  it("works disconnected and omits unsupported Vega telemetry updates", async () => {
    const wrapper = await render();
    expect(useAppStore().active).toBe(false);
    expect(wrapper.text()).toContain("Firmware Updates");
    expect(wrapper.text()).not.toContain("Vega telemetry");
    expect(wrapper.text()).not.toContain("9.8.7");
    expect(wrapper.text()).toContain("Ground Station radios");
    expect(wrapper.text()).toContain("No release found");
    expect(wrapper.vm.canUpdate("ground-station")).toBe(true);
    expect(wrapper.vm.canUpdate("vega")).toBe(false);
    expect(wrapper.find("script").exists()).toBe(false);
    wrapper.unmount();
  });
  it("shows a toast only after the background release check succeeds", async () => {
    const unchecked = {
      ...snapshot(),
      devices: [],
      available: [],
      releasesChecked: false,
    };
    window.cats.firmware.current.mockResolvedValue(unchecked);
    window.cats.firmware.check.mockResolvedValue({
      ...unchecked,
      revision: 1,
      busy: true,
      cancellable: true,
      stage: "checking",
      message: "Checking for updates…",
    });
    const wrapper = await render();
    expect(wrapper.text()).toContain("Not checked");
    expect(wrapper.text()).not.toContain("No release found");

    await wrapper.vm.check();
    await flushPromises();

    expect(useAppStore().snackbar.isVisible).toBe(false);
    expect(wrapper.text()).toContain("Checking for updates…");
    expect(wrapper.text()).not.toContain("No release found");

    useAppStore().setFirmwareSnapshot({
      ...snapshot(),
      revision: 2,
      stage: "succeeded",
      message: "Devices and releases checked.",
    });
    await flushPromises();

    expect(useAppStore().snackbar.message).toBe(
      "Devices and releases checked.",
    );
    expect(useAppStore().snackbar.isVisible).toBe(true);
    expect(wrapper.text()).toContain("No release found");
    expect(wrapper.text()).not.toContain("Not checked");
    expect(wrapper.find(".firmware-page > .v-card").exists()).toBe(false);
    wrapper.unmount();
  });
  it("does not show a success toast when the background release check fails", async () => {
    window.cats.firmware.check.mockResolvedValue({
      ...snapshot(),
      revision: 1,
      busy: true,
      cancellable: true,
      stage: "checking",
    });
    const wrapper = await render();

    await wrapper.vm.check();
    useAppStore().setFirmwareSnapshot({
      ...snapshot(),
      revision: 2,
      stage: "failed",
      failedStage: "checking",
      error: { message: "Release lookup failed." },
    });
    await flushPromises();

    expect(useAppStore().snackbar.isVisible).toBe(false);
    expect(wrapper.text()).toContain("Release lookup failed.");
    expect(wrapper.text()).toContain("Check failed");
    expect(wrapper.text()).not.toContain("No release found");
    wrapper.unmount();
  });
  it("keeps non-check success results visible", async () => {
    const wrapper = await render();
    useAppStore().setFirmwareSnapshot({
      ...snapshot(),
      stage: "succeeded",
      message: "Firmware installed and verified.",
    });
    await flushPromises();
    expect(wrapper.text()).toContain("Firmware installed and verified.");
    wrapper.unmount();
  });
  it("prepares GS radio firmware only after drive, cached-version and reinstall confirmations", async () => {
    const wrapper = await render();
    const state = snapshot();
    state.devices.push({
      id: "radios-1",
      target: "telemetry",
      label: "GS radio firmware destination (E:)",
      versionSource: "file-unverified",
      telemetryVersions: ["1.1.0", "1.2.0"],
    });
    state.available.push({ id: 43, target: "telemetry", version: "1.2.0" });
    useAppStore().setFirmwareSnapshot(state);
    await flushPromises();
    expect(wrapper.vm.canUpdate("telemetry")).toBe(true);
    expect(wrapper.text()).toContain("1.1.0 /");
    expect(wrapper.text()).toContain("1.2.0 · From USB drive");
    expect(wrapper.text()).not.toContain("(unverified)");
    expect(wrapper.text()).toContain("Copy radio firmware to USB");
    expect(wrapper.text()).toContain("Radio update guide");
    expect(wrapper.text()).toContain("Both radios need firmware 1.2.0");
    wrapper.vm.confirm("telemetry");
    wrapper.vm.safetyConfirmed = true;
    await wrapper.vm.start();
    expect(window.cats.firmware.start).not.toHaveBeenCalled();
    wrapper.vm.unknownConfirmed = true;
    expect(wrapper.vm.confirmed).toBe(false);
    wrapper.vm.reinstallConfirmed = true;
    await wrapper.vm.start();
    expect(window.cats.firmware.start).toHaveBeenCalledWith({
      deviceId: "radios-1",
      assetId: 43,
      noUnsavedChanges: true,
      safetyConfirmed: true,
      unknownVersionConfirmed: true,
      reinstallConfirmed: true,
    });
    wrapper.unmount();
  });
  it.each([
    [["1.2.0", "2.0.0"], false],
    [[null, "1.2.0"], true],
  ])(
    "shows the compatibility warning only when 1.2.0+ is not confirmed for both radios",
    async (telemetryVersions, warningExpected) => {
      const state = snapshot();
      state.devices.push({
        id: "radios-1",
        target: "telemetry",
        label: "GS radio firmware destination (E:)",
        versionSource: "file-unverified",
        telemetryVersions,
      });
      window.cats.firmware.current.mockResolvedValue(state);
      const wrapper = await render();
      expect(wrapper.text().includes("Both radios need firmware 1.2.0")).toBe(
        warningExpected,
      );
      wrapper.unmount();
    },
  );
  it("explains the one-time installation required by older radio firmware", () => {
    const wrapper = mount(RadioUpdateGuide, {
      global: { plugins: [vuetify] },
    });
    const text = wrapper.text();
    expect(text).toContain("Telemetry 1.1.3 and earlier cannot enter");
    expect(text).toContain("ST-Link/TC2030");
    expect(text).toContain("ROM-update-capable telemetry build");
    expect(text).toContain("stops before flash erase");
    expect(text).toContain("installed firmware remains unchanged");
    expect(text).not.toMatch(/brick/i);
    wrapper.unmount();
  });
  it.each(["vega", "ground-station", "telemetry"])(
    "allows an older official release for %s through the normal confirmation",
    async (target) => {
      const state = snapshot();
      state.devices = [
        {
          id: "newer-device",
          target,
          label: "Connected device",
          version: "3.1.0",
          versionSource: target === "telemetry" ? "file-unverified" : "serial",
          telemetryVersions: ["3.1.0", "3.1.0"],
        },
      ];
      state.available = [{ id: 43, target, version: "3.0.2" }];
      window.cats.firmware.current.mockResolvedValue(state);
      const wrapper = await render();
      expect(wrapper.vm.canUpdate(target)).toBe(true);
      wrapper.vm.confirm(target);
      expect(wrapper.vm.confirmed).toBe(false);
      wrapper.vm.safetyConfirmed = true;
      wrapper.vm.unknownConfirmed = target === "telemetry";
      expect(wrapper.vm.sameVersion).toBe(false);
      expect(wrapper.vm.confirmed).toBe(true);
      await wrapper.vm.start();
      expect(window.cats.firmware.start).toHaveBeenCalledWith({
        deviceId: "newer-device",
        assetId: 43,
        noUnsavedChanges: true,
        safetyConfirmed: true,
        reinstallConfirmed: false,
        unknownVersionConfirmed: target === "telemetry",
      });
      wrapper.unmount();
    },
  );
  it("uses Ground Station version.json for same-version confirmation without a serial read", async () => {
    const wrapper = await render();
    const store = useAppStore();
    store.firmware.devices[0].versionSource = "version-json";
    store.firmware.devices[0].version = "1.2.2";
    wrapper.vm.confirm("ground-station");
    wrapper.vm.safetyConfirmed = true;
    expect(wrapper.vm.unknownVersion).toBe(false);
    expect(wrapper.vm.confirmed).toBe(false);
    wrapper.vm.reinstallConfirmed = true;
    expect(wrapper.vm.confirmed).toBe(true);
    await flushPromises();
    expect(wrapper.findAll(".firmware-versions")[1].get("dd").text()).toBe(
      "1.2.2",
    );
    wrapper.unmount();
  });
  it("requires explicit safety and unknown-file-version confirmation", async () => {
    const wrapper = await render();
    useAppStore().firmware.devices[0].versionSource = "file-unverified";
    wrapper.vm.confirm("ground-station");
    await wrapper.vm.start();
    expect(window.cats.firmware.start).not.toHaveBeenCalled();
    wrapper.vm.safetyConfirmed = true;
    expect(wrapper.vm.confirmed).toBe(false);
    wrapper.vm.unknownConfirmed = true;
    await wrapper.vm.start();
    expect(window.cats.firmware.start).toHaveBeenCalledWith({
      deviceId: "gs-1",
      assetId: 42,
      noUnsavedChanges: true,
      safetyConfirmed: true,
      reinstallConfirmed: false,
      unknownVersionConfirmed: true,
    });
    expect(wrapper.vm.canUpdate("ground-station")).toBe(false);
    wrapper.unmount();
  });
  it("requires reinstall confirmation and blocks unsaved changes and unsupported platforms", async () => {
    const wrapper = await render();
    const store = useAppStore();
    store.firmware.devices[0].version = "1.2.2+local";
    wrapper.vm.confirm("ground-station");
    wrapper.vm.safetyConfirmed = true;
    expect(wrapper.vm.confirmed).toBe(false);
    wrapper.vm.reinstallConfirmed = true;
    expect(wrapper.vm.confirmed).toBe(true);
    store.changedTab = "config";
    expect(wrapper.vm.confirmed).toBe(false);
    expect(wrapper.vm.canUpdate("ground-station")).toBe(false);
    store.changedTab = null;
    store.firmware.platformSupported = false;
    await flushPromises();
    expect(wrapper.vm.canUpdate("ground-station")).toBe(false);
    wrapper.unmount();
  });
  it("does not autoselect ambiguous devices and presents recovery failures", async () => {
    const wrapper = await render();
    const state = snapshot();
    state.devices.push({ ...state.devices[0], id: "gs-2" });
    wrapper.vm.selected = {};
    useAppStore().setFirmwareSnapshot({
      ...state,
      stage: "failed",
      failedStage: "copying",
      canRetry: true,
      error: { message: "Copy interrupted" },
    });
    await flushPromises();
    expect(wrapper.vm.device("ground-station")).toBeUndefined();
    expect(wrapper.text()).toContain("Copy interrupted");
    expect(wrapper.text()).toContain("Could not copy Ground Station firmware");
    expect(wrapper.text()).toContain("Retry update");
    wrapper.unmount();
  });
  it("suspends automatic connections and manual disconnect during an update", async () => {
    const refreshPorts = vi.fn();
    const context = { firmwareBusy: true, refreshPorts };
    await AppBar.methods.scanPorts.call(context);
    expect(refreshPorts).not.toHaveBeenCalled();
    window.cats.serial = { disconnect: vi.fn() };
    await AppBar.methods.disconnect.call(context);
    expect(window.cats.serial.disconnect).not.toHaveBeenCalled();
  });
  it("shows how to reconnect after a Vega DFU timeout and lets the retry wait for USB", async () => {
    const wrapper = await render();
    useAppStore().setFirmwareSnapshot({
      ...snapshot(),
      stage: "failed",
      failedStage: "awaiting-bootloader",
      canRetry: true,
      message:
        "Unplug Vega and reconnect the same board to a different USB port if available. Once Vega is back, select Retry update.",
      error: {
        code: "dfu_timeout",
        message:
          "Vega’s USB bootloader did not appear. No firmware was written.",
      },
    });
    window.cats.firmware.retry.mockResolvedValue({
      ...snapshot(),
      stage: "waiting-for-vega",
      busy: true,
      cancellable: true,
      message: "Waiting for Vega to reconnect…",
    });
    await flushPromises();
    expect(wrapper.text()).toContain("No firmware was written.");
    expect(wrapper.text()).toContain("different USB port");
    const retry = wrapper
      .findAll("button")
      .find((button) => button.text() === "Retry update");
    await retry.trigger("click");
    await flushPromises();
    expect(window.cats.firmware.retry).toHaveBeenCalledOnce();
    expect(wrapper.text()).toContain("Waiting for Vega to reconnect…");
    expect(wrapper.text()).toContain("Cancel");
    wrapper.unmount();
  });
  it("keeps the firmware recovery page open when Vega reconnects", () => {
    const listen = () => () => {};
    const onActive = vi.fn(listen);
    Object.assign(window.cats, {
      app: { onAlert: listen, usbAccessStatus: async () => null },
      board: {
        onActive,
        onStaticData: listen,
        onConfig: listen,
        onConfigSaved: listen,
      },
    });
    window.cats.firmware.onState = listen;
    const context = {
      $route: { path: "/", name: "Home" },
      $router: { push: vi.fn() },
      active: false,
      firmware: { canRetry: true },
      firmwareBusy: false,
      subscriptions: [],
      setActiveState: vi.fn(),
      setFirmwareSnapshot: vi.fn(),
    };
    App.mounted.call(context);
    context.$route = { path: "/firmware", name: "Firmware Updates" };
    const [connected] = onActive.mock.calls[0];
    connected(true);
    expect(context.setActiveState).toHaveBeenCalledWith(true);
    expect(context.$router.push).not.toHaveBeenCalled();
    context.firmware.canRetry = false;
    connected(true);
    expect(context.$router.push).toHaveBeenCalledWith("/config");
  });
  it("labels a post-write retry as a connection check", async () => {
    const wrapper = await render();
    useAppStore().setFirmwareSnapshot({
      ...snapshot(),
      stage: "failed",
      failedStage: "reconnecting",
      canRetry: true,
      retryConnectionOnly: true,
    });
    await flushPromises();
    expect(wrapper.text()).toContain("Check version again");
    expect(wrapper.text()).not.toContain("Retry update");
    await wrapper.vm.retry();
    expect(window.cats.firmware.retry).toHaveBeenCalledOnce();
    expect(window.cats.firmware.start).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});
