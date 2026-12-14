import { computed, h, ref, watch } from "vue";
import { createVuetify } from "vuetify";
import { aliases, mdi } from "vuetify/iconsets/mdi-svg";
import {
  mdiAlert,
  mdiArrowRight,
  mdiCheckCircle,
  mdiChevronDown,
  mdiChevronUp,
  mdiClose,
  mdiCloseCircle,
  mdiCog,
  mdiDeleteOutline,
  mdiDockLeft,
  mdiFile,
  mdiHelpCircleOutline,
  mdiInformationVariantBoxOutline,
  mdiKeyboardReturn,
  mdiMagnifyMinusOutline,
  mdiMonitor,
  mdiPin,
  mdiPinOff,
  mdiPlus,
  mdiRefresh,
  mdiReload,
  mdiTuneVariant,
  mdiWeatherNight,
  mdiWeatherSunny,
} from "@mdi/js";

// Keep the existing template names while bundling only these SVG paths.
const icons = {
  "mdi-alert": mdiAlert,
  "mdi-arrow-right": mdiArrowRight,
  "mdi-check-circle": mdiCheckCircle,
  "mdi-chevron-down": mdiChevronDown,
  "mdi-chevron-up": mdiChevronUp,
  "mdi-close": mdiClose,
  "mdi-close-circle": mdiCloseCircle,
  "mdi-cog": mdiCog,
  "mdi-delete-outline": mdiDeleteOutline,
  "mdi-dock-left": mdiDockLeft,
  "mdi-file": mdiFile,
  "mdi-help-circle-outline": mdiHelpCircleOutline,
  "mdi-information-variant-box-outline": mdiInformationVariantBoxOutline,
  "mdi-keyboard-return": mdiKeyboardReturn,
  "mdi-magnify-minus-outline": mdiMagnifyMinusOutline,
  "mdi-monitor": mdiMonitor,
  "mdi-pin": mdiPin,
  "mdi-pin-off": mdiPinOff,
  "mdi-plus": mdiPlus,
  "mdi-refresh": mdiRefresh,
  "mdi-reload": mdiReload,
  "mdi-tune-variant": mdiTuneVariant,
  "mdi-weather-night": mdiWeatherNight,
  "mdi-weather-sunny": mdiWeatherSunny,
};

const THEME_KEY = "cats-configurator-theme";
export const themeOptions = [
  { title: "System", value: "system", icon: "mdi-monitor" },
  { title: "Light", value: "light", icon: "mdi-weather-sunny" },
  { title: "Dark", value: "dark", icon: "mdi-weather-night" },
  { title: "Classic", value: "classic", icon: "mdi-dock-left" },
];

function storedTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return themeOptions.some((option) => option.value === saved)
      ? saved
      : "system";
  } catch {
    return "system";
  }
}

export const themePreference = ref(storedTheme());
// Classic uses the light workspace (including plots) with dark navigation.
export const navigationTheme = computed(() =>
  themePreference.value === "classic" ? "dark" : undefined,
);
const workspaceTheme = computed(() =>
  themePreference.value === "classic" ? "light" : themePreference.value,
);

const vuetify = createVuetify({
  icons: {
    defaultSet: "app",
    aliases,
    sets: {
      app: {
        component: (props) =>
          h(mdi.component, { ...props, icon: icons[props.icon] }),
      },
    },
  },
  display: {
    thresholds: {
      xs: 0,
      sm: 600,
      md: 960,
      lg: 1264,
      xl: 1904,
      xxl: 2560,
    },
  },
  theme: {
    defaultTheme: workspaceTheme.value,
    themes: {
      light: {
        colors: {
          background: "#f4f3ef",
          "on-background": "#1b1d20",
          "on-surface": "#1b1d20",
          "surface-light": "#eceae4",
          primary: "#ff9a1e",
          "on-primary": "#202226",
          "accent-text": "#ad4300",
          error: "#d92e42",
          "on-error": "#ffffff",
          info: "#2468a9",
          success: "#2f7d4c",
          warning: "#9a4d00",
        },
      },
      dark: {
        colors: {
          background: "#090a0b",
          "on-background": "#f5f5f4",
          surface: "#111214",
          "on-surface": "#f5f5f4",
          "surface-light": "#1c1e22",
          primary: "#ffa726",
          "on-primary": "#111214",
          "accent-text": "#ffa726",
          error: "#ff766d",
          "on-error": "#111214",
          info: "#79b8ff",
          success: "#8fd694",
          warning: "#ffb74d",
        },
      },
    },
  },
  defaults: {
    VBtn: {
      style: "text-transform: capitalize",
    },
    VSelect: {
      density: "compact",
      variant: "solo",
    },
    VTextField: {
      density: "compact",
      variant: "solo",
    },
  },
});

watch(themePreference, (value) => {
  vuetify.theme.change(workspaceTheme.value);
  try {
    window.localStorage.setItem(THEME_KEY, value);
  } catch {
    // The selection still applies for this session if storage is unavailable.
  }
});

export default vuetify;
