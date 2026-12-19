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
                    Open in Flights &nearr;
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
      <v-card
        class="flight-log-card"
        :class="{ 'bg-grey-lighten-2': dragover }"
      >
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
            <span class="text-body-2 text-medium-emphasis">
              or drop one .cfl file anywhere in this window
            </span>
          </div>

          <div v-if="session" class="current-log-heading">
            <div>
              <span class="text-caption text-medium-emphasis">Current log</span>
              <strong>{{ session.name }}</strong>
            </div>
            <div class="d-flex flex-wrap ga-2">
              <v-btn color="primary" @click="openCurrentInFlights">
                Open in Flights &nearr;
              </v-btn>
              <v-btn variant="outlined" @click="saveCurrent">Save a copy</v-btn>
              <v-menu location="bottom end">
                <template #activator="{ props }">
                  <v-btn
                    v-bind="props"
                    variant="outlined"
                    append-icon="mdi-chevron-down"
                    :loading="exportButtonLoading"
                    :disabled="exportButtonLoading"
                  >
                    Export
                  </v-btn>
                </template>
                <v-list density="compact" aria-label="Export flight log">
                  <v-list-item
                    title="Export CSV"
                    @click="exportFlightLog('csv')"
                  />
                  <v-list-item
                    title="Export HTML"
                    @click="exportFlightLog('html')"
                  />
                  <v-list-item
                    title="Export RSpro"
                    @click="exportFlightLog('rspro')"
                  />
                </v-list>
              </v-menu>
            </div>
          </div>

          <v-row>
            <v-col>
              <div v-resize="setResizeTimer" ref="flightLogPlotContainer" />
            </v-col>
          </v-row>
        </v-card-text>
      </v-card>
    </v-col>
  </v-row>

  <v-dialog v-model="handoffDialog" persistent max-width="560">
    <v-card>
      <v-card-title>Open in CATS Flights</v-card-title>
      <v-card-text>
        <p>{{ handoffState.message }}</p>
        <p class="text-body-2 text-medium-emphasis mt-3">
          Allow local network access if prompted. The log stays on this computer
          unless you save or share it in Flights.
        </p>
      </v-card-text>
      <v-card-actions class="justify-end">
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
import { mapActions, mapState } from "pinia";
import { useAppStore } from "@/store";
import { makePlots } from "@/modules/plots";
import { CATS_FLIGHTS_ANALYZE_URL } from "@/shared/flights";

