<script setup>
import { useRoute } from "vue-router";
import { ref, watch } from "vue";

// Every project is its own lazy chunk; an unknown slug has no entry and shows the not-found state.
const modules = import.meta.glob("../projects/*.vue");

const loading = ref(true);
const notFound = ref(false);

// eslint-disable-next-line react-hooks/rules-of-hooks -- vue-router composable, not a React hook
const route = useRoute();
const component = ref(null);

async function loadComponent() {
  loading.value = true;
  notFound.value = false;
  component.value = null;
  const name = route.params.slug;
  try {
    component.value =
      (await (modules[`../projects/${name}.vue`]?.() ?? Promise.resolve(null)))
        ?.default ?? null;
    if (!component.value) {
      notFound.value = true;
    }
  } catch (e) {
    console.error("Failed to load component:", e);
    component.value = null;
    notFound.value = true;
  } finally {
    loading.value = false;
  }
}

watch(
  () => route.params.slug,
  () => {
    loadComponent();
  },
  { immediate: true }
);
</script>

<template>
  <v-container class="py-8 d-flex justify-center" v-if="loading">
    <v-progress-circular indeterminate aria-label="Loading project..." />
  </v-container>
  <component :is="component" v-else-if="component" />
  <v-container v-else>Project not found.</v-container>
</template>
