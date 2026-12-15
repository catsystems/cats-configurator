<template>
  <v-container class="firmware-page pa-6">
    <div class="d-flex align-center flex-wrap ga-4 mb-6">
      <h1 class="text-headline-large">Firmware Updates</h1>
      <v-spacer />
      <v-btn color="primary" :disabled="busy || !!changedTab" @click="check"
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
      :color="snapshot.stage === 'failed' ? 'error' : undefined"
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
        <v-card class="pa-5 h-100" variant="outlined">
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
          <v-select
            v-model="selected[target.id]"
            :items="devices(target.id)"
            item-title="label"
            item-value="id"
            label="Device"
            :disabled="busy"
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
          <v-btn
            color="primary"
            :disabled="!canUpdate(target.id)"
            @click="confirm(target.id)"
            >{{
              target.id === "telemetry"
                ? "Copy radio firmware to USB"
                : `Update ${target.name}`
            }}</v-btn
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
            {{
              confirmTarget === "telemetry"
                ? "Prepare Ground Station radio firmware"
                : "Confirm firmware update"
            }}
          </h2>
        </v-card-title>
        <v-card-text class="px-5 pt-3 pb-0">
          <p class="mb-3">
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
                : confirmTarget === 'telemetry'
                  ? 'This is my Ground Station drive. Tracking and recording have stopped, and its files are closed.'
                  : 'Tracking and recording have stopped, and all Ground Station drive files are closed.'
            "
            hide-details
            class="mb-3"
          />
          <v-checkbox
            v-if="sameVersion"
            v-model="reinstallConfirmed"
            label="Reinstall this version."
            hide-details
            class="mb-3"
          />
          <v-checkbox
            v-if="unknownVersion"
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
          <p v-else class="text-body-medium text-medium-emphasis mb-4">
            Keep USB connected. Cancellation is only available before entering
            the bootloader.
          </p>
        </v-card-text>
        <v-card-actions class="justify-end flex-wrap ga-3 px-5 pb-5">
          <v-btn variant="text" @click="dialog = false">Back</v-btn
          ><v-btn color="primary" :disabled="!confirmed" @click="start">{{
            confirmTarget === "telemetry" ? "Copy file" : "Start update"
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
  "waiting-for-vega": "Vega did not reconnect",
  "opening-dfu": "Could not open Vega in recovery mode",
  erasing: "Could not erase Vega firmware",
  programming: "Could not write Vega firmware",
  verifying: "Could not verify firmware",
  copying: "Could not copy Ground Station firmware",
  "staging-telemetry": "Could not copy radio firmware",
  reconnecting: "Could not confirm the installed version",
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
    }),
    showStatus() {
      if (!this.snapshot || this.snapshot.stage === "idle") return false;
      return !(this.hideSuccessfulCheck && this.snapshot.stage === "succeeded");
    },
    statusTitle() {
      if (this.snapshot.stage === "failed")
        return (
          failureTitles[this.snapshot.failedStage] ?? "Firmware update failed"
        );
      if (this.snapshot.stage === "prepared") return "Radio firmware copied";
      return this.snapshot.message;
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
    confirmed() {
      return (
        this.safetyConfirmed &&
        (!this.sameVersion || this.reinstallConfirmed) &&
        (!this.unknownVersion || this.unknownConfirmed) &&
        !this.changedTab
      );
    },
  },
  watch: {
    "snapshot.stage"(stage) {
      if (!this.checkPending) return;
      if (stage === "succeeded") {
        this.checkPending = false;
        this.showSuccessSnackbar("Devices and releases checked.");
      } else if (["failed", "cancelled"].includes(stage)) {
        this.checkPending = false;
      }
    },
    "snapshot.devices": {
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
    await this.perform(() => window.cats.firmware.current());
  },
  methods: {
    ...mapActions(useAppStore, ["setFirmwareSnapshot", "showSuccessSnackbar"]),
    devices(target) {
      return (
        this.snapshot?.devices?.filter((device) => device.target === target) ??
        []
      );
    },
    device(target) {
      return this.devices(target).find(
        (device) => device.id === this.selected[target],
      );
    },
    asset(target) {
      return this.snapshot?.available?.find((asset) => asset.target === target);
    },
    radioSupportsUpdates(version) {
      const parts = version?.split("+")[0].split(".").map(Number);
      if (parts?.length !== 3 || parts.some((part) => !Number.isInteger(part)))
        return false;
      const [major, minor] = parts;
      return major > 1 || (major === 1 && minor >= 2);
    },
    canUpdate(target) {
      return (
        !this.busy &&
        !this.changedTab &&
        this.snapshot?.platformSupported &&
        !!this.device(target) &&
        !!this.asset(target)
      );
    },
    async perform(action) {
      this.localError = "";
      try {
        this.setFirmwareSnapshot(await action());
        return true;
      } catch (error) {
        this.localError = error.message;
        return false;
      }
    },
    async check() {
      this.hideSuccessfulCheck = true;
      this.checkPending = true;
      if (!(await this.perform(() => window.cats.firmware.check())))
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
    confirm(target) {
      this.confirmTarget = target;
      this.safetyConfirmed = false;
      this.reinstallConfirmed = false;
      this.unknownConfirmed = false;
      this.dialog = true;
    },
    async start() {
      if (!this.confirmed || !this.canUpdate(this.confirmTarget)) return;
      this.hideSuccessfulCheck = false;
      const request = {
        deviceId: this.device(this.confirmTarget).id,
        assetId: this.asset(this.confirmTarget).id,
        noUnsavedChanges: !this.changedTab,
        safetyConfirmed: this.safetyConfirmed,
        reinstallConfirmed: this.reinstallConfirmed,
        unknownVersionConfirmed: this.unknownConfirmed,
      };
      this.dialog = false;
      await this.perform(() => window.cats.firmware.start(request));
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
</style>
