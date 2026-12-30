import { defineStore } from "pinia";
import { CONFIG_SETTINGS } from "@/modules/settings.js";
import {
  getSerialPortIdentity,
  isGroundStationSerialPort,
} from "@/modules/vega-autodetect.js";

function stationPorts(ports) {
  return JSON.stringify(
    ports
      .filter(isGroundStationSerialPort)
      .map((port) => [port.path, getSerialPortIdentity(port)])
      .sort(),
  );
}

export const useAppStore = defineStore("app", {
  state: () => ({
    serialPorts: [],
    gsConnection: 0,
    scannedGsConnection: 0,
    active: false,
    cliHistory: [],
    preflightReport: null,
    currentBoardProfile: null,
    changedTab: null,
    firmware: null,
    appUpdating: false,
    static: {},
    config: {},
    events: {},
    timers: {},
    logs: {
      rec_speed: {},
      rec_elements: {},
    },
    snackbar: {
      isVisible: false,
      message: "",
      color: "success",
      timeout: 3000,
    },
    useImperialUnits: false,
  }),
  getters: {
    firmwareBusy: (state) => Boolean(state.firmware?.busy),
    groundStationDetected: (state) =>
      state.serialPorts.some(isGroundStationSerialPort),
    isEventsChanged(state) {
      return Object.values(state.events).some((event) => {
        const values = event.actions.flatMap((action) => [
          action.index,
          action.value,
        ]);
        return event.values.join() !== values.join();
      });
    },
    snackbarState: (state) => state.snackbar,
  },
  actions: {
    setFirmwareSnapshot(snapshot, scannedConnection) {
      if (snapshot?.revision < this.firmware?.revision) return;
      if (scannedConnection !== undefined)
        this.scannedGsConnection = scannedConnection;
      // Port polling pauses during installation. Use the port that passed
      // verification once, so a USB rename doesn't trigger another check.
      if (
        snapshot?.stage === "succeeded" &&
        snapshot.revision > (this.firmware?.revision ?? -1) &&
        isGroundStationSerialPort(snapshot.verifiedGsPort)
      ) {
        this.setSerialPorts([
          ...this.serialPorts.filter(
            (port) => !isGroundStationSerialPort(port),
          ),
          snapshot.verifiedGsPort,
        ]);
        this.scannedGsConnection = this.gsConnection;
      }
      this.firmware = snapshot;
    },
    setSerialPorts(ports) {
      // Keep the scan tied to one USB connection, even off the firmware page
      // or when a different station reuses the same port.
      if (
        this.firmware &&
        stationPorts(ports) !== stationPorts(this.serialPorts)
      ) {
        this.gsConnection++;
      }
      this.serialPorts = ports;
    },
    setStaticData({ key, value }) {
      this.static[key] = value;
    },
    setActiveState(value) {
      this.active = Boolean(value);
      if (!this.active) {
        this.cliHistory = [];
        this.preflightReport = null;
        this.currentBoardProfile = null;
      }
    },
    addCliHistory(command) {
      const value = String(command).trim();
      if (!value || this.cliHistory.at(-1) === value) return;
      this.cliHistory.push(value);
    },
    setConfig(payload) {
      if (!payload.key) return;
      const setting = CONFIG_SETTINGS[payload.key];
      const { key, ...data } = payload;
      this.config[key] = {
        ...data,
        name: setting?.name ?? null,
        unit: setting?.unit ?? null,
        section: setting?.section ?? null,
      };
    },
    setEvent({ key, ...event }) {
      if (key) this.events[key] = event;
    },
    setTimer(payload) {
      if (!payload.key) return;
      if (payload.key.includes("duration")) {
        this.timers[payload.key.replace("duration", "active")] = {
          value: Boolean(payload.value),
        };
      }
      const { key, ...timer } = payload;
      this.timers[key] = timer;
    },
    setLog({ key, ...log }) {
      if (key) this.logs[key] = log;
    },
    setChangedTab(tab) {
      this.changedTab = tab;
    },
    setPreflightReport(report) {
      this.preflightReport = report;
    },
    clearPreflightReport() {
      this.preflightReport = null;
    },
    setCurrentBoardProfile(profile) {
      this.currentBoardProfile = profile;
    },
    clearCurrentBoardProfile() {
      this.currentBoardProfile = null;
    },
    addEventAction({ key, action }) {
      this.events[key].actions.push(action);
    },
    editEventAction({ key, action, index }) {
      this.events[key].actions[index] = action;
    },
    removeEventAction({ key, index }) {
      this.events[key].actions.splice(index, 1);
    },
    showSuccessSnackbar(message) {
      this.showSnackbar({ message, color: "success" });
    },
    showErrorSnackbar(message) {
      this.showSnackbar({ message, color: "error" });
    },
    showSnackbar({ message, color = "success", timeout = 3000 }) {
      Object.assign(this.snackbar, {
        isVisible: true,
        message,
        color,
        timeout,
      });
    },
    hideSnackbar() {
      this.snackbar.isVisible = false;
      this.snackbar.message = "";
    },
    toggleUnitSystem() {
      this.useImperialUnits = !this.useImperialUnits;
    },
  },
});
