<template>
  <v-app-bar
    color="surface"
    :theme="navigationTheme"
    :height="stacked ? 104 : 64"
    :class="{ 'app-bar--compact': compact, 'app-bar--stacked': stacked }"
  >
    <v-app-bar-nav-icon
      v-if="compact"
      id="navigation-toggle"
      aria-label="Toggle navigation"
      aria-controls="app-navigation"
      :aria-expanded="Boolean(navigationOpen)"
      @click="$emit('toggle-navigation')"
    />
    <router-link class="app-brand" to="/" aria-label="CATS Configurator home">
      <img class="app-brand__mark" :src="logoImage" alt="" />
      <span class="app-brand__copy">
        <span class="app-brand__title">
          <strong>CATS</strong>
          <strong class="app-brand__product">Configurator</strong>
        </span>
        <span class="app-brand__tagline">Control &amp; Telemetry Systems</span>
      </span>
    </router-link>

    <v-spacer></v-spacer>
    <div class="app-bar-controls d-flex align-center">
      <v-btn
        aria-label="Refresh serial ports"
        class="mr-2"
        :loading="isFetchingPorts"
        :disabled="active || connectionPending || firmwareBusy"
        icon
        size="small"
        variant="elevated"
        @click="getPorts"
      >
        <v-icon color="primary">mdi-reload</v-icon>
      </v-btn>
      <v-select
        v-model="selectedPort"
        :items="portOptions"
        :disabled="active || connectionPending || firmwareBusy"
        :label="showOtherSerialPorts ? 'Serial port' : 'Vega'"
        :no-data-text="
          showOtherSerialPorts
            ? 'No serial ports available'
            : 'No Vega detected'
        "
        :item-title="portTitle"
        item-value="path"
        class="port-selector"
        variant="solo-filled"
        density="compact"
        hide-details
        return-object
      >
        <template #menu-footer>
          <v-divider />
          <div class="px-2 py-1">
            <v-btn
              block
              size="small"
              variant="text"
              class="justify-start text-none"
              @click="toggleOtherSerialPorts"
            >
              {{
                showOtherSerialPorts
                  ? "Hide other serial ports"
                  : "Show other serial ports"
              }}
            </v-btn>
          </div>
        </template>
      </v-select>
      <v-btn
        v-if="!active"
        color="primary"
        variant="elevated"
        class="ml-2"
        style="width: 120px"
        :loading="connectBtnLoading"
        :disabled="!selectedPort || firmwareBusy"
        @click="connect"
      >
        Connect
      </v-btn>
      <v-btn
        v-else
        color="error"
        variant="elevated"
        class="ml-2"
        style="width: 120px"
        :loading="connectBtnLoading"
        @click="disconnect"
        :disabled="firmwareBusy"
      >
        disconnect
      </v-btn>
    </div>
  </v-app-bar>
</template>

<script>
import { computed } from "vue";
import { mapActions, mapState } from "pinia";
import { useDisplay } from "vuetify";
import { navigationTheme } from "@/plugins/vuetify.js";
import { useAppStore } from "@/store";
import logoImage from "@/assets/logos/logo.svg";
import {
  SERIAL_PORT_POLL_INTERVAL_MS,
  allowManualVegaConnection,
  createVegaPresenceState,
  getAutoConnectCandidate,
  getSerialPortLabel,
  getSerialPortOptions,
  isVegaSerialPort,
  markVegaConnectionAttempt,
  reconcileVegaCandidates,
  suppressVegaAutoConnect,
} from "@/modules/vega-autodetect.js";

