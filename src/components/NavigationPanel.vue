<template>
  <v-navigation-drawer
    id="app-navigation"
    disable-resize-watcher
    :model-value="modelValue"
    :mobile="compact"
    :retain-focus="compact"
    order="1"
    width="300"
    color="surface"
    theme="dark"
    class="navigation-panel pb-4"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <v-alert
      v-if="!active && !groundStationDetected"
      density="compact"
      variant="tonal"
      type="info"
      class="mx-2 mt-2 text-body-small"
    >
      Connect a Vega to use board tools.
    </v-alert>
    <v-alert
      v-if="changedTab"
      class="unsaved-alert mx-2 mt-2 text-body-small"
      density="compact"
      variant="tonal"
      type="warning"
    >
      <div class="d-flex justify-space-between align-center">
        <div>Unsaved changes.</div>
        <v-btn size="small" variant="text" @click="discard">discard</v-btn>
      </div>
    </v-alert>
    <v-card variant="flat" color="transparent">
      <v-list density="compact" nav tabindex="-1">
        <v-list-item
          v-for="item in items"
          :key="item.title"
          :to="item.link"
          :title="item.title"
          color="primary"
          :disabled="isItemDisabled(item)"
          :tabindex="isItemDisabled(item) ? -1 : 0"
          @keydown.enter.exact.prevent="enterPage(item)"
        />
        <v-list-item
          v-if="usbSetupAvailable"
          title="Enable CATS USB Access"
          :disabled="firmwareBusy"
          :tabindex="firmwareBusy ? -1 : 0"
          @click="$emit('open-usb-access', $event.currentTarget)"
        />
      </v-list>
    </v-card>
    <div class="help-shortcuts mx-2 mb-3">
      <v-divider class="mb-2" />
      <v-list-item
        class="open-manual"
        nav
        density="compact"
        min-height="40"
        prepend-icon="mdi-book-open-page-variant"
        prepend-gap="10"
        title="User Manual"
        :to="manual.link"
        :disabled="isItemDisabled(manual)"
        :tabindex="isItemDisabled(manual) ? -1 : 0"
        @click.prevent="enterPage(manual)"
        @keydown.enter.exact.prevent="enterPage(manual)"
      />
      <button
        type="button"
        class="community-toggle"
        aria-controls="community-links"
        :aria-expanded="communityOpen"
        @click="communityOpen = !communityOpen"
      >
        <v-icon icon="mdi-forum-outline" size="20" />
        Community &amp; Support
        <v-icon
          :icon="communityOpen ? 'mdi-chevron-up' : 'mdi-chevron-down'"
          size="20"
          class="ml-auto"
        />
      </button>
      <div id="community-links">
        <CommunityLinks v-if="communityOpen" class="ml-3" />
      </div>
    </div>
    <div class="preferences mx-4 mt-auto">
      <UnitSwitch />
      <v-switch
        v-model="themePreference"
        class="theme-switch"
        label="Dark Mode"
        role="switch"
        true-value="dark"
        false-value="light"
        true-icon="mdi-weather-night"
        false-icon="mdi-weather-sunny"
        color="primary"
        hide-details
        inset
      />
    </div>
  </v-navigation-drawer>
</template>

<script>
import { mapState } from "pinia";
import { useAppStore } from "@/store";
import { themePreference } from "@/plugins/vuetify.js";
import { getConfigs } from "@/services/configService";
import { getEvents } from "@/services/eventService";
import { getTimers } from "@/services/timerService";
import { getLogData } from "@/services/logService";
import CommunityLinks from "./CommunityLinks.vue";
import UnitSwitch from "./UnitSwitch.vue";

export default {
  name: "NavigationPanel",
  components: {
    CommunityLinks,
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
  emits: ["update:modelValue", "open-usb-access", "enter-page"],
  setup() {
    return { themePreference };
  },
  data() {
    return {
      manual: { link: "/manual" },
      communityOpen: false,
    };
  },
  computed: {
    ...mapState(useAppStore, [
      "active",
      "groundStationDetected",
      "changedTab",
      "firmwareBusy",
    ]),
  },
  methods: {
    isItemDisabled(item) {
      return (
        this.firmwareBusy ||
        (item.requiresBoard && !this.active) ||
        (!!this.changedTab && this.$route.path !== item.link)
      );
    },
    enterPage(item) {
      if (!this.isItemDisabled(item)) this.$emit("enter-page", item.link);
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

.navigation-panel :deep(.v-navigation-drawer__content > *) {
  flex: 0 0 auto;
}

.navigation-panel :deep(.v-alert__content) {
  font-size: 12px;
  line-height: 20px;
}

.navigation-panel :deep(.v-list-item--active) {
  background: rgba(var(--v-accent-soft));
  color: rgb(var(--v-theme-accent-text));
  box-shadow: inset 3px 0 rgb(var(--v-theme-primary));
}

.navigation-panel :deep(.v-list-item--active .v-list-item__overlay) {
  opacity: 0;
}

.navigation-panel :deep(.v-list-item--active .v-list-item-title) {
  font-weight: 600;
}

.navigation-panel .unsaved-alert {
  background: rgba(var(--v-accent-soft));
  color: rgb(var(--v-theme-on-surface));
}

.navigation-panel .unsaved-alert :deep(.v-alert__underlay) {
  opacity: 0;
}

.navigation-panel .unsaved-alert :deep(.v-icon) {
  color: rgb(var(--v-theme-warning));
}

.navigation-panel .unsaved-alert .v-btn {
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.help-shortcuts button {
  appearance: none;
  background: transparent;
  border: 0;
  cursor: pointer;
  display: flex;
  gap: 10px;
  align-items: center;
  width: 100%;
  min-height: 40px;
  padding: 6px 8px;
  border-radius: 4px;
  text-align: left;
  font-size: 0.8125rem;
  font-weight: 500;
}

.help-shortcuts button:hover {
  background: rgb(var(--v-theme-surface-light));
}

.preferences :deep(.v-switch__track) {
  opacity: 0.72;
}

.preferences :deep(.v-selection-control--dirty .v-switch__track) {
  background-color: rgb(var(--v-theme-primary));
  opacity: 1;
}

.preferences :deep(.v-switch__thumb) {
  background-color: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.38);
}

.preferences :deep(.v-selection-control--dirty .v-switch__thumb) {
  background-color: rgb(var(--v-theme-on-primary));
  color: rgb(var(--v-theme-primary));
}
</style>
