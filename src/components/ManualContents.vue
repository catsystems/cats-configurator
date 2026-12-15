<template>
  <nav
    id="manual-contents"
    class="manual-contents"
    aria-label="Manual contents"
    :style="{ flexBasis: size + '%' }"
  >
    <p class="text-body-small text-medium-emphasis mb-2 px-2">Contents</p>
    <button
      v-for="item in chapters"
      :key="item.id"
      type="button"
      :class="{ chapter: item.depth === 2 }"
      :style="{ paddingInlineStart: (item.depth - 2) * 12 + 8 + 'px' }"
      @click="$emit('select', item.target)"
    >
      {{ item.text }}
    </button>
  </nav>
  <div
    role="separator"
    tabindex="0"
    class="contents-divider"
    aria-label="Resize contents"
    aria-controls="manual-contents"
    :aria-orientation="stacked ? 'horizontal' : 'vertical'"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="size"
    :aria-valuetext="size + '%'"
    title="Drag or use arrow keys to resize. Double-click to reset."
    @keydown="onKeydown"
    @pointerdown="startDrag"
    @pointermove="resize"
    @lostpointercapture="finishDrag"
    @dblclick="setSize(initial)"
  />
</template>

<script setup>
import { ref, watch } from "vue";

const props = defineProps({
  chapters: { type: Array, required: true },
  stacked: Boolean,
});
defineEmits(["select"]);

const initial = 32;
const min = 20;
const max = 55;
const size = ref(initial);
let drag = null;

function storageKey() {
  return props.stacked ? "manual-contents-height" : "manual-contents-width";
}

watch(
  () => props.stacked,
  () => {
    drag = null;
    size.value = initial;
    try {
      const saved = Number(localStorage.getItem(storageKey()));
      if (saved >= min && saved <= max) size.value = saved;
    } catch {
      // The divider also works when local storage is unavailable.
    }
  },
  { immediate: true },
);

function setSize(value) {
  size.value = Math.min(max, Math.max(min, Math.round(value)));
  if (drag) return;
  try {
    localStorage.setItem(storageKey(), String(size.value));
  } catch {
    // Keep the current size for this view.
  }
}

function coordinate(event) {
  return props.stacked ? event.clientY : event.clientX;
}

function startDrag(event) {
  if (event.button !== 0 || !event.isPrimary) return;
  const handle = event.currentTarget;
  const bounds = handle.parentElement.getBoundingClientRect();
  const length = props.stacked ? bounds.height : bounds.width;
  if (!length) return;
  handle.setPointerCapture(event.pointerId);
  drag = {
    id: event.pointerId,
    start: coordinate(event),
    size: size.value,
    length,
  };
}

function resize(event) {
  if (!drag || drag.id !== event.pointerId) return;
  setSize(drag.size + ((coordinate(event) - drag.start) * 100) / drag.length);
}

function finishDrag(event) {
  if (!drag || drag.id !== event.pointerId) return;
  drag = null;
  setSize(size.value);
}

function onKeydown(event) {
  const shrink = props.stacked ? "ArrowUp" : "ArrowLeft";
  const grow = props.stacked ? "ArrowDown" : "ArrowRight";
  if (event.key === shrink) setSize(size.value - 2);
  else if (event.key === grow) setSize(size.value + 2);
  else if (event.key === "Home") setSize(min);
  else if (event.key === "End") setSize(max);
  else return;
  event.preventDefault();
}
</script>

<style scoped lang="scss">
.manual-contents {
  flex: 0 0 auto;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  background: rgb(var(--v-theme-surface-raised));
  padding: 14px 8px;
  overflow-wrap: anywhere;

  button {
    appearance: none;
    background: transparent;
    border: 0;
    cursor: pointer;
    display: grid;
    text-align: left;
    width: 100%;
    padding: 8px;
    border-radius: 4px;
    font-size: 0.9rem;
    scroll-margin-block: 4px;
    &:hover,
    &:focus-visible {
      background: rgb(var(--v-theme-surface-light));
    }
  }
  .chapter {
    font-weight: 600;
  }
}

.contents-divider {
  flex: 0 0 12px;
  display: grid;
  place-items: center;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
  color: rgb(var(--v-theme-muted));
  background: linear-gradient(
    to right,
    rgb(var(--v-theme-surface-raised)) 50%,
    transparent 50%
  );

  &::before,
  &::after {
    content: "";
    grid-area: 1 / 1;
    background: rgb(var(--v-border-color));
    width: 1px;
    height: 100%;
  }
  &::after {
    width: 4px;
    height: 32px;
    border-radius: 4px;
    background: currentColor;
  }
  &[aria-orientation="horizontal"] {
    cursor: row-resize;
    background: linear-gradient(
      to bottom,
      rgb(var(--v-theme-surface-raised)) 50%,
      transparent 50%
    );
    &::before {
      width: 100%;
      height: 1px;
    }
    &::after {
      height: 4px;
      width: 32px;
    }
  }
  &:hover,
  &:focus-visible,
  &:active {
    color: rgb(var(--v-theme-accent-text));
    &::before {
      background: currentColor;
    }
  }
}
</style>
