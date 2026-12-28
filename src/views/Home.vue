<template>
  <v-container fluid>
    <v-row>
      <v-col>
        <v-card class="home-card">
          <v-card-title>Welcome to the CATS Configurator</v-card-title>
          <v-card-text>
            <div
              v-if="groundStationDetected"
              class="d-flex flex-wrap align-center ga-4"
            >
              <span>Ground Station detected via USB</span>
              <v-btn color="primary" to="/firmware"
                >Open Firmware Updates</v-btn
              >
            </div>
            <template v-else>
              <p>Connect your board and get started.</p>
              <p class="mt-2">
                Need help connecting?
                <router-link to="/manual?section=loc-21">
                  Open the connection guide
                </router-link>
              </p>
            </template>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>
    <v-row>
      <v-col>
        <v-card>
          <v-card-title>Help &amp; Community</v-card-title>
          <v-card-text>
            <router-link class="home-manual" to="/manual">
              <v-icon icon="mdi-book-open-page-variant" size="22" />
              User Manual
              <v-icon icon="mdi-chevron-right" size="18" />
            </router-link>
            <v-divider class="mx-2 mt-1 mb-2" />
            <CommunityLinks />
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>
    <FlightLogWorkspace />
  </v-container>
</template>

<script>
import { mapState } from "pinia";
import { useAppStore } from "@/store";
import CommunityLinks from "@/components/CommunityLinks.vue";
import FlightLogWorkspace from "@/components/FlightLogWorkspace.vue";

export default {
  name: "Home",
  computed: mapState(useAppStore, ["groundStationDetected"]),
  components: {
    CommunityLinks,
    FlightLogWorkspace,
  },
};
</script>

<style scoped>
.home-card :deep(.v-card-title) {
  min-height: 56px;
  white-space: normal;
}

.home-manual {
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  color: rgb(var(--v-theme-on-surface));
  font-size: 15px;
  font-weight: 600;
  padding-inline: 6px 8px;
  border-radius: 4px;
}

.home-manual:is(:hover, :focus-visible) {
  background: rgb(var(--v-theme-surface-light));
}
</style>
