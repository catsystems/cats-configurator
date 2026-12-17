<template>
  <v-row v-if="onboardAvailable">
    <v-col>
      <v-card class="flight-log-card">
        <v-card-title
          class="d-flex align-center justify-space-between flex-wrap ga-2"
        >
          <span>Onboard logs</span>
          <div class="d-flex flex-wrap ga-2">
            <v-btn
              size="small"
              variant="outlined"
              :loading="onboardLoading"
              @click="refreshOnboard"
            >
              Refresh
            </v-btn>
            <v-btn
              size="small"
              color="primary"
              :loading="onboardLoading"
              @click="chooseOnboardDrive"
            >
              Choose CATS drive
            </v-btn>
          </div>
        </v-card-title>
        <v-card-text>
          <p v-if="onboardStatus" class="onboard-status">{{ onboardStatus }}</p>
          <v-btn
            v-if="macAccessRequired"
            size="small"
            color="primary"
            @click="enableMacAccess"
          >
            {{
              macAccessRequired === "mac-access-upgrade"
                ? "Upgrade Vega log access"
                : "Set up Vega log access"
            }}
          </v-btn>
          <v-list v-if="onboardLogs.length" lines="two">
            <v-list-item
              v-for="log in onboardLogs"
              :key="log.id"
              class="onboard-log"
              :title="log.name"
              :subtitle="formatFileSize(log.size)"
            >
              <template #append>
                <div class="d-flex flex-wrap ga-2 onboard-actions">
                  <v-btn
                    size="small"
                    color="primary"
                    :loading="busyLogId === log.id"
                    :disabled="Boolean(deletingLogId)"
                    @click="viewOnboard(log)"
                  >
                    View locally
                  </v-btn>
                  <v-btn
                    size="small"
                    variant="outlined"
                    :disabled="Boolean(busyLogId || deletingLogId)"
                    @click="openOnboardInFlights(log)"
                  >
                    Open in Flights
                    <v-icon icon="mdi-open-in-new" size="14" class="ms-1" />
                  </v-btn>
                  <v-btn
                    size="small"
                    variant="outlined"
                    :disabled="Boolean(busyLogId || deletingLogId)"
                    @click="saveOnboard(log)"
                  >
                    Save a copy
                  </v-btn>
                  <v-btn
                    size="small"
                    v-if="!log.readOnly"
                    color="error"
                    variant="tonal"
                    :loading="deletingLogId === log.id"
                    :disabled="Boolean(busyLogId)"
                    :aria-label="`Delete ${log.name}`"
                    @click="removeOnboard(log)"
                  >
                    Delete
                  </v-btn>
                </div>
              </template>
            </v-list-item>
          </v-list>
        </v-card-text>
      </v-card>
    </v-col>
  </v-row>

  <v-row>
    <v-col>
      <v-card class="flight-log-card" :class="{ 'flight-log-drop': dragover }">
        <v-card-title>{{
          active ? "Open a Vega flight log (.cfl)" : title
        }}</v-card-title>
        <v-card-text>
          <p v-if="errorString" class="flight-log-error">{{ errorString }}</p>
          <div class="d-flex align-center flex-wrap ga-3 mb-4">
            <v-btn
              color="primary"
              prepend-icon="mdi-file"
              :loading="fileLoading"
              @click="chooseLocalFlightLog"
            >
              Choose flight log
            </v-btn>
            <span class="text-body-medium text-medium-emphasis">
              or drop one .cfl file anywhere in this window
            </span>
          </div>

          <div v-if="session" class="current-log-heading">
            <div>
              <span class="text-body-small text-medium-emphasis"
                >Current log</span
              >
              <strong>{{ session.name }}</strong>
            </div>
            <div class="d-flex flex-wrap ga-2">
              <v-btn
                color="primary"
                @click="openInFlights({ sessionId: session.id })"
              >
                Open in Flights
                <v-icon icon="mdi-open-in-new" size="14" class="ms-1" />
              </v-btn>
              <v-btn
                variant="outlined"
                @click="saveCopy({ sessionId: session.id })"
                >Save a copy</v-btn
              >
              <v-btn
                variant="outlined"
                :loading="exportButtonLoading"
                @click="exportFlightLogCSVs"
              >
                Export CSV
              </v-btn>
              <v-btn
                variant="outlined"
                :loading="exportButtonLoading"
                :disabled="!plotLayout.some((plot) => plot.signalIds.length)"
                @click="exportFlightLogHtml"
              >
                Export HTML
              </v-btn>
            </div>
          </div>

          <dl v-if="session" class="flight-summary" aria-label="Flight summary">
            <div
              v-for="metric in summary"
              :key="metric.label"
              :title="metric.title"
            >
              <dt class="text-medium-emphasis">{{ metric.label }}</dt>
              <dd>
                {{ metric.value }}
                <span v-if="metric.unit" class="text-medium-emphasis">{{
                  metric.unit
                }}</span>
              </dd>
            </div>
          </dl>

          <PlotLayoutEditor
            v-if="session"
            v-model="plotLayout"
            :flight-log="session.flightLog"
          >
            <v-btn
              v-if="plotLayout.length"
              size="small"
              variant="text"
              prepend-icon="mdi-magnify-minus-outline"
              @click="plotViewer?.reset()"
              >Reset zoom</v-btn
            >
          </PlotLayoutEditor>
          <div ref="flightLogPlotContainer" />
        </v-card-text>
      </v-card>
    </v-col>
  </v-row>

  <v-dialog v-model="handoffDialog" persistent max-width="560">
    <v-card>
      <v-card-title>Open in CATS Flights</v-card-title>
      <v-card-text>
        <p v-if="readingHandoff">Reading the onboard flight log…</p>
        <p v-else>{{ handoffState.message }}</p>
        <p class="text-body-medium text-medium-emphasis mt-3">
          Allow local network access if prompted. The log stays on this computer
          unless you save or share it in Flights.
        </p>
      </v-card-text>
      <v-card-actions v-if="!readingHandoff" class="justify-end">
        <v-btn variant="text" @click="cancelHandoff">Cancel</v-btn>
        <v-btn variant="outlined" @click="saveAndOpenManually">
          Save and open manually
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script>
import { getCurrentWindow } from "@tauri-apps/api/window";
import { markRaw } from "vue";
import { useTheme } from "vuetify";
import { mapActions, mapState } from "pinia";
import { useAppStore } from "@/store";
import PlotLayoutEditor from "./PlotLayoutEditor.vue";
import { buildFlightSummary } from "@/modules/flightPlotModel.js";
import { loadPlotLayout } from "@/modules/plotLayout.js";
import { CATS_FLIGHTS_ANALYZE_URL } from "@/shared/flights";

