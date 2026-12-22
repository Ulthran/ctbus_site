<script setup>
import { useRoute } from "vue-router";
import { ref, watch } from "vue";

// Every post is its own lazy chunk; an unknown slug has no entry and shows the not-found state.
const modules = import.meta.glob("../posts/*.vue");

// /config.js (written by Terraform, or the dev default) sets the environment at runtime.
const env = window.__SITE__?.env;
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
  const post = window.posts && window.posts[name];
  const isDraft = post && post.published === false && env !== "dev";
  if (!post || isDraft) {
    notFound.value = true;
    loading.value = false;
    return;
  }
  try {
    component.value =
      (await (modules[`../posts/${name}.vue`]?.() ?? Promise.resolve(null)))
        ?.default ?? null;
    if (!component.value) {
      notFound.value = true;
    }
  } catch (e) {
    console.error("Error loading component:", e);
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
  <!-- eslint-disable i18next/no-literal-string -->
  <v-container class="py-8 d-flex justify-center" v-if="loading">
    <v-progress-circular indeterminate aria-label="Loading post..." />
  </v-container>
  <component :is="component" v-else-if="component" />
  <v-container v-else-if="notFound" class="text-center py-8">
    <h1 class="text-h5 font-weight-bold mb-2">Post not found</h1>
    <p class="mb-4">That post doesn't exist or isn't published yet.</p>
    <v-btn to="/blog" variant="text">All posts</v-btn>
    <v-btn to="/" variant="text">Home</v-btn>
  </v-container>
</template>
