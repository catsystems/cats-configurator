<template>
  <v-navigation-drawer
    id="app-navigation"
    :model-value="modelValue"
    :mobile="compact"
    retain-focus
    order="1"
    width="300"
    color="grey-darken-4"
    theme="catsDark"
    class="navigation-panel pb-4"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <v-alert
      v-if="!active"
      density="compact"
      variant="tonal"
      type="info"
      class="mx-2 mt-2 text-caption"
    >
      Plug in CATS board and connect to activate this area.
    </v-alert>
    <v-alert
      v-if="changedTab"
      density="compact"
      variant="tonal"
      type="warning"
      class="mx-2 mt-2 text-caption"
    >
      <div class="d-flex justify-space-between align-center">
        <div>Unsaved changes.</div>
        <v-btn size="small" variant="text" @click="discard">discard</v-btn>
      </div>
    </v-alert>
    <v-card variant="flat" color="transparent">
      <v-list density="compact" nav>
        <v-list-item
          v-for="item in items"
          :key="item.title"
          :to="item.link"
          :title="item.title"
          color="primary"
          :disabled="
            firmwareBusy || (item.requiresBoard && !active) || !!changedTab
          "
        />
        <v-list-item
          class="flights-link"
          :href="flightsUrl"
          target="_blank"
          rel="noreferrer"
          @click.prevent="openFlights"
        >
          <template #title>
            <span>Flights</span>
            <span class="flights-link__arrow" aria-hidden="true">&nearr;</span>
          </template>
        </v-list-item>
        <v-list-item
          v-if="usbSetupAvailable"
          title="Enable CATS USB access"
          :disabled="firmwareBusy"
          @click="$emit('open-usb-access')"
        />
      </v-list>
    </v-card>
    <UnitSwitch class="unit-switch mb-2" />
  </v-navigation-drawer>
</template>

<script>
import { mapActions, mapState } from "pinia";
import { useAppStore } from "@/store";
import { getConfigs } from "@/services/configService";
import { getEvents } from "@/services/eventService";
import { getTimers } from "@/services/timerService";
import { getLogData } from "@/services/logService";
import { CATS_FLIGHTS_HOME_URL } from "@/shared/flights";
import UnitSwitch from "./UnitSwitch.vue";

export default {
  name: "NavigationPanel",
  components: {
    UnitSwitch,
  },
  props: {
    compact: Boolean,
    items: {
      type: Array,
      default: () => [],
    },
    modelValue: { type: Boolean, default: null },
    usbSetupAvailable: Boolean,
  },
  emits: ["update:modelValue", "open-usb-access"],
  data() {
    return {
      flightsUrl: CATS_FLIGHTS_HOME_URL,
    };
  },
  computed: {
    ...mapState(useAppStore, ["active", "changedTab", "firmwareBusy"]),
  },
  methods: {
    ...mapActions(useAppStore, ["showErrorSnackbar"]),
    async openFlights() {
      try {
        await window.cats.app.openExternal(this.flightsUrl);
      } catch (error) {
        this.showErrorSnackbar(error.message);
      }
    },
    discard() {
      switch (this.changedTab) {
        case "config":
          getConfigs();
          getLogData();
          break;
        case "events":
          getEvents();
          getTimers();
          break;
        case "logs":
          getLogData();
          break;
      }
    },
  },
};
</script>

<style scoped>
.navigation-panel :deep(.v-navigation-drawer__content) {
  display: flex;
  flex-direction: column;
}

.navigation-panel :deep(.v-alert) {
  flex: 0 0 auto;
}

.navigation-panel :deep(.v-alert__content) {
  font-size: 12px;
  line-height: 20px;
}

.navigation-panel :deep(.v-list-item--active) {
  background: rgba(255, 167, 38, 0.3);
}

.navigation-panel :deep(.v-list-item--active .v-list-item__overlay) {
  opacity: 0;
}

.flights-link__arrow {
  margin-inline-start: 3px;
}

.unit-switch {
  margin-top: auto;
}
</style>
