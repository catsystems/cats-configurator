<template>
  <v-app>
    <AppBar
      :compact="compact"
      :navigation-open="navigationOpen"
      @toggle-navigation="navigationOpen = !navigationOpen"
      @usb-access-required="openUsbAccess"
    />
    <NavPanel
      v-model="navigationOpen"
      :compact="compact"
      :items="navItems"
      :usb-setup-available="Boolean(usbSetup && !usbSetup.installed)"
      @enter-page="enterPage"
      @open-usb-access="openUsbAccess"
    />
    <UsbAccessDialog
      v-if="usbSetup"
      v-model="usbAccessOpen"
      :setup="usbSetup"
      @after-leave="restoreUsbFocus"
      @installed="usbSetup.installed = true"
    />
    <Snackbar />
    <AppFooter />
    <LinkPreview />

    <v-main ref="page" tabindex="-1" @click="rememberDialogOpener">
      <router-view />
    </v-main>
  </v-app>
</template>

<script>
import { mapActions, mapState } from "pinia";
import { useDisplay } from "vuetify";
import { useAppStore } from "@/store";
import AppBar from "@/components/AppBar.vue";
import NavPanel from "@/components/NavigationPanel.vue";
import Snackbar from "@/components/Snackbar.vue";
import AppFooter from "@/components/Footer.vue";
import LinkPreview from "@/components/LinkPreview.vue";
import UsbAccessDialog from "@/components/UsbAccessDialog.vue";

