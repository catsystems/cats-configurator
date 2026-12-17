<template>
  <v-container fluid class="manual-view" @keydown.esc="clearNavigation">
    <v-card class="user-manual">
      <header class="manual-header">
        <h2 class="manual-title-bar text-title-large">
          <v-icon
            v-if="!compact"
            color="accent-text"
            :icon="[mdiBookOpenPageVariant]"
            size="24"
          />
          User Manual
        </h2>
        <template v-if="edition">
          <v-btn
            aria-label="Contents"
            title="Contents"
            :variant="contentsOpen ? 'tonal' : 'outlined'"
            class="text-none manual-contents-toggle"
            :aria-expanded="contentsOpen"
            :aria-controls="contentsOpen ? 'manual-contents' : undefined"
            :icon="narrow"
            @click="toggleContents"
          >
            <v-icon :icon="[mdiFormatListBulleted]" :start="!narrow" />
            <span v-if="!narrow">Contents</span>
          </v-btn>
          <div class="manual-tools" role="search" aria-label="Find in manual">
            <v-text-field
              ref="search"
              v-model="query"
              aria-label="Search manual"
              placeholder="Search manual"
              class="manual-search"
              variant="outlined"
              density="compact"
              clearable
              hide-details
              :prepend-inner-icon="[mdiMagnify]"
              @keydown="onSearchKey"
            />
            <span
              class="manual-count text-body-small text-medium-emphasis"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              <template v-if="query?.trim()">{{
                matchCount ? matchIndex + 1 + " of " + matchCount : "No matches"
              }}</template>
            </span>
            <v-btn
              size="small"
              variant="text"
              icon="mdi-chevron-up"
              aria-label="Previous match"
              title="Previous match (Shift+Enter)"
              :disabled="matchCount < 2"
              @click="moveMatch(-1)"
            />
            <v-btn
              size="small"
              variant="text"
              icon="mdi-chevron-down"
              aria-label="Next match"
              title="Next match (Enter)"
              :disabled="matchCount < 2"
              @click="moveMatch(1)"
            />
          </div>
        </template>
        <v-menu
          v-if="edition"
          v-model="updatesOpen"
          location="bottom end"
          :close-on-content-click="false"
        >
          <template #activator="{ props }">
            <v-btn
              v-bind="props"
              aria-label="Manual updates"
              variant="text"
              size="small"
              color="success"
              class="text-none"
              :prepend-icon="[mdiCheckCircleOutline]"
              append-icon="mdi-chevron-down"
              >{{ compact ? "Offline" : "Available offline" }}</v-btn
            >
          </template>
          <v-card width="310" max-width="100%" class="pa-4">
            <strong>Saved on this device</strong>
            <p class="text-body-small mt-1">{{ edition }} edition</p>
            <p v-if="status" class="mt-2" role="status">{{ status }}</p>
            <v-btn
              variant="tonal"
              class="mt-3 text-none"
              prepend-icon="mdi-refresh"
              :loading="checking"
              @click="checkUpdate"
              >Check for updates</v-btn
            >
          </v-card>
        </v-menu>
      </header>
      <div v-if="matchCount" class="manual-preview">
        <button
          type="button"
          class="current-match"
          title="Jump to this match"
          @click="showMatch"
        >
          <ManualMatch :snippet="finder.preview(matchIndex)" />
        </button>
        <v-menu
          v-if="matchCount > 1"
          v-model="matchesOpen"
          location="bottom end"
          width="540"
          max-width="calc(100vw - 32px)"
          @after-enter="
            $refs.matchList?.scrollToIndex(Math.max(0, matchIndex - 1))
          "
        >
          <template #activator="{ props }">
            <v-btn
              v-bind="props"
              aria-label="All matches"
              title="All matches"
              size="small"
              class="text-none"
              variant="text"
              :icon="narrow"
            >
              <v-icon :icon="[mdiFormatListNumbered]" :start="!narrow" />
              <span v-if="!narrow">All matches</span>
            </v-btn>
          </template>
          <v-card class="manual-results">
            <v-virtual-scroll
              ref="matchList"
              :height="Math.min(4, matchCount) * 80"
              :items="matchNumbers"
              :item-height="80"
            >
              <template #default="{ item }">
                <button
                  type="button"
                  class="match-option"
                  role="menuitem"
                  :aria-posinset="item + 1"
                  :aria-setsize="matchCount"
                  :aria-current="item === matchIndex"
                  @click="selectMatch(item)"
                >
                  <span class="text-body-small text-medium-emphasis">{{
                    item + 1
                  }}</span>
                  <ManualMatch :snippet="finder.preview(item)" />
                </button>
              </template>
            </v-virtual-scroll>
          </v-card>
        </v-menu>
      </div>
      <v-divider />
      <v-alert
        v-if="loadError"
        type="error"
        variant="tonal"
        class="ma-4"
        role="alert"
      >
        {{ loadError }}
      </v-alert>
      <v-progress-linear
        v-else-if="!edition"
        indeterminate
        aria-label="Loading manual"
      />
      <div class="manual-body" :class="{ 'flex-column': compact }">
        <ManualContents
          v-if="contentsOpen"
          :chapters="chapters"
          :stacked="compact"
          @select="goTo"
        />
        <div
          ref="article"
          class="manual-article"
          role="region"
          aria-label="Manual text"
          tabindex="0"
          :style="{ fontSize: fontSize + 'px' }"
          @click="onArticleClick"
        />
      </div>
      <v-divider />
      <footer v-if="edition" class="manual-footer">
        <span class="text-body-small text-medium-emphasis"
          >Edition · {{ edition }}</span
        >
        <v-spacer />
        <v-btn
          size="small"
          variant="text"
          :icon="[mdiFormatFontSizeDecrease]"
          aria-label="Decrease text size"
          :disabled="fontSize <= 14"
          @click="fontSize -= 2"
        />
        <v-btn
          size="small"
          variant="text"
          :icon="[mdiFormatFontSizeIncrease]"
          aria-label="Increase text size"
          :disabled="fontSize >= 24"
          @click="fontSize += 2"
        />
      </footer>
    </v-card>

    <v-dialog
      v-model="imageOpen"
      fullscreen
      aria-label="Enlarged manual image"
      @after-leave="image?.closest('button')?.focus()"
    >
      <v-card v-if="image" class="manual-zoom">
        <div class="d-flex align-center ga-2 px-4 py-2">
          <span class="text-truncate">{{ image.alt }}</span>
          <v-spacer />
          <v-btn variant="text" class="text-none" @click="fullSize = !fullSize">
            {{ fullSize ? "Fit to window" : "Actual size" }}
          </v-btn>
          <v-btn
            aria-label="Close image"
            variant="text"
            icon="mdi-close"
            @click="imageOpen = false"
          />
        </div>
        <div class="image-view" :class="{ 'full-size': fullSize }" tabindex="0">
          <img
            :src="image.src"
            :alt="image.alt"
            @click="fullSize = !fullSize"
          />
        </div>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<script>