export default {
  name: "AppBar",
  setup() {
    const { width } = useDisplay();
    const stacked = computed(() => width.value < 480);
    return { navigationTheme, stacked };
  },
  props: {
    compact: Boolean,
    navigationOpen: Boolean,
  },
  emits: ["toggle-navigation", "usb-access-required"],
  data() {
    return {
      isFetchingPorts: false,
      portScanInFlight: false,
      portScanTimer: null,
      connectionPending: false,
      connectBtnLoading: false,
      selectedPort: null,
      showOtherSerialPorts: false,
      vegaPresence: createVegaPresenceState(),
      subscriptions: [],
      logoImage,
    };
  },
  computed: {
    ...mapState(useAppStore, {
      serialPorts: "serialPorts",
      active: "active",
      firmwareBusy: (store) => store.firmwareBusy || store.appUpdating,
    }),
    portOptions() {
      return getSerialPortOptions(this.serialPorts, this.showOtherSerialPorts);
    },
  },
  watch: {
    active(value) {
      if (value) {
        this.connectionPending = false;
        this.connectBtnLoading = false;
      }
    },
  },
  mounted() {
    this.subscriptions.push(
      window.cats.serial.onError((message) => {
        this.connectionPending = false;
        this.connectBtnLoading = false;
        this.showErrorSnackbar(message);
      }),
      window.cats.serial.onDisconnected(() => {
        this.connectionPending = false;
        this.connectBtnLoading = false;
        this.setActiveState(false);
        const browsingVegaLogs =
          this.$route.path === "/flight-logs" &&
          navigator.userAgent.includes("Macintosh");
        if (!this.firmwareBusy && !browsingVegaLogs) this.$router.push("/");
      }),
    );
    void this.getPorts();
    this.portScanTimer = window.setInterval(
      () => void this.scanPorts(),
      SERIAL_PORT_POLL_INTERVAL_MS,
    );
  },
  beforeUnmount() {
    if (this.portScanTimer !== null) window.clearInterval(this.portScanTimer);
    this.subscriptions.forEach((unsubscribe) => unsubscribe());
  },
  methods: {
    ...mapActions(useAppStore, [
      "setSerialPorts",
      "setActiveState",
      "showErrorSnackbar",
    ]),
    portTitle(port) {
      return getSerialPortLabel(port);
    },
    toggleOtherSerialPorts() {
      this.showOtherSerialPorts = !this.showOtherSerialPorts;
      if (!this.showOtherSerialPorts && !isVegaSerialPort(this.selectedPort)) {
        this.selectedPort = null;
      }
    },
    async getPorts() {
      await this.refreshPorts(true);
    },
    async scanPorts() {
      if (this.active || this.connectionPending || this.firmwareBusy) return;
      await this.refreshPorts(false);
    },
    async refreshPorts(showLoading) {
      if (this.portScanInFlight || this.firmwareBusy) return;
      this.portScanInFlight = true;
      if (showLoading) this.isFetchingPorts = true;
      try {
        const ports = await window.cats.serial.list();
        const selectedPath = this.selectedPort?.path;
        this.setSerialPorts(ports);
        this.selectedPort = selectedPath
          ? (this.portOptions.find(({ path }) => path === selectedPath) ?? null)
          : null;

        const candidates = reconcileVegaCandidates(this.vegaPresence, ports);
        const candidate = getAutoConnectCandidate(
          this.vegaPresence,
          candidates,
        );
        if (
          candidate &&
          !this.active &&
          !this.connectionPending &&
          !this.firmwareBusy
        ) {
          this.selectedPort = candidate.port;
          await this.connect({ automatic: true });
        }
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        if (showLoading) this.isFetchingPorts = false;
        this.portScanInFlight = false;
      }
    },
    async connect({ automatic = false } = {}) {
      if (!this.selectedPort || this.firmwareBusy) return;
      if (isVegaSerialPort(this.selectedPort)) {
        if (!automatic) {
          allowManualVegaConnection(this.vegaPresence, this.selectedPort);
        }
        markVegaConnectionAttempt(this.vegaPresence, this.selectedPort);
      }
      this.connectionPending = true;
      this.connectBtnLoading = true;
      try {
        await window.cats.serial.connect(this.selectedPort.path);
      } catch (error) {
        this.connectionPending = false;
        this.connectBtnLoading = false;
        if (
          error.code === "serial_permission_denied" &&
          isVegaSerialPort(this.selectedPort)
        ) {
          this.$emit("usb-access-required");
        } else {
          this.showErrorSnackbar(error.message);
        }
      }
    },
    async disconnect() {
      if (this.firmwareBusy) return;
      if (isVegaSerialPort(this.selectedPort)) {
        suppressVegaAutoConnect(this.vegaPresence, this.selectedPort);
      }
      this.connectBtnLoading = true;
      try {
        await window.cats.serial.disconnect();
      } catch (error) {
        this.connectBtnLoading = false;
        this.showErrorSnackbar(error.message);
      }
    },
  },
};
</script>

<style scoped>
.app-brand {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  height: 48px;
  margin-inline-start: 20px;
  color: rgb(var(--v-theme-on-surface));
  text-decoration: none;
}

.app-brand__mark {
  display: block;
  height: 48px;
  object-fit: contain;
  object-position: left center;
  width: 48px;
}

.app-brand__copy {
  display: flex;
  flex-direction: column;
  justify-content: center;
  margin-inline-start: 14px;
  font-family: var(--cats-font-display);
}

.app-brand__title {
  display: flex;
  gap: 7px;
  font-size: 27px;
  font-weight: 700;
  line-height: 27px;
  letter-spacing: -1.2px;
}

.app-brand__title strong {
  font-weight: 700;
}

.app-brand__product {
  color: rgb(var(--v-theme-primary));
}

.app-brand__tagline {
  margin-top: 3px;
  font-size: 10.5px;
  font-weight: 400;
  line-height: 11px;
  letter-spacing: -0.16px;
  text-transform: uppercase;
}

.app-bar-controls {
  min-width: 0;
  padding-inline-end: 20px;
}

.port-selector {
  width: 268px;
  min-width: 0;
}

.app-bar--compact .app-brand {
  margin-inline-start: 0;
}

.app-bar--compact .app-bar-controls {
  padding-inline-end: 12px;
}

@media (width < 760px) {
  .v-app-bar:not(.app-bar--stacked) .app-brand__copy {
    display: none;
  }
}

.app-bar--stacked :deep(.v-toolbar__content) {
  flex-wrap: wrap;
}

.app-bar--stacked .app-bar-controls {
  width: 100%;
  padding-inline: 12px;
}

.app-bar--stacked .port-selector {
  flex: 1 1 auto;
}

.v-app-bar.v-theme--dark .v-btn--disabled.bg-primary {
  background-color: #424242 !important;
  color: rgba(255, 255, 255, 0.3) !important;
  opacity: 1;
}

.v-app-bar.v-theme--light {
  box-shadow: inset 0 -1px #dfded9;
}

.v-app-bar.v-theme--light .app-brand__mark {
  filter: brightness(0) opacity(0.9);
}

.v-app-bar.v-theme--light .app-brand__product {
  color: #ed6500;
}

.v-app-bar.v-theme--light .app-brand__tagline {
  color: #54585d;
}

.v-app-bar.v-theme--light .port-selector :deep(.v-field--disabled) {
  opacity: 1;
  background: #f6f7f9;
  color: #565d69;
  box-shadow: inset 0 0 0 1px #e1e3e8;
}

.v-app-bar.v-theme--light
  .port-selector
  :deep(.v-field--disabled .v-field-label) {
  opacity: 1;
}

.v-app-bar.v-theme--light
  .port-selector
  :deep(.v-field--disabled .v-field__overlay) {
  opacity: 0;
}

.v-app-bar.v-theme--light .v-btn--disabled .v-icon {
  color: inherit !important;
}
</style>