export default {
  name: "FlightLogWorkspace",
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
      flightLog: null,
      fileLoading: false,
      exportButtonLoading: false,
      errorString: "",
      dragover: false,
      resizeTimer: null,
      onboardLoading: false,
      onboardLogs: [],
      vegaAttached: false,
      macAccessRequired: null,
      macAccessTimer: null,
      onboardStatus: "Looking for the mounted CATS drive...",
      busyLogId: null,
      deletingLogId: null,
      handoffDialog: false,
      handoffState: {
        status: "waiting",
        message: "Waiting for CATS Flights to receive the log...",
      },
      subscriptions: [],
    };
  },
  computed: {
    ...mapState(useAppStore, ["active", "useImperialUnits"]),
    onboardAvailable() {
      return this.active || (this.browseAttached && this.vegaAttached);
    },
  },
  async mounted() {
    this.subscriptions.push(
      window.cats.flightLog.onOnboardChanged((result) =>
        this.applyOnboardResult(result),
      ),
      window.cats.flightLog.onHandoffState((state) =>
        this.applyHandoffState(state),
      ),
    );
    this.subscriptions.push(
      await getCurrentWindow().onDragDropEvent(({ payload }) => {
        if (payload.type === "over") this.dragover = true;
        if (payload.type === "leave") this.dragover = false;
        if (payload.type === "drop") {
          this.dragover = false;
          const flightLogs = payload.paths.filter((path) =>
            path.toLowerCase().endsWith(".cfl"),
          );
          if (flightLogs.length === 1)
            void this.loadFlightLogPath(flightLogs[0]);
        }
      }),
    );
    const current = await window.cats.flightLog.current();
    if (current) await this.setSession(current);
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
    clearTimeout(this.resizeTimer);
    clearInterval(this.macAccessTimer);
    this.subscriptions.forEach((unsubscribe) => unsubscribe());
  },
  methods: {
    ...mapActions(useAppStore, ["showSuccessSnackbar", "showErrorSnackbar"]),
    async setSession(session) {
      this.session = session;
      this.flightLog = session.flightLog;
      this.errorString = "";
      await this.$nextTick();
      await this.renderPlots();
    },
    async chooseLocalFlightLog() {
      this.fileLoading = true;
      this.errorString = "";
      try {
        const session = await window.cats.flightLog.chooseLocal();
        if (session) await this.setSession(session);
      } catch (error) {
        this.errorString = error.message;
      } finally {
        this.fileLoading = false;
      }
    },
    async loadFlightLogPath(filePath) {
      this.fileLoading = true;
      this.errorString = "";
      this.session = null;
      this.flightLog = null;
      this.$refs.flightLogPlotContainer?.replaceChildren();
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
        await this.setSession(await window.cats.flightLog.openOnboard(log.id));
        await this.openCurrentInFlights();
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        this.busyLogId = null;
      }
    },
    async saveOnboard(log) {
      this.busyLogId = log.id;
      try {
        await this.setSession(await window.cats.flightLog.openOnboard(log.id));
        await this.saveCurrent();
      } catch (error) {
        this.showErrorSnackbar(error.message);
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
    async saveCurrent() {
      if (!this.session) return;
      try {
        const outputPath = await window.cats.flightLog.saveOriginal(
          this.session.id,
        );
        if (outputPath) this.showSuccessSnackbar("Flight log saved!");
        return outputPath;
      } catch (error) {
        this.showErrorSnackbar(error.message);
        return null;
      }
    },
    async openCurrentInFlights() {
      if (!this.session) return;
      this.handoffState = {
        status: "waiting",
        message: "Waiting for CATS Flights to receive the log...",
      };
      this.handoffDialog = true;
      try {
        await window.cats.flightLog.openInFlights(this.session.id);
      } catch (error) {
        this.applyHandoffState({ status: "failed", message: error.message });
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
      const outputPath = await this.saveCurrent();
      if (!outputPath) return;
      await window.cats.flightLog.cancelFlightsHandoff();
      await window.cats.app.openExternal(CATS_FLIGHTS_ANALYZE_URL);
      this.handoffDialog = false;
    },
    async exportFlightLog(format) {
      if (!this.session || this.exportButtonLoading) return;
      const { id } = this.session;
      const { flightLog } = window.cats;
      const actions = {
        csv: () => flightLog.exportCsv(id),
        html: () => flightLog.exportHtml(id, this.useImperialUnits),
        rspro: () => flightLog.exportRspro(id),
      };
      const messages = {
        csv: "Flight log CSVs exported!",
        html: "Flight log HTML plots exported!",
        rspro: "RockSim Pro replay exported!",
      };
      this.exportButtonLoading = true;
      try {
        const outputPath = await actions[format]();
        if (outputPath) this.showSuccessSnackbar(messages[format]);
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        this.exportButtonLoading = false;
      }
    },
    setResizeTimer() {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(this.renderPlots, 250);
    },
    async renderPlots() {
      const element = this.$refs.flightLogPlotContainer;
      if (element && this.flightLog) {
        await makePlots(this.flightLog, element, this.useImperialUnits);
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
    useImperialUnits() {
      if (this.flightLog) void this.renderPlots();
    },
  },
};
</script>

<style scoped>
.flight-log-card {
  min-height: 150px;
  container-type: inline-size;
}

.flight-log-card :deep(.v-card-title) {
  min-height: 56px;
}

.flight-log-error {
  color: rgb(var(--v-theme-error));
}

.onboard-status {
  margin-bottom: 12px;
  color: rgba(var(--v-theme-on-surface), 0.7);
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

@container (width < 640px) {
  .onboard-log {
    grid-template-areas: "content" "append";
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
}
</style>
