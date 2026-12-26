<template>
  <div
    v-if="hovered || focused"
    class="link-preview v-theme--dark"
    aria-hidden="true"
    dir="ltr"
  >
    {{ hovered || focused }}
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from "vue";

const hovered = ref("");
const focused = ref("");
const listeners = new AbortController();

function destination(link) {
  const href = link.dataset.externalUrl ?? link.getAttribute("href");
  const base = link.closest("[data-release-url]")?.dataset.releaseUrl;
  if (!href || (!base && href.startsWith("#"))) return "";
  try {
    const url = new URL(href, base || undefined);
    if (url.username || url.password) return "";
    if (
      url.protocol === "https:" ||
      (url.protocol === "mailto:" && base === undefined)
    )
      return url.href;
  } catch {
    // Ignore malformed or relative links without an external base.
  }
  return "";
}

function onPointer({ target, type, pointerType }) {
  if (!(target instanceof HTMLAnchorElement) || pointerType === "touch") return;
  hovered.value = type === "pointerenter" ? destination(target) : "";
}

function onFocus({ target, type }) {
  focused.value =
    type === "focusin" && target.matches("a:focus-visible")
      ? destination(target)
      : "";
  if (focused.value) hovered.value = "";
}

function clear() {
  hovered.value = "";
  focused.value = "";
}

onMounted(() => {
  // Capture the anchor boundary so moving across its text and icons doesn't flicker.
  const options = { capture: true, signal: listeners.signal };
  document.addEventListener("pointerenter", onPointer, options);
  document.addEventListener("pointerleave", onPointer, options);
  document.addEventListener("focusin", onFocus, options);
  document.addEventListener("focusout", onFocus, options);
  window.addEventListener("blur", clear, { signal: listeners.signal });
});

onBeforeUnmount(() => listeners.abort());
</script>

<style scoped>
.link-preview {
  position: fixed;
  bottom: 0;
  left: 0;
  z-index: 2000;
  pointer-events: none;
  user-select: none;
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  padding: 3px 8px;
  border: 1px solid rgb(var(--v-border-color));
  border-width: 1px 1px 0 0;
  border-top-right-radius: 5px;
  background: rgb(var(--v-theme-surface-light));
  color: rgb(var(--v-theme-on-surface));
  font-size: 13px;
  line-height: 18px;
}

/* Cover the whole footer row when a long URL would cut through the version. */
@media (width < 600px) {
  .link-preview {
    width: 100%;
  }
}
</style>