import { markRaw } from "vue";
import { useDisplay } from "vuetify";
import {
  mdiBookOpenPageVariant,
  mdiCheckCircleOutline,
  mdiFormatFontSizeDecrease,
  mdiFormatFontSizeIncrease,
  mdiFormatListBulleted,
  mdiFormatListNumbered,
  mdiMagnify,
} from "@mdi/js";
import ManualContents from "@/components/ManualContents.vue";
import ManualMatch from "@/components/ManualMatch.vue";
import { checkManualUpdate, loadManual } from "@/modules/userManual.js";
import { createManualSearch } from "@/modules/manualSearch.js";

export default {
  name: "UserManual",
  components: { ManualMatch, ManualContents },
  props: {
    section: { type: String, default: "" },
  },
  setup() {
    const { mobile: compact, width } = useDisplay({ mobileBreakpoint: 760 });
    return {
      width,
      compact,
      mdiBookOpenPageVariant,
      mdiCheckCircleOutline,
      mdiFormatFontSizeDecrease,
      mdiFormatFontSizeIncrease,
      mdiFormatListBulleted,
      mdiFormatListNumbered,
      mdiMagnify,
    };
  },
  data() {
    return {
      manual: null,
      finder: null,
      chapters: [],
      matchCount: 0,
      matchIndex: 0,
      matchesOpen: false,
      edition: "",
      revision: "",
      loadError: "",
      query: "",
      contentsOpen: false,
      updatesOpen: false,
      checking: false,
      status: "",
      fontSize: 16,
      imageOpen: false,
      image: null,
      fullSize: false,
    };
  },
  computed: {
    matchNumbers() {
      return Array.from({ length: this.matchCount }, (_, index) => index);
    },
    narrow() {
      return this.width < 540;
    },
  },
  watch: {
    query(value) {
      if (!this.finder) return;
      this.matchesOpen = false;
      this.matchCount = this.finder.find(value ?? "");
      this.matchIndex = 0;
      if (this.matchCount) this.showMatch();
    },
    section(id) {
      if (id) this.jumpToId(id);
      else this.$refs.article.scrollTop = 0;
    },
  },
  async mounted() {
    document.addEventListener("keydown", this.focusSearch);
    try {
      const manual = await loadManual();
      if (!this.$refs.article) {
        manual.release();
        return;
      }
      this.manual = markRaw(manual);
      this.edition = manual.edition;
      this.revision = manual.revision;
      const { article } = manual;
      this.chapters = markRaw(
        Array.from(article.querySelectorAll("h2,h3,h4,h5"), (target, id) => ({
          id,
          target,
          depth: Number(target.tagName[1]),
          text: target.textContent.trim(),
        })),
      );
      const images = article.querySelectorAll("img");
      for (const img of images) {
        if (img.closest("a")) continue;
        if (!img.alt) {
          img.alt =
            img
              .closest("figure")
              ?.querySelector("figcaption")
              ?.textContent.trim() || "Manual image";
        }
        const button = document.createElement("button");
        button.type = "button";
        button.className = "manual-image";
        button.setAttribute("aria-label", "Enlarge " + img.alt);
        img.replaceWith(button);
        button.append(img);
      }
      this.$refs.article.replaceChildren(article);

      this.finder = markRaw(createManualSearch(article));
      if (this.section) this.jumpToId(this.section);
    } catch (error) {
      this.loadError = error.message;
    }
  },
  beforeUnmount() {
    document.removeEventListener("keydown", this.focusSearch);
    for (const clip of this.manual?.article.querySelectorAll("audio") ?? []) {
      if (!clip.paused) clip.pause();
    }
    this.manual?.release();
  },
  methods: {
    async checkUpdate() {
      if (this.checking) return;
      this.checking = true;
      this.status = "";
      try {
        const { revision } = await checkManualUpdate();
        this.status =
          revision !== this.revision
            ? "New edition saved. Reopen the manual to read it."
            : "Your manual is up to date.";
      } catch {
        this.status =
          "Couldn’t check for updates. Your saved manual is still available.";
      } finally {
        this.checking = false;
      }
    },
    toggleContents() {
      this.contentsOpen = !this.contentsOpen;
    },
    focusSearch(event) {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "f" ||
        event.isComposing ||
        event.defaultPrevented ||
        this.imageOpen ||
        this.updatesOpen ||
        document.querySelector(".v-overlay--active")
      )
        return;
      event.preventDefault();
      this.$refs.search?.focus();
      this.$refs.search?.select();
    },
    clearNavigation(event) {
      if (
        event.isComposing ||
        this.imageOpen ||
        this.updatesOpen ||
        this.matchesOpen ||
        (!this.query && !this.contentsOpen)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (this.query) this.query = "";
      else this.contentsOpen = false;
      this.$refs.search?.focus();
    },
    onSearchKey(event) {
      if (!this.matchCount || event.isComposing || event.keyCode === 229)
        return;
      if (!["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
      event.preventDefault();
      const previous =
        event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey);
      this.moveMatch(previous ? -1 : 1);
    },
    moveMatch(step) {
      this.matchIndex =
        (this.matchIndex + step + this.matchCount) % this.matchCount;
      this.showMatch();
    },
    selectMatch(index) {
      this.matchesOpen = false;
      this.matchIndex = index;
      this.$refs.search?.focus();
      this.showMatch();
    },
    async showMatch() {
      const match = this.finder.show(this.matchIndex);
      await this.$nextTick();
      if (match?.isConnected)
        match.scrollIntoView({ block: "center", inline: "nearest" });
    },
    onArticleClick(event) {
      const link = event.target.closest("a");
      const href = link?.getAttribute("href");
      if (href?.startsWith("#")) {
        event.preventDefault();
        this.jumpToId(href.slice(1));
        return;
      }
      const button = event.target.closest(".manual-image");
      if (button) {
        this.image = button.querySelector("img");
        this.fullSize = false;
        this.imageOpen = true;
      }
    },
    jumpToId(id) {
      const target = Array.from(
        this.$refs.article.querySelectorAll("[id]"),
      ).find((el) => el.id === id);
      if (!target) return;
      // Typst puts named section markers immediately after their headings.
      this.goTo(
        target.matches("span:empty")
          ? target.previousElementSibling || target
          : target,
      );
    },
    async goTo(target) {
      this.query = "";
      await this.$nextTick();
      if (!target.isConnected) return;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    },
  },
};
</script>

<style scoped lang="scss">
.manual-view {
  height: calc(100dvh - var(--v-layout-top) - var(--v-layout-bottom));
}
.user-manual {
  --gutter: clamp(12px, 2vw, 24px);
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  container-type: inline-size;
}
.manual-header {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px 16px;
  padding: 14px var(--gutter);
}
.manual-title-bar,
.manual-tools,
.manual-footer {
  display: flex;
  align-items: center;
  gap: 8px;
}
.manual-title-bar {
  white-space: nowrap;
}
.manual-tools {
  min-width: 0;
  gap: 2px;
}
.manual-search {
  min-width: 0;
}
.manual-count {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  margin-inline: 8px 4px;
}
.manual-preview {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px var(--gutter);
  background: rgb(var(--v-theme-surface-raised));
  border-block-start: 1px solid rgb(var(--v-border-color));
}
.current-match,
.match-option {
  appearance: none;
  min-width: 0;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  border-radius: 4px;
}
.current-match:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.match-option {
  display: grid;
  grid-template-columns: minmax(32px, max-content) minmax(0, 1fr);
  width: 100%;
  height: 80px;
  align-items: center;
  padding: 8px 16px 8px 4px;
  border-radius: 0;
  border-block-end: 1px solid rgb(var(--v-border-color));
}
.match-option > span:first-child {
  padding-inline: 6px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.match-option[aria-current="true"] {
  background: rgba(var(--v-accent-soft));
  box-shadow: inset 3px 0 rgb(var(--v-theme-primary));
}
.match-option:hover,
.match-option:focus-visible {
  background: rgb(var(--v-theme-surface-light));
}
.manual-footer {
  padding: 4px var(--gutter);
}
@container (width < 860px) {
  .manual-header {
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 8px;
    padding: 8px var(--gutter);
  }
  .manual-tools {
    grid-row: 2;
    grid-column: 1 / -1;
  }
}
@container (width < 500px) {
  .manual-title-bar {
    font-size: 18px;
  }
  .manual-count {
    margin-inline: 4px 0;
  }
  .manual-contents-toggle {
    width: 36px;
    height: 36px;
  }
}
.manual-body {
  display: flex;
  flex: 1;
  min-height: 0;
}
.manual-article,
.image-view {
  overflow: auto;
  overscroll-behavior: contain;
}
.manual-article {
  flex: 1;
  min-height: 0;
  min-width: 0;
  padding: var(--gutter);
  line-height: 1.65;
  overflow-wrap: anywhere;
  scroll-padding-top: var(--gutter);
  &:focus-visible {
    outline: 2px solid rgb(var(--v-theme-accent-text));
    outline-offset: -2px;
  }

  :deep(article) {
    max-width: 820px;
    margin: auto;
    :is(h1, h2, h3, h4, h5) {
      font-family: var(--cats-font-display);
      margin: 1.4em 0 0.5em;
      line-height: 1.25;
    }
    h1 {
      margin-top: 0;
      font-size: 1.9em;
    }
    h2 {
      font-size: 1.6em;
    }
    h3 {
      font-size: 1.35em;
    }
    h4 {
      font-size: 1.16em;
    }
    h5 {
      font-size: 1.05em;
    }
    .manual-match {
      background: rgb(var(--v-theme-primary));
      color: rgb(var(--v-theme-on-primary));
      border-radius: 2px;
      outline: 2px solid rgb(var(--v-theme-primary));
    }
    [tabindex="-1"]:focus {
      scroll-margin-block: 0;
      background: rgba(var(--v-accent-soft));
    }
    :is(p, ul, ol, dl, figure, pre, aside) {
      margin-block: 0.8em;
    }
    :is(ul, ol) {
      padding-left: 1.5em;
    }
    dt {
      font-weight: 600;
    }
    dd {
      margin-bottom: 0.6em;
    }
    a {
      color: rgb(var(--v-theme-accent-text));
    }
    :is(pre, code, .notice) {
      background: rgb(var(--v-theme-surface-light));
      border-radius: 4px;
      padding: 0.12em 0.3em;
    }
    :is(pre, .notice) {
      padding: 0.8em;
    }
    .notice {
      border-left: 3px solid rgb(var(--v-theme-info));
    }
    .warning {
      border-color: rgb(var(--v-theme-warning));
    }
    :is(pre, .manual-table, math[display="block"]) {
      overflow-x: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      overflow-wrap: normal;
    }
    :is(td, th) {
      border: 1px solid rgb(var(--v-border-color));
      padding: 0.45em 0.75em;
      vertical-align: top;
    }
    tr:nth-child(even) {
      background: rgb(var(--v-theme-surface-raised));
    }
    .responsive-split {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
      gap: 1em;
    }
    .manual-image {
      appearance: none;
      border: 0;
      padding: 0;
      display: block;
      max-width: 100%;
      margin-inline: auto;
      cursor: zoom-in;
      background: white;
      border-radius: 4px;
    }
    img {
      display: block;
      max-width: 100%;
      height: auto;
      max-height: 70vh;
      object-fit: contain;
    }
    figcaption {
      margin-top: 0.5em;
      color: rgb(var(--v-theme-muted));
      font-size: 0.9em;
      text-align: center;
    }
    audio {
      display: block;
      width: 100%;
      min-width: 200px;
      margin-top: 0.5em;
    }
  }
}
.image-view {
  display: flex;
  flex: 1;
  img {
    margin: auto;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: white;
    cursor: zoom-in;
  }
  &.full-size img {
    flex-shrink: 0;
    width: auto;
    height: auto;
    cursor: zoom-out;
  }
}
</style>
