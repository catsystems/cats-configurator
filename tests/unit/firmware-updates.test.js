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
  it.each([true, false])(
    "checks once when a GS is detected, present at entry = %s",
    async (connected) => {
      const store = useAppStore();
      const ports = [{ vendorId: "239A", productId: "80AB" }];
      const initial = {
        ...snapshot(),
        releasesChecked: false,
        devices: [],
        available: [],
      };
      window.cats.firmware.current.mockResolvedValue(initial);
      window.cats.firmware.check.mockResolvedValue({
        ...snapshot(),
        stage: "succeeded",
        revision: 2,
      });
      if (connected) store.setSerialPorts(ports);
      const wrapper = await render();
      const cardOrder = () =>
        wrapper
          .findAll("[data-target]")
          .map((card) => card.attributes("data-target"));
      const expected = ["vega", "ground-station", "telemetry"];
      expect(cardOrder()).toEqual(expected);
      if (!connected) expect(window.cats.firmware.check).not.toHaveBeenCalled();
      store.setSerialPorts(ports);
      await flushPromises();
      store.setSerialPorts([...ports]);
      await flushPromises();
      expect(window.cats.firmware.check).toHaveBeenCalledOnce();
      expect(window.cats.firmware.start).not.toHaveBeenCalled();
      expect(cardOrder()).toEqual(expected);
      const gs = wrapper.get('[data-target="ground-station"]');
      expect(gs.find(".v-select").exists()).toBe(false);
      expect(gs.text()).toContain("Ground Station (COM4)");
      expect(gs.get(".firmware-action").text()).toBe("Update Ground Station");
      wrapper.unmount();
    },
  );
  it("checks again after connecting to an empty result, without polling for releases", async () => {
    const empty = { ...snapshot(), stage: "succeeded", devices: [] };
    window.cats.firmware.current.mockResolvedValue(empty);
    window.cats.firmware.check.mockResolvedValue({ ...empty, revision: 1 });
    const wrapper = await render();
    const store = useAppStore();
    const ports = [{ vendorId: "239A", productId: "80AB" }];
    expect(window.cats.firmware.check).not.toHaveBeenCalled();
    store.setSerialPorts(ports);
    await flushPromises();
    store.setSerialPorts([...ports]);
    await flushPromises();
    expect(window.cats.firmware.check).toHaveBeenCalledOnce();
    expect(wrapper.vm.checkPending).toBe(false);
    await wrapper.vm.check();
    expect(window.cats.firmware.check).toHaveBeenCalledTimes(2);
    expect(window.cats.firmware.start).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  const station = (path, serialNumber) => ({
    vendorId: "239A",
    productId: "80AB",
    path,
    serialNumber,
  });
  function connectedStation(path, version, revision) {
    const state = { ...snapshot(), stage: "succeeded", revision };
    Object.assign(state.devices[0], {
      id: "gs-" + revision,
      mode: "application",
      version,
      versionSource: "version-json",
      label: "Ground Station (" + path + ")",
    });
    state.devices.push({
      id: "radios-" + revision,
      target: "telemetry",
      label: "Radio drive " + path,
      telemetryVersions: ["1.2.0", "1.2.0"],
    });
    state.available.push({ id: 43, target: "telemetry", version: "1.2.0" });
    return state;
  }

  it.each(["application", "recovery"])(
    "keeps verified success when a GS returns on a new port from %s",
    async (mode) => {
      const store = useAppStore();
      const other = { path: "/dev/ttyACM1" };
      const original = station("/dev/ttyACM0", "one");
      const returned = station("/dev/ttyACM2", "one");
      const initial = connectedStation(original.path, "1.3.3", 1);
      initial.devices[0].mode = mode;
      store.setSerialPorts(mode === "recovery" ? [other] : [original, other]);
      window.cats.firmware.current.mockResolvedValue(initial);
      const wrapper = await render();
      try {
        store.setFirmwareSnapshot({
          ...initial,
          revision: 2,
          stage: "reconnecting",
          busy: true,
        });
        await flushPromises();
        const verified = connectedStation(returned.path, "1.4.0", 3);
        verified.devices[0].id = initial.devices[0].id;
        verified.verifiedGsPort = returned;
        verified.message = "Firmware 1.4.0 installed and verified.";
        store.setFirmwareSnapshot(verified);
        await flushPromises();
        expect(store.serialPorts).toContainEqual(other);
        store.setSerialPorts([other, returned]);
        await flushPromises();
        expect(window.cats.firmware.check).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(verified.message);
        expect(wrapper.vm.canUpdate("telemetry")).toBe(true);

        // Replaying current() after a real unplug must not restore the GS.
        store.setSerialPorts([other]);
        store.setFirmwareSnapshot(verified);
        expect(store.groundStationDetected).toBe(false);
        expect(wrapper.vm.canUpdate("ground-station")).toBe(false);
        store.setSerialPorts([other, station(returned.path, "two")]);
        await flushPromises();
        expect(window.cats.firmware.check).toHaveBeenCalledOnce();
      } finally {
        wrapper.unmount();
      }
    },
  );
  it.each(["unplug", "same port", "new port"])(
    "retires both GS actions and rescans once on replacement (%s)",
    async (change) => {
      const store = useAppStore();
      const original = station("COM5", "old");
      const replacement = station(
        change === "same port" ? "COM5" : "COM9",
        "new",
      );
      store.setSerialPorts([original]);
      window.cats.firmware.current.mockResolvedValue(
        connectedStation("COM5", "1.2.2", 1),
      );
      window.cats.firmware.check.mockResolvedValue(
        connectedStation(replacement.path, "1.5.0", 2),
      );
      const wrapper = await render();
      try {
        const button = wrapper.get(
          '[data-target="ground-station"] .firmware-action',
        );
        expect(button.text()).toBe("Reinstall Ground Station");
        wrapper.vm.confirm(
          change === "same port" ? "telemetry" : "ground-station",
        );
        wrapper.vm.safetyConfirmed = true;
        await flushPromises();
        store.setSerialPorts([{ ...original }, { path: "COM3" }]);
        await flushPromises();
        expect(wrapper.vm.dialog).toBe(true);
        expect(window.cats.firmware.check).not.toHaveBeenCalled();
        if (change === "unplug") {
          store.setSerialPorts([]);
          await flushPromises();
          expect(wrapper.text()).not.toContain("COM5");
          expect(button.element.disabled).toBe(true);
          expect(wrapper.vm.canUpdate("telemetry")).toBe(false);
          expect(window.cats.firmware.check).not.toHaveBeenCalled();
        }
        store.setSerialPorts([replacement]);
        expect(wrapper.vm.confirmed).toBe(false);
        await flushPromises();
        expect(wrapper.vm.dialog).toBe(false);
        expect(wrapper.vm.safetyConfirmed).toBe(false);
        expect(button.text()).toBe("Downgrade to 1.2.2");
        expect(wrapper.text()).toContain("Radio drive " + replacement.path);
        expect(wrapper.vm.canUpdate("telemetry")).toBe(true);
        store.setSerialPorts([{ ...replacement }]);
        await flushPromises();
        expect(window.cats.firmware.check).toHaveBeenCalledOnce();
        expect(window.cats.firmware.start).not.toHaveBeenCalled();
      } finally {
        wrapper.unmount();
      }
    },
  );
  it("does not reuse a result if the GS changes during a background check", async () => {
    const store = useAppStore();
    const previous = connectedStation("COM5", "1.2.2", 1);
    store.setSerialPorts([station("COM5", "one")]);
    window.cats.firmware.current.mockResolvedValue(previous);
    window.cats.firmware.check
      .mockResolvedValueOnce({
        ...previous,
        revision: 2,
        stage: "checking",
        busy: true,
        releasesChecked: false,
        available: [],
      })
      .mockResolvedValueOnce(connectedStation("COM9", "1.5.0", 4));
    const wrapper = await render();
    store.setSerialPorts([station("COM7", "two")]);
    await flushPromises();
    expect(wrapper.text()).not.toContain("COM5");
    store.setSerialPorts([station("COM9", "three")]);
    await flushPromises();
    expect(window.cats.firmware.check).toHaveBeenCalledOnce();
    store.setFirmwareSnapshot(connectedStation("COM7", "1.2.2", 3));
    expect(wrapper.vm.canUpdate("ground-station")).toBe(false);
    await flushPromises();
    expect(window.cats.firmware.check).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain("COM9");
    expect(wrapper.text()).not.toContain("COM7");
    wrapper.unmount();
  });
  it("detects a station swapped off-page and defers checking until it is safe", async () => {
    const store = useAppStore();
    store.setSerialPorts([station("COM5", "old")]);
    const previous = connectedStation("COM5", "1.2.2", 1);
    store.setFirmwareSnapshot(previous);
    window.cats.firmware.current.mockResolvedValue(previous);
    window.cats.firmware.check.mockResolvedValue(
      connectedStation("COM9", "1.5.0", 2),
    );
    store.setSerialPorts([station("COM9", "new")]);
    store.setChangedTab("config");
    const wrapper = await render();
    expect(wrapper.text()).not.toContain("COM5");
    expect(window.cats.firmware.check).not.toHaveBeenCalled();
    store.setChangedTab(null);
    await flushPromises();
    expect(window.cats.firmware.check).toHaveBeenCalledOnce();
    expect(wrapper.text()).toContain("COM9");
    wrapper.unmount();
  });
  it("preserves a retry when the station reconnects", async () => {
    const store = useAppStore();
    const port = station("COM5", "one");
    store.setSerialPorts([port]);
    window.cats.firmware.current.mockResolvedValue({
      ...connectedStation("COM5", "1.2.2", 1),
      stage: "failed",
      canRetry: true,
      failedStage: "preparing",
    });
    const wrapper = await render();
    store.setSerialPorts([]);
    await flushPromises();
    store.setSerialPorts([port]);
    await flushPromises();
    expect(wrapper.text()).toContain("Retry update");
    expect(window.cats.firmware.check).not.toHaveBeenCalled();
    expect(wrapper.vm.canUpdate("ground-station")).toBe(false);
    wrapper.unmount();
  });
  it.each([
    "failed",
    "review-needed",
    "prepared",
    "cancelled",
    "checking",
    "succeeded",
  ])(
    "preserves an existing %s operation when a GS is present",
    async (stage) => {
      useAppStore().setSerialPorts([{ vendorId: "239A", productId: "80AB" }]);
      window.cats.firmware.current.mockResolvedValue({
        ...snapshot(),
        stage,
        releasesChecked: false,
      });
      const wrapper = await render();
      expect(window.cats.firmware.check).not.toHaveBeenCalled();
      wrapper.unmount();
    },
  );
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
    expect(wrapper.text()).toContain("Connect the Ground Station by USB");
    expect(wrapper.text()).toContain("No Vega connection is needed");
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
  it("requires a reinstall confirmation when either radio reports the offered version", async () => {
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
    await flushPromises();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog.querySelectorAll(".v-checkbox")).toHaveLength(2);
    expect(dialog.textContent).toContain("Reinstall this version.");
    expect(dialog.textContent).not.toContain("verified installed version");
    wrapper.vm.safetyConfirmed = true;
    await wrapper.vm.start();
    expect(window.cats.firmware.start).not.toHaveBeenCalled();
    expect(wrapper.vm.confirmed).toBe(false);
    wrapper.vm.reinstallConfirmed = true;
    await wrapper.vm.start();
    expect(window.cats.firmware.start).toHaveBeenCalledWith({
      deviceId: "radios-1",
      assetId: 43,
      noUnsavedChanges: true,
      safetyConfirmed: true,
      unknownVersionConfirmed: false,
      reinstallConfirmed: true,
    });
    wrapper.unmount();
  });
  it.each([
    ["ground-station", null],
    ["telemetry", ["1.2.0-bench2", "1.2.0-bench2"]],
    ["telemetry", [null, null]],
  ])(
    "uses the same single safety check for %s with %j",
    async (target, versions) => {
      const state = snapshot();
      state.devices.push({
        id: "radios-1",
        target: "telemetry",
        label: "GS radio firmware destination (E:)",
        versionSource: "file-unverified",
        telemetryVersions: versions,
      });
      state.available.push({ id: 43, target: "telemetry", version: "1.2.0" });
      window.cats.firmware.current.mockResolvedValue(state);
      const wrapper = await render();
      wrapper.vm.confirm(target);
      await flushPromises();
      const dialog = document.querySelector('[role="dialog"]');
      const checks = dialog.querySelectorAll(".v-checkbox");
      expect(checks).toHaveLength(1);
      expect(checks[0].textContent).toContain(
        "Tracking and recording have stopped, and all Ground Station drive files are closed.",
      );
      if (target === "telemetry") expect(dialog.textContent).toContain("(E:)");
      const submit = dialog.querySelector(".v-card-actions button:last-child");
      expect(submit.disabled).toBe(true);
      checks[0].querySelector("input").click();
      await flushPromises();
      expect(submit.disabled).toBe(false);
      submit.click();
      await flushPromises();
      expect(window.cats.firmware.start).toHaveBeenCalledWith(
        expect.objectContaining({
          safetyConfirmed: true,
          unknownVersionConfirmed: false,
        }),
      );
      wrapper.unmount();
    },
  );
  it("keeps the explicit unknown-version confirmation for Vega", async () => {
    const state = snapshot();
    state.devices = [
      {
        id: "vega-1",
        target: "vega",
        label: "Vega (COM3)",
        versionSource: "unknown",
      },
    ];
    state.available = [{ id: 43, target: "vega", version: "3.0.2" }];
    window.cats.firmware.current.mockResolvedValue(state);
    const wrapper = await render();
    wrapper.vm.confirm("vega");
    await flushPromises();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog.textContent).toContain(
      "Continue without a verified installed version.",
    );
    wrapper.vm.safetyConfirmed = true;
    expect(wrapper.vm.confirmed).toBe(false);
    wrapper.vm.unknownConfirmed = true;
    expect(wrapper.vm.confirmed).toBe(true);
    wrapper.unmount();
  });
  it.each([
    [["1.2.0", "2.0.0"], false],
    [["1.2.0+custom", "1.2.1-rc.1"], false],
    [["1.3.0-rc.1", "2.0.0-beta"], false],
    [["1.2.0-bench2", "1.2.0"], true],
    [["1.1.99", "1.3.0"], true],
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
      expect(wrapper.vm.sameVersion).toBe(false);
      expect(wrapper.vm.confirmed).toBe(true);
      await wrapper.vm.start();
      expect(window.cats.firmware.start).toHaveBeenCalledWith({
        deviceId: "newer-device",
        assetId: 43,
        noUnsavedChanges: true,
        safetyConfirmed: true,
        reinstallConfirmed: false,
        unknownVersionConfirmed: false,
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
    expect(wrapper.vm.confirmed).toBe(true);
    await flushPromises();
    expect(wrapper.get('[data-target="ground-station"] dd').text()).toBe(
      "1.2.2",
    );
    expect(wrapper.text()).toContain("You can reinstall it if needed.");
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog.querySelectorAll(".v-checkbox")).toHaveLength(1);
    expect(dialog.textContent).toContain("Reinstall 1.2.2");
    expect(window.cats.firmware.start).not.toHaveBeenCalled();
    dialog.querySelector(".v-card-actions button:last-child").click();
    await flushPromises();
    expect(window.cats.firmware.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        reinstallConfirmed: true,
        unknownVersionConfirmed: false,
      }),
    );
    wrapper.unmount();
  });
  it.each([
    ["1.5.0", "1.4.0", true],
    ["1.10.0-dev", "1.9.0", true],
    ["1.4.0-rc.1", "1.4.0", false],
    ["1.4.0+local", "1.4.0", false],
    ["1.9.0", "1.10.0", false],
    [null, "1.4.0", false],
  ])(
    "compares GS %s with %s in the confirmation",
    async (installed, offered, older) => {
      const state = snapshot();
      state.devices[0].version = installed;
      state.devices[0].versionSource = installed ? "version-json" : "unknown";
      state.available[0].version = offered;
      window.cats.firmware.current.mockResolvedValue(state);
      const wrapper = await render();
      wrapper.vm.confirm("ground-station");
      await flushPromises();
      const dialog = document.querySelector('[role="dialog"]');
      expect(
        [...dialog.querySelectorAll(".gs-version-change dd")].map(
          (el) => el.textContent,
        ),
      ).toEqual([installed ?? "Unknown", offered]);
      expect(dialog.textContent.includes("older version")).toBe(older);
      expect(dialog.querySelectorAll(".v-checkbox")).toHaveLength(1);
      if (older)
        expect(dialog.textContent).toContain(`Downgrade to ${offered}`);
      if (older)
        expect(
          wrapper.get('[data-target="ground-station"] .firmware-action').text(),
        ).toBe(`Downgrade to ${offered}`);
      if (installed === null)
        expect(dialog.textContent).toContain("Install anyway");
      expect(wrapper.vm.confirmed).toBe(false);
      wrapper.unmount();
    },
  );
  it("returns directly to the same GS confirmation when a new version needs review", async () => {
    const wrapper = await render();
    wrapper.vm.confirm("ground-station");
    wrapper.vm.safetyConfirmed = true;
    await wrapper.vm.start();
    await flushPromises();
    const state = snapshot();
    state.devices[0].version = "1.5.0";
    useAppStore().setFirmwareSnapshot({
      ...state,
      stage: "review-needed",
      reviewDeviceId: "gs-1",
      message: "The installed version information changed.",
    });
    await flushPromises();
    expect(wrapper.vm.dialog).toBe(true);
    expect(wrapper.vm.safetyConfirmed).toBe(true);
    expect(wrapper.vm.submitLabel).toBe("Downgrade to 1.2.2");
    expect(document.querySelector('[role="dialog"]').textContent).toContain(
      "The installed version information changed.",
    );
    expect(window.cats.firmware.start).toHaveBeenCalledOnce();
    wrapper.unmount();
  });
  it("reviews new GS version information instead of retrying missing approval", async () => {
    const wrapper = await render();
    const state = snapshot();
    state.devices[0].version = state.available[0].version;
    state.devices[0].versionSource = "version-json";
    useAppStore().setFirmwareSnapshot({
      ...state,
      stage: "review-needed",
      reviewDeviceId: "gs-1",
      message: "Review the update before continuing.",
    });
    await flushPromises();
    expect(wrapper.text()).not.toContain("Retry update");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Review update")
      .trigger("click");
    expect(wrapper.vm.dialog).toBe(true);
    expect(wrapper.vm.sameVersion).toBe(true);
    expect(wrapper.vm.unknownVersion).toBe(false);
    expect(wrapper.vm.confirmed).toBe(false);
    wrapper.vm.safetyConfirmed = true;
    expect(wrapper.vm.submitLabel).toBe("Reinstall 1.2.2");
    await wrapper.vm.start();
    expect(window.cats.firmware.start).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: "gs-1", reinstallConfirmed: true }),
    );
    expect(window.cats.firmware.retry).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it("guides just the on-device restart and keeps cancellation available while waiting", async () => {
    const wrapper = await render();
    useAppStore().setFirmwareSnapshot({
      ...snapshot(),
      stage: "gs-restart-needed",
      message: "Automatic restart is unavailable.",
      busy: true,
      cancellable: true,
    });
    await flushPromises();
    expect(wrapper.text()).toContain(
      "Settings → System → Update Firmware → Ground Station",
    );
    expect(wrapper.text()).toContain("automatically");
    expect(wrapper.text()).not.toContain("Start Bootloader");
    useAppStore().firmware.devices[0].version = null;
    await flushPromises();
    expect(wrapper.text()).toContain("Settings → General → Start Bootloader");
    expect(wrapper.text()).not.toContain("let the device restart on its own");
    expect(wrapper.vm.canUpdate("ground-station")).toBe(false);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Cancel")
      .trigger("click");
    expect(window.cats.firmware.cancel).toHaveBeenCalledOnce();
    wrapper.unmount();
  });
  it.each([
    ["gs_usb_busy", "Ground Station is busy", true],
    ["gs_usb_permission_denied", "USB access required", true],
    ["gs_mount_timeout", "Update drive not found", false],
    ["gs_drive_changed", "Update drive changed", false],
    ["gs_image_too_large", "Firmware exceeds Ground Station capacity", false],
  ])("shows an actionable GS failure for %s", async (code, title, retry) => {
    const wrapper = await render();
    useAppStore().setFirmwareSnapshot({
      ...snapshot(),
      stage: "failed",
      failedStage: "awaiting-bootloader",
      canRetry: retry,
      error: { code, message: "USB test" },
    });
    await flushPromises();
    expect(wrapper.text()).toContain(title);
    expect(wrapper.text().includes("Retry update")).toBe(retry);
    expect(wrapper.text()).not.toContain("Settings → System");
    wrapper.unmount();
  });
  it("allows a GS already in recovery without another restart", async () => {
    const state = snapshot();
    Object.assign(state.devices[0], {
      mode: "recovery",
      version: null,
      versionSource: "unknown",
      label: "Ground Station recovery (/Volumes/SAOLA1RBOOT)",
    });
    window.cats.firmware.current.mockResolvedValue(state);
    const wrapper = await render();
    expect(wrapper.vm.canUpdate("ground-station")).toBe(true);
    wrapper.vm.confirm("ground-station");
    await flushPromises();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog.textContent).toContain("SAOLA1RBOOT");
    expect(dialog.textContent).toContain("The update drive is ready.");
    expect(dialog.textContent).not.toContain("Configurator will restart");
    expect(wrapper.vm.confirmed).toBe(false);
    expect(wrapper.vm.submitLabel).toBe("Install anyway");
    wrapper.vm.safetyConfirmed = true;
    expect(wrapper.vm.confirmed).toBe(true);
    wrapper.unmount();
  });
  it("requires explicit safety and unknown-file-version confirmation", async () => {
    const wrapper = await render();
    useAppStore().firmware.devices[0].versionSource = "file-unverified";
    wrapper.vm.confirm("ground-station");
    await wrapper.vm.start();
    expect(window.cats.firmware.start).not.toHaveBeenCalled();
    wrapper.vm.safetyConfirmed = true;
    expect(wrapper.vm.submitLabel).toBe("Install anyway");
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
    expect(wrapper.vm.submitLabel).toBe("Reinstall 1.2.2");
    wrapper.vm.safetyConfirmed = true;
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
  it.each(["application", "recovery"])(
    "blocks a second GS in %s mode even with a previous selection",
    async (mode) => {
      const wrapper = await render();
      const state = snapshot();
      state.devices[0].mode = "application";
      state.devices.push({
        ...state.devices[0],
        id: "gs-2",
        mode,
        notice: "Another Ground Station",
      });
      useAppStore().setFirmwareSnapshot(state);
      await flushPromises();
      const card = wrapper.get('[data-target="ground-station"]');
      expect(card.text()).toContain("Connect only the Ground Station");
      expect(card.get(".firmware-action").element.disabled).toBe(true);
      for (const station of state.devices) {
        wrapper.vm.selected["ground-station"] = station.id;
        wrapper.vm.confirm("ground-station");
        wrapper.vm.safetyConfirmed = true;
        expect(wrapper.vm.confirmed).toBe(false);
        await wrapper.vm.start();
      }
      expect(window.cats.firmware.start).not.toHaveBeenCalled();
      wrapper.unmount();
    },
  );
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
    expect(wrapper.text()).toContain("Connect only the Ground Station");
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