export default {
  name: "App",
  components: {
    AppBar,
    NavPanel,
    Snackbar,
    AppFooter,
    LinkPreview,
    UsbAccessDialog,
  },
  setup() {
    const { mobile: compact } = useDisplay({ mobileBreakpoint: 1100 });
    return { compact };
  },
  data() {
    return {
      navigationOpen: !this.compact,
      dialogOpeners: new WeakMap(),
      usbAccessOpen: false,
      usbAccessOpener: null,
      usbSetup: null,
      subscriptions: [],
      navItems: [
        {
          title: "Configuration",
          link: "/config",
          requiresBoard: true,
        },
        {
          title: "Events & Timers",
          link: "/events",
          requiresBoard: true,
        },
        { title: "Profiles", link: "/profiles", requiresBoard: true },
        { title: "Preflight", link: "/preflight", requiresBoard: true },
        { title: "CLI", link: "/cli", requiresBoard: true },
        { title: "Flight Logs", link: "/flight-logs", requiresBoard: false },
        { title: "Firmware Updates", link: "/firmware", requiresBoard: false },
      ],
    };
  },
  mounted() {
    // Selects can close their menus before Escape bubbles up to the document.
    document.addEventListener("keydown", this.onEscape, true);
    if (this.$route.path !== "/" && this.$route.path !== "/manual")
      this.$router.push("/");

    this.subscriptions.push(
      window.cats.firmware.onState((snapshot) => {
        this.setFirmwareSnapshot(snapshot);
        if (snapshot.error?.code === "gs_usb_permission_denied")
          this.openUsbAccess();
      }),
      window.cats.app.onAlert((text) => window.alert(text)),
      window.cats.board.onStaticData((data) => this.setStaticData(data)),
      window.cats.board.onActive((value) => {
        const wasActive = this.active;
        this.setActiveState(value);
        if (this.firmwareBusy) return;
        if (value && !wasActive) {
          const showingRecovery =
            this.$route.name === "Firmware Updates" && this.firmware?.canRetry;
          const browsingVegaLogs =
            this.$route.path === "/flight-logs" &&
            navigator.userAgent.includes("Macintosh");
          if (
            this.$route.name !== "Config" &&
            this.$route.path !== "/manual" &&
            !showingRecovery &&
            !browsingVegaLogs
          )
            this.$router.push("/config");
        } else if (!value && wasActive) {
          this.setChangedTab(null);
          void window.cats.flightLog.clearOnboard();
          if (this.$route.meta.requiresBoard) this.$router.push("/");
        }
      }),
      window.cats.board.onConfig((payload) => {
        const configs = Array.isArray(payload) ? payload : [payload];
        configs.forEach((config) => {
          if (config.type === "EVENT") this.setEvent(config);
          else if (config.key.includes("timer")) this.setTimer(config);
          else if (config.key.includes("rec_")) this.setLog(config);
          else this.setConfig(config);
        });
      }),
      window.cats.board.onConfigSaved(() => {
        this.clearPreflightReport();
        this.clearCurrentBoardProfile();
        this.showSuccessSnackbar("Settings saved.");
      }),
    );
    void window.cats.app
      .usbAccessStatus()
      .then((setup) => {
        this.usbSetup = setup;
      })
      .catch((error) => this.showErrorSnackbar(error.message));
    void window.cats.firmware
      .current()
      .then(this.setFirmwareSnapshot)
      .catch((error) => this.showErrorSnackbar(error.message));
  },
  beforeUnmount() {
    document.removeEventListener("keydown", this.onEscape, true);
    this.subscriptions.forEach((unsubscribe) => unsubscribe());
  },
  computed: {
    ...mapState(useAppStore, ["active", "firmware", "firmwareBusy"]),
  },
  watch: {
    compact(compact) {
      // A tiling compositor can resize the window after focus enters the sidebar.
      this.navigationOpen =
        !compact || Boolean(document.activeElement?.closest("#app-navigation"));
    },
  },
  methods: {
    openUsbAccess(opener = null) {
      this.usbAccessOpener = opener;
      if (this.compact) this.navigationOpen = false;
      this.usbAccessOpen = true;
    },
    restoreUsbFocus() {
      const opener = this.usbAccessOpener;
      this.usbAccessOpener = null;
      if (!opener) return;
      if (this.compact) document.getElementById("navigation-toggle")?.focus();
      else if (opener.isConnected) opener.focus();
      else this.focusNavigation();
    },
    async enterPage(path) {
      // Selecting the manual again clears a deep link to the connection guide.
      const current =
        path === "/manual" ? this.$route.fullPath : this.$route.path;
      if (current !== path) {
        const failure = await this.$router.push(path);
        if (failure) return;
      }
      if (this.compact) this.navigationOpen = false;
      await this.$nextTick();
      window.scrollTo(0, 0);
      const page = this.$refs.page.$el;
      const firstControl = () =>
        Array.from(
          page.querySelectorAll("input, textarea, select, button, a[href]"),
        ).find(
          (el) =>
            el.tabIndex >= 0 &&
            !el.disabled &&
            !el.closest("[inert], .actions-bar") &&
            el.getClientRects().length,
        );
      const first = firstControl();
      if (first) {
        first.focus();
        return;
      }

      // Async views may render their controls after navigation. WebKit can
      // move focus without firing blur, so stop observing before handing it off.
      page.focus();
      if (document.activeElement !== page) return;
      const observer = new MutationObserver(() => {
        if (document.activeElement !== page) return observer.disconnect();
        const control = firstControl();
        if (control) {
          observer.disconnect();
          control.focus();
        }
      });
      page.addEventListener("blur", () => observer.disconnect(), {
        once: true,
      });
      observer.observe(page, {
        childList: true,
        subtree: true,
        attributeFilter: ["disabled", "tabindex"],
      });
    },
    async rememberDialogOpener({ target }) {
      const button = target.closest("button");
      if (!button) return;
      await this.$nextTick();
      const dialog = document.querySelector(".v-dialog.v-overlay--active");
      if (dialog) this.dialogOpeners.set(dialog, button);
    },
    async onEscape(event) {
      if (
        event.key !== "Escape" ||
        event.repeat ||
        event.defaultPrevented ||
        event.isComposing ||
        event.target.closest?.(".history-dialog")
      ) {
        return;
      }

      const menu = document.querySelector(".v-menu.v-overlay--active");
      const overlay =
        menu ?? document.querySelector(".v-dialog.v-overlay--active");
      if (overlay) {
        // Vuetify skips focus return for nested selects and dialogs opened via v-model.
        const opener = menu
          ? document.querySelector(
              '.v-dialog input[role="combobox"][aria-expanded="true"]',
            )
          : this.dialogOpeners.get(overlay);
        if (opener) {
          requestAnimationFrame(() => {
            if (!overlay.classList.contains("v-overlay--active"))
              opener.focus();
          });
        }
        return;
      }

      if (this.compact && this.navigationOpen) {
        this.navigationOpen = false;
        document.getElementById("navigation-toggle")?.focus();
        return;
      }
      // A dismissed dialog without an activator can leave focus on the body.
      if (
        event.target !== document.body &&
        !this.$refs.page.$el.contains(event.target)
      ) {
        return;
      }
      if (event.target.closest?.(".user-manual")) {
        // Let the reader dismiss search or contents before leaving the page.
        await new Promise(requestAnimationFrame);
        if (event.defaultPrevented) return;
      }
      await this.focusNavigation();
    },
    async focusNavigation() {
      // Home has no matching link in the drawer.
      const navigation = document.getElementById("app-navigation");
      const link =
        navigation?.querySelector('[aria-current="page"][tabindex="0"]') ??
        navigation?.querySelector('a[tabindex="0"]');
      if (!link) return;
      if (this.compact) {
        this.navigationOpen = true;
        await this.$nextTick();
      }
      link.focus();
    },
    ...mapActions(useAppStore, [
      "setFirmwareSnapshot",
      "setStaticData",
      "setActiveState",
      "setChangedTab",
      "setConfig",
      "setEvent",
      "setTimer",
      "setLog",
      "clearPreflightReport",
      "clearCurrentBoardProfile",
      "showSuccessSnackbar",
      "showErrorSnackbar",
    ]),
  },
};
</script>