export default {
  name: "FlightLogWorkspace",
  components: { PlotLayoutEditor },
  setup() {
    return { plotTheme: useTheme().global.name };
  },
  props: {
    browseAttached: Boolean,
    title: {
      type: String,
      default: "Flight Log Graphs",
    },
  },
  data() {
    return {
      session: null,
      plotViewer: null,
      plotLayout: loadPlotLayout(),
      fileLoading: false,
      exportButtonLoading: false,
      errorString: "",
      dragover: false,
      onboardLoading: false,
      onboardLogs: [],
      vegaAttached: false,
      macAccessRequired: null,
      macAccessTimer: null,
      onboardStatus: "Looking for the mounted CATS drive...",
      busyLogId: null,
      deletingLogId: null,
      handoffDialog: false,
      readingHandoff: false,
      handoffSource: null,
      handoffState: {
        status: "waiting",
        message: "Waiting for CATS Flights to receive the log...",
      },
      subscriptions: [],
    };
  },
  computed: {
    ...mapState(useAppStore, ["active", "useImperialUnits"]),
    units() {
      return this.useImperialUnits ? "imperial" : "metric";
    },
    summary() {
      return buildFlightSummary(this.session.flightLog, this.units);
    },
    plotOptions() {
      return {
        definitions: this.plotLayout,
        theme: this.plotTheme,
        units: this.units,
      };
    },
    onboardAvailable() {
      return this.active || (this.browseAttached && this.vegaAttached);
    },
  },
  async mounted() {
    let disposed = false;
    this.subscriptions.push(
      () => {
        disposed = true;
      },
      window.cats.flightLog.onOnboardChanged((result) =>
        this.applyOnboardResult(result),
      ),
      window.cats.flightLog.onHandoffState((state) =>
        this.applyHandoffState(state),
      ),
    );
    // Registration spans several IPC calls. A page we already left must
    // never open the same drop and replace the active page's log session.
    const unlisten = await getCurrentWindow().onDragDropEvent(({ payload }) => {
      if (disposed) return;
      if (payload.type === "over") this.dragover = true;
      if (payload.type === "leave") this.dragover = false;
      if (payload.type === "drop") {
        this.dragover = false;
        const flightLogs = payload.paths.filter((path) =>
          path.toLowerCase().endsWith(".cfl"),
        );
        if (flightLogs.length === 1) void this.loadFlightLogPath(flightLogs[0]);
      }
    });
    if (disposed) return unlisten();
    this.subscriptions.push(unlisten);
    const current = await window.cats.flightLog.current();
    if (disposed) return;
    if (current) await this.setSession(current);
    if (disposed) return;
    if (this.browseAttached) {
      this.subscriptions.push(
        window.cats.flightLog.onVegaChanged((attached) => {
          const wasAvailable = this.onboardAvailable;
          this.vegaAttached = attached;
          if (wasAvailable && this.onboardAvailable)
            void this.discoverOnboard();
        }),
      );
      try {
        this.vegaAttached = await window.cats.flightLog.vegaAttached();
      } catch (error) {
        this.showErrorSnackbar(error.message);
      }
    }
    if (this.onboardAvailable && !this.onboardLoading)
      await this.discoverOnboard();
  },
  beforeUnmount() {
    this.plotViewer?.destroy();
    clearInterval(this.macAccessTimer);
    this.subscriptions.forEach((unsubscribe) => unsubscribe());
  },
  methods: {
    ...mapActions(useAppStore, ["showSuccessSnackbar", "showErrorSnackbar"]),
    clearSession() {
      this.plotViewer?.destroy();
      this.plotViewer = null;
      this.session = null;
    },
    async setSession(session) {
      this.clearSession();
      this.session = markRaw(session);
      this.errorString = "";
      try {
        // Production and offline exports use the same self-contained ES module.
        const url = new URL("flight-plots.js", document.baseURI);
        const { createPlotViewer } = import.meta.env.DEV
          ? await import("@/modules/plots.js")
          : await import(/* @vite-ignore */ url.href);
        const container = this.$refs.flightLogPlotContainer;
        if (!container || this.session !== session) return;
        this.plotViewer = markRaw(
          createPlotViewer(container, session.flightLog),
        );
        this.plotViewer.update(this.plotOptions);
      } catch (error) {
        this.errorString = `Could not load flight plots. ${error.message}`;
      }
    },
    async chooseLocalFlightLog() {
      this.fileLoading = true;
      this.errorString = "";
      try {
        const session = await window.cats.flightLog.chooseLocal();
        if (session) await this.setSession(session);
      } catch (error) {
        this.clearSession();
        this.errorString = error.message;
      } finally {
        this.fileLoading = false;
      }
    },
    async loadFlightLogPath(filePath) {
      this.fileLoading = true;
      this.errorString = "";
      this.clearSession();
      try {
        await this.setSession(await window.cats.flightLog.load(filePath));
      } catch (error) {
        this.errorString = error.message;
      } finally {
        this.fileLoading = false;
      }
    },
    async discoverOnboard() {
      this.onboardLoading = true;
      this.onboardStatus = "Looking for onboard flight logs…";
      try {
        this.applyOnboardResult(await window.cats.flightLog.discoverOnboard());
      } catch (error) {
        this.onboardStatus = error.message;
      } finally {
        this.onboardLoading = false;
      }
    },
    async enableMacAccess() {
      try {
        await window.cats.flightLog.enableMacAccess();
        if (this.macAccessTimer === null) {
          this.macAccessTimer = setInterval(() => {
            if (
              this.onboardAvailable &&
              this.macAccessRequired &&
              !this.onboardLoading
            )
              void this.refreshOnboard();
          }, 2000);
        }
      } catch (error) {
        this.showErrorSnackbar(error.message);
      }
    },
    async chooseOnboardDrive() {
      this.onboardLoading = true;
      try {
        this.applyOnboardResult(
          await window.cats.flightLog.chooseOnboardDrive(),
        );
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        this.onboardLoading = false;
      }
    },
    async refreshOnboard() {
      this.onboardLoading = true;
      try {
        this.applyOnboardResult(await window.cats.flightLog.refreshOnboard());
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        this.onboardLoading = false;
      }
    },
    applyOnboardResult(result) {
      if (!result || !this.onboardAvailable) return;
      this.onboardLogs = result.logs ?? [];
      this.macAccessRequired = [
        "mac-access-required",
        "mac-access-upgrade",
      ].includes(result.status)
        ? result.status
        : null;
      if (!this.macAccessRequired) {
        clearInterval(this.macAccessTimer);
        this.macAccessTimer = null;
      }
      const messages = {
        "mac-access-required":
          "Vega log access needs a one-time administrator approval on this Mac.",
        "mac-access-upgrade":
          "Upgrade Vega log access with a one-time administrator approval.",
        cancelled: "CATS drive selection was cancelled.",
        multiple:
          "More than one CATS drive was found. Choose the correct drive.",
        "not-found": "Connect Vega or choose its drive.",
        ready: this.onboardLogs.length
          ? `${this.onboardLogs.length} onboard flight log${this.onboardLogs.length === 1 ? "" : "s"} available.`
          : "No flight logs on this drive.",
        unavailable:
          "The CATS drive is no longer available. Reconnect it and refresh.",
      };
      this.onboardStatus = messages[result.status] ?? "";
    },
    async viewOnboard(log) {
      this.busyLogId = log.id;
      try {
        await this.setSession(await window.cats.flightLog.openOnboard(log.id));
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        this.busyLogId = null;
      }
    },
    async openOnboardInFlights(log) {
      this.busyLogId = log.id;
      try {
        await this.openInFlights({ logId: log.id });
      } finally {
        this.busyLogId = null;
      }
    },
    async saveOnboard(log) {
      this.busyLogId = log.id;
      try {
        await this.saveCopy({ logId: log.id });
      } finally {
        this.busyLogId = null;
      }
    },
    async removeOnboard(log) {
      const confirmed = window.confirm(
        `Permanently delete ${log.name} and its associated stats and configuration files from the Vega?\n\nThis cannot be undone.`,
      );
      if (!confirmed) return;

      this.deletingLogId = log.id;
      try {
        const result = await window.cats.flightLog.removeOnboard(log.id);
        this.applyOnboardResult(result);
        this.showSuccessSnackbar(
          result.removal?.alreadyMissing
            ? `${log.name} was already removed from the Vega. Its stale drive entry has been hidden.`
            : `${log.name} and its associated stats and configuration files were removed from the Vega.`,
        );
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        this.deletingLogId = null;
      }
    },
    async saveCopy(source) {
      try {
        const outputPath = await window.cats.flightLog.saveOriginal(source);
        if (outputPath) this.showSuccessSnackbar("Flight log saved!");
        return outputPath;
      } catch (error) {
        this.showErrorSnackbar(error.message);
        return null;
      }
    },
    async openInFlights(source) {
      this.handoffSource = source;
      // An onboard read must finish before the host has a transfer to cancel.
      this.readingHandoff = Boolean(source.logId);
      this.handoffState = {
        status: "waiting",
        message: "Waiting for CATS Flights to receive the log...",
      };
      this.handoffDialog = true;
      try {
        await window.cats.flightLog.openInFlights(source);
      } catch (error) {
        this.applyHandoffState({ status: "failed", message: error.message });
      } finally {
        this.readingHandoff = false;
      }
    },
    applyHandoffState(state) {
      this.handoffState = state;
      if (state.status === "complete") {
        this.handoffDialog = false;
        this.showSuccessSnackbar(state.message);
      } else if (state.status === "cancelled") {
        this.handoffDialog = false;
      }
    },
    async cancelHandoff() {
      await window.cats.flightLog.cancelFlightsHandoff();
      this.handoffDialog = false;
    },
    async saveAndOpenManually() {
      const outputPath = await this.saveCopy(this.handoffSource);
      if (!outputPath) return;
      await window.cats.flightLog.cancelFlightsHandoff();
      await window.cats.app.openExternal(CATS_FLIGHTS_ANALYZE_URL);
      this.handoffDialog = false;
    },
    async exportFlightLogCSVs() {
      if (!this.session) return;
      this.exportButtonLoading = true;
      try {
        const outputPath = await window.cats.flightLog.exportCsv(
          this.session.id,
        );
        if (outputPath) this.showSuccessSnackbar("Flight log CSVs exported!");
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        this.exportButtonLoading = false;
      }
    },
    async exportFlightLogHtml() {
      if (!this.session) return;
      this.exportButtonLoading = true;
      try {
        const outputPath = await window.cats.flightLog.exportHtml(
          this.session.id,
          this.plotOptions,
        );
        if (outputPath)
          this.showSuccessSnackbar("Flight log HTML plots exported!");
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        this.exportButtonLoading = false;
      }
    },
    formatFileSize(bytes) {
      if (bytes < 1024) return `${bytes} B`;
      const megabytes = bytes / (1024 * 1024);
      if (megabytes >= 1)
        return `${megabytes.toFixed(megabytes < 10 ? 1 : 0)} MB`;
      return `${Math.round(bytes / 1024)} KB`;
    },
  },
  watch: {
    onboardAvailable(value) {
      if (value) {
        if (!this.onboardLoading) void this.discoverOnboard();
      } else {
        this.onboardLogs = [];
        this.macAccessRequired = null;
        clearInterval(this.macAccessTimer);
        this.macAccessTimer = null;
        this.onboardStatus = "Connect a CATS board to browse onboard logs.";
      }
    },
    plotOptions(options) {
      this.plotViewer?.update(options);
    },
  },
};
</script>

