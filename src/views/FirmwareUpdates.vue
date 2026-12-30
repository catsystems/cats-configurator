<template>
  <v-container class="firmware-page pa-6">
    <div class="d-flex align-center flex-wrap ga-4 mb-6">
      <h1 class="text-headline-large">Firmware Updates</h1>
      <v-spacer />
      <v-btn
        color="primary"
        :disabled="busy || checkPending || !!changedTab"
        @click="check"
        >Check for updates</v-btn
      >
    </div>

    <v-alert v-if="changedTab" type="warning" variant="tonal" class="mb-4"
      >Save or discard your configurator changes before updating
      firmware.</v-alert
    >
    <v-alert
      v-if="localError"
      type="error"
      variant="tonal"
      class="mb-4"
      role="alert"
      >{{ localError }}</v-alert
    >

    <v-card
      v-if="showStatus"
      ref="status"
      :color="statusColor"
      variant="tonal"
      class="pa-4 mb-6"
      aria-live="polite"
    >
      <div class="d-flex align-center flex-wrap ga-3">
        <strong>{{ statusTitle }}</strong>
        <v-spacer />
        <v-btn v-if="snapshot.cancellable" variant="text" @click="cancel"
          >Cancel</v-btn
        >
        <v-btn
          v-if="snapshot.reviewDeviceId"
          color="primary"
          :disabled="busy || !!changedTab || gsScanStale"
          @click="reviewUpdate"
          >Review update</v-btn
        >
        <v-btn
          v-if="snapshot.canRetry"
          color="primary"
          :disabled="busy || !!changedTab"
          @click="retry"
          >{{
            snapshot.retryConnectionOnly
              ? "Check version again"
              : "Retry update"
          }}</v-btn
        >
      </div>
      <template v-if="snapshot.stage === 'failed'">
        <p class="mt-2" role="alert">{{ snapshot.error?.message }}</p>
        <p v-if="snapshot.message" class="mt-2">{{ snapshot.message }}</p>
      </template>
      <template v-else-if="snapshot.stage === 'gs-restart-needed'">
        <p class="mt-2">{{ snapshot.message }}</p>
        <p class="mt-2">
          On the Ground Station, choose
          <strong>Settings → System → Update Firmware → Ground Station</strong>.
          Leave USB connected. Configurator will copy and verify the firmware
          automatically.
        </p>
        <p v-if="!device('ground-station')?.version" class="mt-2">
          On older models, choose
          <strong>Settings → General → Start Bootloader</strong>.
        </p>
      </template>
      <p v-else-if="snapshot.stage === 'prepared'" class="mt-2">
        {{ snapshot.message }}
      </p>
      <v-btn
        v-if="snapshot.stage === 'prepared'"
        class="mt-4"
        color="primary"
        @click="radioGuideOpen = true"
        >Radio update guide</v-btn
      >
      <v-progress-linear
        v-if="busy"
        class="mt-4"
        color="primary"
        :model-value="snapshot.progress ?? 0"
        :indeterminate="snapshot.progress == null"
      />
      <p v-if="busy && !snapshot.cancellable" class="text-body-small mt-3">
        Keep USB connected and let the device restart on its own. Configurator
        will stay open until this step finishes.
      </p>
    </v-card>

    <v-row>
      <v-col v-for="target in targets" :key="target.id" cols="12" lg="6">
        <v-card class="pa-5 h-100" variant="outlined" :data-target="target.id">
          <h2 class="text-headline-small mb-2">{{ target.name }}</h2>
          <p
            v-if="target.id === 'telemetry'"
            class="text-body-medium text-medium-emphasis mb-5"
          >
            Copy the firmware to the Ground Station’s USB drive, then install it
            on the Ground Station.
          </p>
          <v-alert
            v-if="target.id === 'telemetry' && radioNeedsCompatibilityWarning"
            type="warning"
            variant="tonal"
            class="mb-4"
          >
            Both radios need firmware 1.2.0 or later to update from the Ground
            Station. See the guide if either version is older or unknown.
          </v-alert>
          <p
            v-if="target.id !== 'vega' && devices(target.id).length === 1"
            class="text-body-medium text-medium-emphasis text-break mb-4"
          >
            {{ device(target.id)?.label }}
          </p>
          <v-select
            v-else
            v-model="selected[target.id]"
            :items="devices(target.id)"
            item-title="label"
            item-value="id"
            label="Device"
            :disabled="busy || ambiguousStation(target.id)"
            :no-data-text="
              snapshot?.releasesChecked
                ? target.emptyDevices
                : 'Check for updates to detect devices'
            "
            variant="outlined"
            density="compact"
          />
          <dl class="firmware-versions mb-4">
            <dt>
              {{
                target.id === "telemetry"
                  ? "Radio 1 / Radio 2"
                  : "Installed version"
              }}
            </dt>
            <dd v-if="target.id === 'telemetry'">
              {{ device(target.id)?.telemetryVersions?.[0] ?? "Unknown" }} /
              {{ device(target.id)?.telemetryVersions?.[1] ?? "Unknown" }}
              <span v-if="device(target.id)">· From USB drive</span>
            </dd>
            <dd v-else>
              {{ device(target.id)?.version ?? "Unknown"
              }}<span
                v-if="device(target.id)?.versionSource === 'file-unverified'"
              >
                (unverified)
              </span>
            </dd>
            <dt>Available version</dt>
            <dd>{{ asset(target.id)?.version ?? releaseStatus }}</dd>
          </dl>
          <p v-if="device(target.id)?.notice" class="text-body-medium mb-4">
            {{ device(target.id).notice }}
          </p>
          <p
            v-else-if="target.id === 'ground-station' && gsHint"
            class="text-body-medium mb-4"
          >
            {{ gsHint }}
          </p>
          <v-btn
            color="primary"
            class="firmware-action"
            :variant="
              target.id === 'ground-station' && (gsDowngrade || gsReinstall)
                ? 'tonal'
                : 'elevated'
            "
            :disabled="!canUpdate(target.id)"
            @click="confirm(target.id)"
            >{{ actionLabel(target) }}</v-btn
          >
          <v-btn
            v-if="target.id === 'telemetry'"
            class="mt-3 d-flex text-none"
            variant="text"
            prepend-icon="mdi-help-circle-outline"
            @click="radioGuideOpen = true"
            >Radio update guide</v-btn
          >
          <v-expansion-panels
            v-if="asset(target.id)"
            class="mt-5"
            variant="accordion"
          >
            <v-expansion-panel title="Release notes">
              <v-expansion-panel-text>
                <ReleaseNotes
                  :notes="asset(target.id).notes"
                  :release-url="asset(target.id).releaseUrl"
                  @error="localError = $event"
                />
              </v-expansion-panel-text>
            </v-expansion-panel>
          </v-expansion-panels>
        </v-card>
      </v-col>
    </v-row>

    <v-dialog
      v-model="radioGuideOpen"
      max-width="960"
      scrollable
      aria-labelledby="radio-guide-title"
    >
      <RadioUpdateGuide @close="radioGuideOpen = false" />
    </v-dialog>

    <v-dialog v-model="dialog" max-width="640" :persistent="busy" scrollable>
      <v-card>
        <v-card-title class="px-5 pt-5 pb-0">
          <h2 class="text-headline-small text-wrap">
            {{ confirmationTitle }}
          </h2>
        </v-card-title>
        <v-card-text class="px-5 pt-3 pb-0">
          <template v-if="confirmTarget === 'ground-station'">
            <p
              v-if="
                snapshot?.reviewDeviceId &&
                snapshot.reviewDeviceId === device(confirmTarget)?.id
              "
              class="mb-3 font-weight-medium"
            >
              {{ snapshot.message }}
            </p>
            <p class="mb-3">{{ device(confirmTarget)?.label }}</p>
            <dl class="gs-version-change mb-4">
              <div>
                <dt>Installed</dt>
                <dd>{{ device(confirmTarget)?.version ?? "Unknown" }}</dd>
              </div>
              <div>
                <dt>To install</dt>
                <dd>{{ asset(confirmTarget)?.version }}</dd>
              </div>
            </dl>
            <p v-if="gsDowngrade" class="mb-4 font-weight-medium">
              This will install an older version.
            </p>
            <p v-if="unknownVersion" class="mb-4">
              Configurator can’t verify the installed version. You can still
              install the selected release.
            </p>
          </template>
          <p v-else class="mb-3">
            {{ confirmTarget === "telemetry" ? "Copy firmware" : "Install" }}
            {{ asset(confirmTarget)?.version }}
            {{ confirmTarget === "telemetry" ? "to" : "on" }}
            {{ device(confirmTarget)?.label }}?
          </p>
          <v-checkbox
            v-model="safetyConfirmed"
            :label="
              confirmTarget === 'vega'
                ? 'Deployment charges are disconnected and Vega is safely on the bench.'
                : 'Tracking and recording have stopped, and all Ground Station drive files are closed.'
            "
            hide-details
            class="mb-3"
          />
          <v-checkbox
            v-if="confirmTarget !== 'ground-station' && sameVersion"
            v-model="reinstallConfirmed"
            label="Reinstall this version."
            hide-details
            class="mb-3"
          />
          <v-checkbox
            v-if="needsUnknownConfirmation"
            v-model="unknownConfirmed"
            label="Continue without a verified installed version."
            hide-details
            class="mb-3"
          />
          <p
            v-if="confirmTarget === 'telemetry'"
            class="text-body-medium text-medium-emphasis mb-4"
          >
            Configurator prepares the file only. Safely eject the drive
            afterwards, then open Settings → System → Update Firmware → Radio
            Receivers on the Ground Station. Select the file and confirm
            updating both radios on its screen. Keep the Ground Station powered
            throughout the update.
          </p>
          <p
            v-else-if="device(confirmTarget)?.mode === 'recovery'"
            class="text-body-medium text-medium-emphasis mb-4"
          >
            The update drive is ready. Keep USB connected while Configurator
            copies the firmware and checks the version after restart.
          </p>
          <p
            v-else-if="confirmTarget === 'ground-station'"
            class="text-body-medium text-medium-emphasis mb-4"
          >
            Keep USB connected. Configurator will restart the Ground Station and
            check the installed version. You can cancel until the restart.
          </p>
          <p v-else class="text-body-medium text-medium-emphasis mb-4">
            Keep USB connected. Cancellation is only available before entering
            the bootloader.
          </p>
        </v-card-text>
        <v-card-actions class="justify-end flex-wrap ga-3 px-5 pb-5">
          <v-btn variant="text" @click="dialog = false">Back</v-btn
          ><v-btn color="primary" :disabled="!confirmed" @click="start">{{
            submitLabel
          }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<script>
import { mapActions, mapState } from "pinia";
import { useAppStore } from "@/store";
import ReleaseNotes from "@/components/ReleaseNotes.vue";
import RadioUpdateGuide from "@/components/RadioUpdateGuide.vue";

const failureTitles = {
  checking: "Could not check for updates",
  preparing: "Could not prepare the update",
  downloading: "Could not download firmware",
  validating: "Could not validate the download",
  "awaiting-bootloader": "Could not enter recovery mode",
  "gs-restart-needed": "Ground Station did not restart",
  "waiting-for-vega": "Vega did not reconnect",
  "opening-dfu": "Could not open Vega in recovery mode",
  erasing: "Could not erase Vega firmware",
  programming: "Could not write Vega firmware",
  verifying: "Could not verify firmware",
  copying: "Could not copy Ground Station firmware",
  "staging-telemetry": "Could not copy radio firmware",
  reconnecting: "Could not confirm the installed version",
};

const gsFailureTitles = {
  gs_usb_busy: "Ground Station is busy",
  gs_usb_permission_denied: "USB access required",
  gs_usb_access: "USB access required",
  gs_usb_unavailable: "Ground Station USB unavailable",
  gs_mount_timeout: "Update drive not found",
  gs_image_too_large: "Firmware exceeds Ground Station capacity",
  gs_restart_failed: "Ground Station did not restart",
  gs_drive_changed: "Update drive changed",
};

export default {
  name: "FirmwareUpdates",
  components: { ReleaseNotes, RadioUpdateGuide },
  data: () => ({
    targets: [
      {
        id: "vega",
        name: "Vega",
        emptyDevices: "No Vega found",
      },
      {
        id: "ground-station",
        name: "Ground Station",
        emptyDevices: "No Ground Station found",
      },
      {
        id: "telemetry",
        name: "Ground Station radios",
        emptyDevices: "No Ground Station USB drive found",
      },
    ],
    selected: {},
    localError: "",
    hideSuccessfulCheck: false,
    checkPending: false,
    attemptedGsConnection: null,
    ready: false,
    submittedGsId: null,
    dialog: false,
    radioGuideOpen: false,
    confirmTarget: "vega",
    safetyConfirmed: false,
    reinstallConfirmed: false,
    unknownConfirmed: false,
  }),
  computed: {
    ...mapState(useAppStore, {
      snapshot: "firmware",
      busy: "firmwareBusy",
      changedTab: "changedTab",
      groundStationDetected: "groundStationDetected",
      gsConnection: "gsConnection",
      gsScanStale: (store) => store.gsConnection !== store.scannedGsConnection,
      active: "active",
      appUpdating: "appUpdating",
    }),
    currentDevices() {
      // The native checking snapshot still contains the previous scan.
      if (this.snapshot?.stage === "checking") return [];
      const devices = this.snapshot?.devices ?? [];
      if (!this.gsScanStale) return devices;
      return devices.filter((device) => device.target === "vega");
    },
    autoCheckGs() {
      // A check clears the native retry job. Keep failures, pending reviews
      // and prepared radio files available until the user acts.
      return (
        this.ready &&
        this.groundStationDetected &&
        this.attemptedGsConnection !== this.gsConnection &&
        !this.checkPending &&
        !this.dialog &&
        !this.active &&
        !this.appUpdating &&
        !this.changedTab &&
        !this.busy &&
        this.snapshot?.platformSupported &&
        ((this.snapshot.stage === "idle" && !this.snapshot.releasesChecked) ||
          (this.snapshot.stage === "succeeded" &&
            this.snapshot.releasesChecked &&
            (this.gsScanStale || !this.snapshot.devices.length)))
      );
    },
    showStatus() {
      if (!this.snapshot || this.snapshot.stage === "idle") return false;
      return !(this.hideSuccessfulCheck && this.snapshot.stage === "succeeded");
    },
    statusColor() {
      if (this.snapshot.stage === "failed") return "error";
      if (["gs-restart-needed", "review-needed"].includes(this.snapshot.stage))
        return "info";
      if (this.snapshot.stage === "succeeded") return "success";
      return undefined;
    },
    statusTitle() {
      if (this.snapshot.stage === "failed")
        return (
          gsFailureTitles[this.snapshot.error?.code] ??
          failureTitles[this.snapshot.failedStage] ??
          "Firmware update failed"
        );
      if (this.snapshot.stage === "prepared") return "Radio firmware copied";
      if (this.snapshot.stage === "gs-restart-needed")
        return "Restart from the Ground Station screen";
      return this.snapshot.message;
    },
    confirmationTitle() {
      if (this.confirmTarget === "telemetry")
        return "Prepare Ground Station radio firmware";
      if (this.confirmTarget === "ground-station")
        return this.sameVersion
          ? "Reinstall Ground Station firmware"
          : "Update Ground Station firmware";
      return "Confirm firmware update";
    },
    submitLabel() {
      if (this.confirmTarget === "telemetry") return "Copy file";
      if (this.confirmTarget !== "ground-station") return "Start update";
      const version = this.asset(this.confirmTarget)?.version;
      if (this.unknownVersion)
        return this.sameVersion ? "Reinstall anyway" : "Install anyway";
      if (this.sameVersion) return `Reinstall ${version}`;
      if (this.gsDowngrade) return `Downgrade to ${version}`;
      return `Install ${version}`;
    },
    gsReinstall() {
      const installed = this.device("ground-station")?.version;
      return (
        !!installed &&
        installed.split("+")[0] === this.asset("ground-station")?.version
      );
    },
    gsDowngrade() {
      const installed = this.device("ground-station")?.version;
      const available = this.asset("ground-station")?.version;
      // Offered releases are stable. A prerelease of the same numeric
      // version is older than the stable build, regardless of its suffix.
      return (
        !!installed &&
        !!available &&
        installed
          .split(/[+-]/)[0]
          .localeCompare(available, "en", { numeric: true }) > 0
      );
    },
    gsHint() {
      if (this.busy) return "";
      if (this.gsScanStale && this.groundStationDetected)
        return "The connected Ground Station changed. Select Check for updates to refresh its version.";
      const stations = this.devices("ground-station");
      if (!stations.length)
        return "Connect the Ground Station by USB. No Vega connection is needed. If it doesn’t appear, select Check for updates.";
      if (stations.length > 1)
        return "Connect only the Ground Station you want to update, then select Check for updates.";
      if (this.gsDowngrade)
        return "The installed version is newer than the available release.";
      if (this.gsReinstall)
        return "This version is already installed. You can reinstall it if needed.";
      return "";
    },
    releaseStatus() {
      if (this.snapshot?.stage === "checking") return "Checking…";
      if (this.snapshot?.failedStage === "checking") return "Check failed";
      return this.snapshot?.releasesChecked
        ? "No release found"
        : "Not checked";
    },
    radioNeedsCompatibilityWarning() {
      const versions = this.device("telemetry")?.telemetryVersions;
      return (
        !!versions &&
        !versions.every((version) => this.radioSupportsUpdates(version))
      );
    },
    sameVersion() {
      if (this.confirmTarget === "ground-station") return this.gsReinstall;
      if (this.confirmTarget === "telemetry") {
        return (
          this.device("telemetry")?.telemetryVersions?.some(
            (version) =>
              version?.split("+")[0] === this.asset("telemetry")?.version,
          ) ?? false
        );
      }
      const installed = this.device(this.confirmTarget)?.version;
      return (
        !!installed &&
        installed.split("+")[0] === this.asset(this.confirmTarget)?.version
      );
    },
    unknownVersion() {
      const device = this.device(this.confirmTarget);
      return (
        !device?.version ||
        !["serial", "version-json"].includes(device.versionSource)
      );
    },
    needsUnknownConfirmation() {
      return this.confirmTarget === "vega" && this.unknownVersion;
    },
    confirmed() {
      if (!this.safetyConfirmed || !this.canUpdate(this.confirmTarget))
        return false;
      // For GS firmware the final, explicitly labeled button confirms
      // reinstalling or proceeding with an unknown version in one step.
      if (this.confirmTarget === "ground-station") return true;
      return (
        (!this.sameVersion || this.reinstallConfirmed) &&
        (!this.needsUnknownConfirmation || this.unknownConfirmed)
      );
    },
  },
  watch: {
    gsConnection() {
      if (this.dialog && this.confirmTarget !== "vega") {
        this.dialog = false;
        this.safetyConfirmed = false;
        this.reinstallConfirmed = false;
      }
    },
    autoCheckGs(shouldCheck) {
      if (shouldCheck) this.check();
    },
    "snapshot.stage"(stage) {
      if (!this.busy && this.submittedGsId) {
        if (
          stage === "review-needed" &&
          this.snapshot.reviewDeviceId === this.submittedGsId
        ) {
          this.selected["ground-station"] = this.submittedGsId;
          if (this.canUpdate("ground-station")) this.dialog = true;
        }
        this.submittedGsId = null;
      }
      if (
        ["preparing", "gs-restart-needed", "review-needed", "failed"].includes(
          stage,
        )
      ) {
        this.$nextTick(() =>
          this.$refs.status?.$el.scrollIntoView?.({ block: "nearest" }),
        );
      }
      if (!this.checkPending) return;
      if (stage === "succeeded") {
        this.checkPending = false;
        this.showSuccessSnackbar("Devices and releases checked.");
      } else if (["failed", "cancelled"].includes(stage)) {
        this.checkPending = false;
      }
    },
    currentDevices: {
      immediate: true,
      handler() {
        for (const target of this.targets) {
          const devices = this.devices(target.id);
          if (!devices.some((device) => device.id === this.selected[target.id]))
            this.selected[target.id] =
              devices.length === 1 ? devices[0].id : null;
        }
      },
    },
  },
  async mounted() {
    this.ready = await this.perform(() => window.cats.firmware.current());
  },
  methods: {
    ...mapActions(useAppStore, ["setFirmwareSnapshot", "showSuccessSnackbar"]),
    devices(target) {
      return this.currentDevices.filter((device) => device.target === target);
    },
    device(target) {
      if (this.ambiguousStation(target)) return undefined;
      return this.devices(target).find(
        (device) => device.id === this.selected[target],
      );
    },
    ambiguousStation(target) {
      return target === "ground-station" && this.devices(target).length > 1;
    },
    asset(target) {
      return this.snapshot?.available?.find((asset) => asset.target === target);
    },
    actionLabel(target) {
      if (target.id === "telemetry") return "Copy radio firmware to USB";
      if (target.id === "ground-station") {
        if (this.gsReinstall) return "Reinstall Ground Station";
        if (this.gsDowngrade)
          return `Downgrade to ${this.asset(target.id).version}`;
      }
      return `Update ${target.name}`;
    },
    radioSupportsUpdates(version) {
      // The host validates SemVer. Compare the numeric components first.
      // At exactly 1.2.0 a prerelease is older and build metadata is neutral.
      const match = /^(\d+)\.(\d+)\.(\d+)([-+]|$)/.exec(version);
      if (!match) return false;
      const [, major, minor, patch, suffix] = match;
      if (+major !== 1) return +major > 1;
      if (+minor !== 2) return +minor > 2;
      return +patch > 0 || suffix !== "-";
    },
    canUpdate(target) {
      return (
        !this.busy &&
        !this.checkPending &&
        !this.changedTab &&
        this.snapshot?.platformSupported &&
        !!this.device(target) &&
        !!this.asset(target)
      );
    },
    async perform(action, scannedConnection) {
      this.localError = "";
      try {
        this.setFirmwareSnapshot(await action(), scannedConnection);
        return true;
      } catch (error) {
        this.localError = error.message;
        return false;
      }
    },
    async check() {
      if (this.checkPending || this.busy) return;
      this.attemptedGsConnection = this.gsConnection;
      this.hideSuccessfulCheck = true;
      this.checkPending = true;
      if (
        !(await this.perform(
          () => window.cats.firmware.check(),
          this.attemptedGsConnection,
        )) ||
        !this.busy
      )
        this.checkPending = false;
    },
    cancel() {
      this.hideSuccessfulCheck = false;
      return this.perform(() => window.cats.firmware.cancel());
    },
    retry() {
      this.hideSuccessfulCheck = false;
      return this.perform(() => window.cats.firmware.retry());
    },
    reviewUpdate() {
      this.selected["ground-station"] = this.snapshot.reviewDeviceId;
      if (this.canUpdate("ground-station")) this.confirm("ground-station");
    },
    confirm(target) {
      this.confirmTarget = target;
      this.safetyConfirmed = false;
      this.reinstallConfirmed = false;
      this.unknownConfirmed = false;
      this.dialog = true;
    },
    async start() {
      if (!this.dialog || !this.confirmed) return;
      this.hideSuccessfulCheck = false;
      const gs = this.confirmTarget === "ground-station";
      const request = {
        deviceId: this.device(this.confirmTarget).id,
        assetId: this.asset(this.confirmTarget).id,
        noUnsavedChanges: !this.changedTab,
        safetyConfirmed: this.safetyConfirmed,
        reinstallConfirmed: gs ? this.sameVersion : this.reinstallConfirmed,
        unknownVersionConfirmed: gs
          ? this.unknownVersion
          : this.unknownConfirmed,
      };
      this.submittedGsId = gs ? request.deviceId : null;
      this.dialog = false;
      if (!(await this.perform(() => window.cats.firmware.start(request))))
        this.submittedGsId = null;
    },
  },
};
</script>

<style scoped>
.firmware-page {
  max-width: 1240px;
}
.firmware-versions {
  display: grid;
  grid-template-columns: 150px 1fr;
  gap: 10px 20px;
}
.firmware-versions dt {
  opacity: 0.7;
}
.firmware-versions dd {
  margin: 0;
  font-weight: 600;
}
.gs-version-change {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  padding: 12px 16px;
  background: rgba(var(--v-theme-on-surface), 0.06);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.gs-version-change dt {
  font-size: 0.875rem;
}
.gs-version-change dd {
  margin: 0;
  font-weight: 600;
  font-size: 1.125rem;
}
</style>