<style scoped>
.flight-log-card {
  min-height: 150px;
  container-type: inline-size;
}

.flight-log-drop {
  outline: 2px dashed rgb(var(--v-theme-primary));
  outline-offset: -3px;
}

.flight-log-card :deep(.v-card-title) {
  min-height: 56px;
}

.flight-log-error {
  color: rgb(var(--v-theme-error));
}

.onboard-status {
  margin-bottom: 12px;
  color: rgb(var(--v-theme-muted));
}

.current-log-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 12px 0 18px;
}

.current-log-heading > div:first-child {
  display: grid;
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.flight-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 1px;
  margin-bottom: 16px;
  overflow: hidden;
  border: 1px solid rgb(var(--v-border-color));
  border-radius: 8px;
  background: rgb(var(--v-border-color));
}

.flight-summary > div {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 4px;
  padding: 12px 16px;
  background: rgb(var(--v-theme-surface));
}

.flight-summary dd {
  margin: 0;
  font: 600 1.375rem/1.2 var(--cats-font-display);
  font-variant-numeric: tabular-nums;
}

.flight-summary dt,
.flight-summary span {
  font: 500 0.8125rem/1.3 var(--cats-font-body);
}

@container (width < 820px) {
  .flight-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .flight-summary > div {
    padding: 10px 12px;
  }
}

@container (width < 640px) {
  .onboard-log {
    grid-template-areas: "content" "append";
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
}
</style>
